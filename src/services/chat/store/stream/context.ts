import { createId } from '../../../../utils/id.js'
import { ApiError } from '../../../api/client.js'
import type { AgentToolCall } from '../../../api/types.js'
import type { OpenAIChatMessage } from '../../../api/openai.js'
import { getActiveModelEffort, getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID } from '../../../providers/store.js'
import { ensureFreshToken } from '../../../auth/store.js'
import type { Provider as ProviderRecord } from '../../../providers/types.js'
import { getSupportedEfforts, type EffortLevel } from '../../../providers/capabilities.js'
import { deriveSnapshotFromMessage, resolveSnapshotProvider, resolveRequestEffort } from '../../requestSnapshot.js'
import { TOOL_SPECS, type ToolAvailability } from '../../../agent/tools.js'
import { estimateTextTokens } from '../../../agent/tokenEstimate.js'
import { resolveToolName } from '../../../agent/toolAliases.js'
import { isRemoteSandboxConfigured } from '../../../agent/toolExecutors.js'
import { cloudWorkspaceStatus } from '../../../agent/cloudWorkspace.js'
import { StreamingTracker } from '../../../agent/streamingMetrics.js'
import type { AgentStageId, AgentStagePart } from '../../../agent/types.js'
import { useEngineSettings } from '../../../agent/engineSettings.js'
import { annotateStalledStages, deriveStepBudget, evaluateWatchdogTick, WATCHDOG_TICK_MS } from '../streamPhases.js'
import { addMemoryDetailed, toMemoryPrompt, type MemoryCategory } from '../../../memory/store.js'
import { saveCheckpointDebounced, type TaskCheckpoint } from '../../../agent/checkpoints.js'
import { initBudgetEpochs, deriveAttemptBudget } from '../../../agent/budgetEngine.js'
import { estimateTokens, sanitizeTrailForResume, trimTrailToSafeBoundary } from '../../../agent/contextCompact.js'
import type { SelfCheckResult } from '../../../agent/selfCheck.js'
import { getPersona } from '../../../agent/personas.js'
import { resolveEngineForTurn } from '../../engineRouting.js'
import { cognitiveBus } from '../../../core/cognitiveBus.js'
import { runtimeHooks } from '../../../core/lifecycleHooks.js'
import { memoryWriteEvent, routeEvent } from '../../../core/busEvents.js'
import { classifyMode } from '../../../core/orchestrator.js'
import { classifyChatIntent } from '../../intentClassifier.js'
import { recordDiagnosticEvent } from '../../../core/diagnostics.js'
import { getPluginToolSpecs } from '../../../agent/pluginTools.js'
import { isDynamicToolName } from '../../../agent/mcpManager.js'
import { shouldEmitAgentStage } from '../../stageGate.js'
import { dedupeToolSpecs, classifyArtifactIntent } from '../../../agent/toolContract.js'
import type { AssistantMessage } from '../../types.js'
import { get, getSession, set, noteStreamPulse, streamFlushes, titleRequests, updateReply } from '../core.js'
import type { Request } from '../engine.js'

export const IMAGE_KEYWORD_FALLBACK_RE =
  /\b(?:image|images|picture|pictures|pics?|photo|photos|photograph|draw|drawing|paint|painting|sketch|illustration|artwork|logo|poster|wallpaper|portrait|avatar|sticker|pfp)\b|صور|ارسم|رسم|رسمة|لوحة|لوجو|لوغو/i


export const rememberTraced = (
  content: string,
  category: MemoryCategory,
  options?: { source?: 'user' | 'auto'; baseScore?: number; expiresAt?: number; pinned?: boolean; sessionId?: string }
): string => {
  const result = addMemoryDetailed(content, category, options)
  const event = result.id && result.layer ? memoryWriteEvent(result.status, result.layer, result.id) : null
  if (event) {
    cognitiveBus.publish(event)
  }
  return result.status
}


export const routerLatencyTableHolder = { current: null as import('../../../core/modelRouter.js').LatencyTable | null }


const createState = (
  sessionId: string,
  initial: AssistantMessage,
  request: Request,
  controller: AbortController
) => {

  const sessionRecord = getSession(sessionId)

  // عقد المود: قرار واحد هنا في createState — يُحمل في TurnState (engineDecision /
  // isAgentSession) ويُستهلك في كل مراحل البث، ولا يُعاد تصنيفه في أي مرحلة لاحقة.
  // Work في الواجهة = 'agent' هنا؛ Chat = 'chat' بلا أي ترقية أو تراجع داخلي.
  const engineDecision = resolveEngineForTurn(
    sessionRecord?.mode,
    request.forceAgent === true ? 'agent' : 'auto',
    request.question.content
  )

  const isAgentSession = engineDecision === 'agent'

  const persona = isAgentSession ? getPersona(sessionRecord?.agentId ?? 'gemo') : undefined

  const requestThinking = initial.thinking === true

  const requestSnapshot =
    initial.requestSnapshot ??
    deriveSnapshotFromMessage({
      model: initial.model,
      thinking: requestThinking,
      createdAt: initial.createdAt,
    }).snapshot

  const snapshotProviderRecord = resolveSnapshotProvider(requestSnapshot)

  const requestModel = requestSnapshot.modelId

  const requestContext = getProviderContext(snapshotProviderRecord)

  const streamTracker = new StreamingTracker({
    requestId: `req_${createId()}`,
    sessionId,
    providerId: snapshotProviderRecord.id,
    modelId: requestModel,
  })

  const agentPipeline = isAgentSession || request.tools === true || request.plan === true

  const engineSettings = useEngineSettings.getState()

  const memoryContext =
    engineSettings.memoryEnabled && !request.prefix
      ? toMemoryPrompt(`${request.question.content}\n${request.question.files.map((file) => file.name).join('\n')}`)
      : null

  const executedTools: string[] = []

  const agentTrail: OpenAIChatMessage[] = []

  const trailTokens = { value: 0 }

  const deliveredFileBlocks: { name: string; language: string; content: string }[] = []

  const toolHistory: import('../../../agent/checkpoints.js').CheckpointToolRecord[] = []

  const checkpointTaskId = request.resume?.taskId ?? `task_${createId()}`

  const chatArtifactIntent =
    !isAgentSession && engineSettings.adaptiveChatTools && classifyArtifactIntent(request.question.content)

  const chatIntent = !isAgentSession && engineSettings.adaptiveChatTools
    ? classifyChatIntent(request.question.content)
    : null

  const chatSilentTools =
    !isAgentSession &&
    engineSettings.adaptiveChatTools &&
    (chatArtifactIntent ||
      (chatIntent !== null &&
        chatIntent.needTools &&
        chatIntent.confidence >= 0.6))

  const orchestratorDecision = classifyMode({
    mode: isAgentSession ? 'agent' : 'chat',
    forceTools: request.tools === true,
    intent: chatIntent,
    adaptiveChatTools: engineSettings.adaptiveChatTools,
    backgroundEnabled: engineSettings.backgroundTasks,
  })

  const toolsEnabled =
    isAgentSession || request.tools === true || chatSilentTools || orchestratorDecision.mode !== 'chat_direct'

    const AGENT_TOOL_NAMES = new Set<string>([
      ...Object.keys(TOOL_SPECS),
      ...getPluginToolSpecs().map((spec) => spec.function.name),
    ])

    const isKnownTool = (name: string): boolean => {
      const canonical = resolveToolName(name)
      return AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)
    }

    const AGENT_LOOP_DEADLINE_MS = engineSettings.loopDeadlineMinutes * 60_000

    const MAX_PARALLEL_SUBAGENTS = 4

    const remoteSandboxReady = isRemoteSandboxConfigured() || cloudWorkspaceStatus() === 'available'

    const loopStartedAt = Date.now()

    const repeatedCallCounts = new Map<string, number>()

  const ctx = {
    sessionId,
    initial,
    request,
    controller,
    sessionRecord,
    engineDecision,
    isAgentSession,
    persona,
    requestThinking,
    requestSnapshot,
    snapshotProviderRecord,
    requestModel,
    requestContext,
    streamTracker,
    agentPipeline,
    engineSettings,
    memoryContext,
    executedTools,
    agentTrail,
    trailTokens,
    deliveredFileBlocks,
    toolHistory,
    checkpointTaskId,
    chatArtifactIntent,
    chatIntent,
    chatSilentTools,
    orchestratorDecision,
    toolsEnabled,
    AGENT_TOOL_NAMES,
    isKnownTool,
    AGENT_LOOP_DEADLINE_MS,
    MAX_PARALLEL_SUBAGENTS,
    remoteSandboxReady,
    loopStartedAt,
    repeatedCallCounts,
    searchContext: undefined as string | undefined,
    providerContext: requestContext,
    model: requestModel,
    toolAvailability: { imageReady: false, remoteReady: false } as ToolAvailability,
    tools: [] as ReturnType<typeof dedupeToolSpecs>['specs'],
    toolCalls: [] as AgentToolCall[],
    blockedRepeatCalls: new Set<string>(),
    agentEffort: undefined as EffortLevel | undefined,
    requestEffort: undefined as EffortLevel | undefined,
    AGENT_MAX_STEPS: 0,
    budgetState: null as unknown as ReturnType<typeof initBudgetEpochs>,
    AGENT_ATTEMPT_BUDGET: 0,
    turnWatchdog: null as unknown as number | NodeJS.Timeout,
reply: initial,
    frame: 0,
    lastFlushAt: Date.now(),
    lastAnnotateAt: 0,
    watchdogFired: false,
    effortRetried: false,
    maxTokensRetried: false,
    maxTokensStripped: false,
    sendReasoningOff: !requestThinking,
    agentSteps: 0,
    filesDelivered: 0,
    fileWriteAttempts: 0,
    correctiveRoundsUsed: 0,
    lastRoundRealCalls: 0,
    lastRoundFilesDelivered: 0,
    capabilityRefusalFixUsed: false,
    permissionRefusalFixUsed: false,
    claimFixUsed: false,
    deliveryClaimed: false,
    imagesGenerated: 0,
    imageHonestyNotice: undefined as string | undefined,
    imageCapabilityNotice: undefined as string | undefined,
    searchNotice: undefined as string | undefined,
    engineRound: 0,
    qualityFixRounds: 0,
    lastSelfCheck: null as SelfCheckResult | null,
    learnedThisTask: false,
    independentVerificationIssues: [] as string[],
    loopGuardTool: '',
    loopGuardRepeats: 0,
    failStreakTool: '',
    failStreakCount: 0,
    pathVerificationTriggered: false,
    agentToolsOffered: true,
    rescueUsed: false,
    pathFixUsed: false,
    finalizationRounds: 0,
    rateLimitRetries: 0,
    providerFallbackUsed: false,
    networkRetries: 0,
    emptyResponseRetries: 0,
    sessionTokenRetries: 0,
    fileRetryStartedAt: null as number | null,
    fallbackContext: null as ReturnType<typeof getProviderContext> | null,
    fallbackModel: null as string | null,
    attemptedContext: requestContext,
    attemptedModel: requestModel,
    fallbackProviderRecord: null as ProviderRecord | null,
    contextWindowScale: 1,
    overflowShrinks: 0,
  }
  ctx.agentEffort = ctx.requestThinking ? clampEffortToModel(ctx, resolveRequestEffort(ctx.initial, ctx.requestSnapshot, getActiveModelEffort())) : undefined
  ctx.requestEffort = ctx.agentEffort
  ctx.AGENT_MAX_STEPS = computeStepBudget(ctx)
  ctx.budgetState = initBudgetEpochs(ctx.AGENT_MAX_STEPS)
  ctx.AGENT_ATTEMPT_BUDGET = deriveAttemptBudget(ctx.AGENT_MAX_STEPS)
  return ctx
}

export type TurnState = ReturnType<typeof createState>

export const flush = (ctx: TurnState) => {
  cancelAnimationFrame(ctx.frame)
  ctx.frame = 0
  if (ctx.controller.signal.aborted && get().streaming[ctx.sessionId] !== ctx.controller) {
    return
  }
  ctx.lastFlushAt = Date.now()
  noteStreamPulse(ctx.sessionId)
  updateReply(ctx.sessionId, ctx.reply)
}

export const emitStage = (ctx: TurnState, stage: AgentStageId, detail?: string): string => {
  if (!shouldEmitAgentStage(stage, { agentPipeline: ctx.agentPipeline })) {
    return ''
  }
  const id = `stage_${stage}_${createId()}`
  ctx.reply = {
    ...ctx.reply,
    blocks: [
      ...ctx.reply.blocks,
      {
        type: 'agent_stage',
        id,
        stage,
        status: 'active',
        detail,
        round: Math.max(1, ctx.engineRound),
        startedAt: Date.now(),
      } satisfies AgentStagePart,
    ],
  }
  flush(ctx)
  return id
}

export const settleStage = (ctx: TurnState, id: string, status: 'done' | 'failed', detail?: string) => {
  if (!id) {
    return
  }
  ctx.reply = {
    ...ctx.reply,
    blocks: ctx.reply.blocks.map((block) =>
      block.type === 'agent_stage' && block.id === id
        ? { ...block, status, ...(detail !== undefined ? { detail } : {}), endedAt: Date.now() }
        : block
    ),
  }
  flush(ctx)
}

export const startStageHeartbeat = (ctx: TurnState, id: string, label: string): (() => void) => {
  if (!id) {
    return () => {}
  }
  const startedAt = Date.now()
  const timer = globalThis.setInterval(() => {
    if (ctx.controller.signal.aborted) {
      return
    }
    const seconds = Math.round((Date.now() - startedAt) / 1000)
    ctx.reply = {
      ...ctx.reply,
      blocks: ctx.reply.blocks.map((block) =>
        block.type === 'agent_stage' && block.id === id && block.status === 'active'
          ? { ...block, detail: `${label} · ${seconds}s` }
          : block
      ),
    }
    flush(ctx)
  }, 2000)
  return () => globalThis.clearInterval(timer)
}

export const clampEffortToModel = (ctx: TurnState, effort: EffortLevel | undefined): EffortLevel | undefined => {
  if (effort === undefined) {
    return undefined
  }
  const modelInfo = getModelInfoIn(ctx.snapshotProviderRecord, ctx.requestModel)
  const supported = getSupportedEfforts(ctx.snapshotProviderRecord.id, modelInfo ?? { id: ctx.requestModel })
  return supported.includes(effort) ? effort : undefined
}

export const computeStepBudget = (ctx: TurnState): number =>
  deriveStepBudget({ settings: ctx.engineSettings, question: ctx.request.question, agentEffort: ctx.agentEffort })

export const pushTrail = (ctx: TurnState, ...messages: OpenAIChatMessage[]) => {
  ctx.agentTrail.push(...messages)
  ctx.trailTokens.value += estimateTokens(messages)
}

export const resetTrail = (ctx: TurnState, messages: OpenAIChatMessage[]) => {
  ctx.agentTrail.length = 0
  ctx.agentTrail.push(...messages)
  ctx.trailTokens.value = estimateTokens(ctx.agentTrail)
}

  export const isKnownTool = (ctx: TurnState, name: string): boolean => {
    const canonical = resolveToolName(name)
    return ctx.AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)
  }

export const saveLoopCheckpoint = (
  ctx: TurnState,
  status: TaskCheckpoint['status'],
  failure?: TaskCheckpoint['failure'],
  trail?: OpenAIChatMessage[]
) => {
  if (!ctx.engineSettings.taskCheckpoints || !ctx.isAgentSession || !ctx.toolsEnabled) {
    return
  }
  saveCheckpointDebounced({
    taskId: ctx.checkpointTaskId,
    sessionId: ctx.sessionId,
    goal: ctx.request.question.content.slice(0, 400),
    phase: 'agent_loop',
    completedSteps: ctx.agentSteps,
    toolHistory: ctx.toolHistory.slice(-24),
    agentTrail: sanitizeTrailForResume(trimTrailToSafeBoundary(trail ?? [], 80)),
    filesDelivered: ctx.filesDelivered,
    failure,
    providerId: ctx.requestContext.id,
    modelId: ctx.requestModel,
    thinking: ctx.requestThinking,
    effort: ctx.requestEffort,
    status,
    savedAt: Date.now(),
  })
}

export const noteRouteSuggestion = async (ctx: TurnState): Promise<void> => {
try {
  const { routeFor, createLatencyTable } = await import('../../../core/modelRouter.js')
  routerLatencyTableHolder.current ??= createLatencyTable()
  const estCost = (modelId: string): number => {
    const id = modelId.toLowerCase()
    if (/^(o1|o3|gpt-4|claude-3|claude-4|glm-4\.6|deepseek-r)/.test(id)) return 0.01
    if (/mini|flash|lite|small|8b|7b/.test(id)) return 0.0006
    return 0.002
  }
  const candidates = ctx.snapshotProviderRecord.models.slice(0, 12).map((m) => ({
    providerId: ctx.snapshotProviderRecord.id,
    modelId: m.id,
    effortSupport: getSupportedEfforts(ctx.snapshotProviderRecord.id, m).length > 0
      ? new Set<string>(getSupportedEfforts(ctx.snapshotProviderRecord.id, m))
      : null,
    estCostPer1k: estCost(m.id),
    qualityTier: getSupportedEfforts(ctx.snapshotProviderRecord.id, m).length > 0 ? 0.85 : 0.6,
  }))
  const routeDecision = routeFor(
    {
      taskId: ctx.checkpointTaskId,
      kind: ctx.isAgentSession ? 'tool_heavy' : 'chat',
      complexity: ctx.request.question.content.length > 800 ? 3 : ctx.request.question.content.length > 200 ? 2 : 1,
      estTokens: estimateTextTokens(ctx.request.question.content) * 4,
    },
    candidates,
    ctx.engineSettings.routingPolicy,
    routerLatencyTableHolder.current,
  )
  if (routeDecision) {
    recordDiagnosticEvent('modelRouter', 'route.suggested', routeDecision.reason.slice(0, 160))
  }
} catch {
  /* التوجيه استكشافي فقط — أي فشل لا يمس الطلب */
}
}

export const createTurnContext = async (
  sessionId: string,
  initial: AssistantMessage,
  request: Request
): Promise<TurnState> => {
  const controller = new AbortController()
  const previousRun = get().streaming[sessionId]
  if (previousRun && previousRun !== controller) {
    previousRun.abort()
  }
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  const ctx = createState(sessionId, initial, request, controller)
  cognitiveBus.publish(routeEvent({ mode: ctx.engineDecision, forceAgent: request.forceAgent === true }))
  void runtimeHooks.emitHook('onSessionStart', {
    sessionId,
    mode: ctx.isAgentSession ? 'agent' : 'chat',
  })
  if (ctx.snapshotProviderRecord.id === GEMO_CLOUD_PROVIDER_ID) {
    await ensureFreshToken()
  }
  ctx.controller.signal.addEventListener('abort', () => ctx.streamTracker.noteCancellationRequested(), { once: true })
  streamFlushes.set(sessionId, () => flush(ctx))
  ctx.turnWatchdog = globalThis.setInterval(() => {
    const activeStages = ctx.reply.blocks.flatMap((block) =>
      block.type === 'agent_stage' && block.status === 'active'
        ? [{ id: block.id, stage: block.stage as string, status: 'active', detail: block.detail }]
        : []
    )
    const decision = evaluateWatchdogTick({
      aborted: ctx.controller.signal.aborted,
      pendingFrame: ctx.frame !== 0,
      quietMs: Date.now() - ctx.lastFlushAt,
      activeStages,
    })
    if (decision.action === 'flush') {
      flush(ctx)
      return
    }
    if (decision.action === 'annotate') {
      if (Date.now() - ctx.lastAnnotateAt < 10_000) {
        return
      }
      ctx.lastAnnotateAt = Date.now()
      const nextStages = annotateStalledStages(activeStages, decision)
      if (!nextStages) {
        return
      }
      const byId = new Map(nextStages.map((stage) => [stage.id, stage]))
      ctx.reply = {
        ...ctx.reply,
        blocks: ctx.reply.blocks.map((block) => {
          if (block.type !== 'agent_stage') {
            return block
          }
          const patch = byId.get(block.id)
          return patch ? { ...block, detail: patch.detail } : block
        }),
      }
      noteStreamPulse(ctx.sessionId)
      updateReply(ctx.sessionId, ctx.reply)
      return
    }
    if (decision.action === 'hard-stall') {
      ctx.watchdogFired = true
      ctx.controller.abort(
        new ApiError(
          'timeout',
          `Turn watchdog: no engine output for ${decision.seconds}s (no stream bytes, no tool progress, no heartbeat). Aborting so auto-retry can take over instead of hanging forever.`
        )
      )
    }
  }, WATCHDOG_TICK_MS)
  return ctx
}

