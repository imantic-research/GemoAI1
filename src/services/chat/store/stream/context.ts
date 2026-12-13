import { createId } from '../../../../utils/id.js'
import { ApiError } from '../../../api/client.js'
import type { AgentToolCall } from '../../../api/types.js'
import type { OpenAIChatMessage } from '../../../api/openai.js'
import { getActiveModelEffort, getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID } from '../../../providers/store.js'
import { ensureFreshToken } from '../../../auth/store.js'
import type { Provider as ProviderRecord } from '../../../providers/types.js'
import { getSupportedEfforts, type EffortLevel } from '../../../providers/capabilities.js'
import { deriveSnapshotFromMessage, resolveSnapshotProvider, resolveRequestEffort } from '../../requestSnapshot.js'
import { toolNames as registryToolNames } from '../../../tools/core/registry.js'
import type { ToolAvailability } from '../../../tools/core/types.js'
import { StreamingTracker } from '../../../tools/streamingMetrics.js'
import type { AgentStageId, AgentStagePart } from '../../../tools/types.js'
import { useEngineSettings } from '../../../tools/engineSettings.js'
import { annotateStalledStages, deriveStepBudget, evaluateWatchdogTick, WATCHDOG_TICK_MS } from '../streamPhases.js'
import { addMemoryDetailed, toMemoryPrompt, type MemoryCategory } from '../../../memory/store.js'
import { saveCheckpointDebounced, type TaskCheckpoint } from '../../../tools/checkpoints.js'
import { estimateTokens, sanitizeTrailForResume, trimTrailToSafeBoundary } from '../../../tools/contextCompact.js'
import { shouldEmitAgentStage } from '../../stageGate.js'
import type { AssistantMessage } from '../../types.js'
import { get, getSession, set, noteStreamPulse, streamFlushes, titleRequests, updateReply } from '../core.js'
import type { Request } from '../engine.js'

export const IMAGE_KEYWORD_FALLBACK_RE =
  /\b(?:image|images|picture|pictures|pics?|photo|photos|photograph|draw|drawing|paint|painting|sketch|illustration|artwork|logo|poster|wallpaper|portrait|avatar|sticker|pfp)\b|صور|ارسم|رسم|رسمة|لوحة|لوجو|لوغو/i


export const rememberTraced = (
  content: string,
  category: MemoryCategory,
  options?: { source?: 'user' | 'auto'; baseScore?: number; expiresAt?: number; pinned?: boolean; sessionId?: string }
): string => addMemoryDetailed(content, category, options).status


const createState = (
  sessionId: string,
  initial: AssistantMessage,
  request: Request,
  controller: AbortController
) => {

  const sessionRecord = getSession(sessionId)

  // Chat-only engine: every turn runs the chat pipeline (tools stay available).
  const engineDecision = 'chat' as const

  const isAgentSession = false as const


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

  const agentPipeline = request.tools === true

  const engineSettings = useEngineSettings.getState()

  const memoryContext =
    engineSettings.memoryEnabled && !request.prefix
      ? toMemoryPrompt(`${request.question.content}\n${request.question.files.map((file) => file.name).join('\n')}`)
      : null

  const executedTools: string[] = []

  const agentTrail: OpenAIChatMessage[] = []

  const trailTokens = { value: 0 }

  const deliveredFileBlocks: { name: string; language: string; content: string }[] = []

  const toolHistory: import('../../../tools/checkpoints.js').CheckpointToolRecord[] = []

  const checkpointTaskId = request.resume?.taskId ?? `task_${createId()}`

  /* v2.4 (أمر «كان تحقق احس مزال في نضام اجينت فمشروو في انضمه تبه تتحكم بي
   * نضام شات») — إزالة جذرية لنظام الوكيل الصامت من الشات: كان مصنّف نص
   * (regex) يقرر عن المستخدم أن الرسالة «تستحق» إعلانات أدوات، فترفض
   * المزودات الطلب 400 وتظهر دورة «Recovering from an error» في أول رسالة
   * أو مع أي صياغة سؤال غريبة تطابق المصنّف خطأً. الآن: الأدوات تُفعَّل
   * حصراً بطلب صريح من المستخدم — @tools أو زر الأدوات أو أوضاع البحث
   * والصور و@3d — والشات الصريح يبقى شاتاً نقياً بلا أي تدخل خفي. */
  const toolsEnabled = request.tools === true

    const AGENT_TOOL_NAMES: ReadonlySet<string> = registryToolNames()

    const isKnownTool = (name: string): boolean => AGENT_TOOL_NAMES.has(name)

    const AGENT_LOOP_DEADLINE_MS = engineSettings.loopDeadlineMinutes * 60_000

    const loopStartedAt = Date.now()

    const repeatedCallCounts = new Map<string, number>()

    const toolCallCounts = new Map<string, number>()

  const ctx = {
    sessionId,
    initial,
    request,
    controller,
    sessionRecord,
    engineDecision,
    isAgentSession,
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
    toolsEnabled,
    AGENT_TOOL_NAMES,
    isKnownTool,
    AGENT_LOOP_DEADLINE_MS,
    loopStartedAt,
    repeatedCallCounts,
    toolCallCounts,
    searchContext: undefined as string | undefined,
    providerContext: requestContext,
    model: requestModel,
    toolAvailability: { imageReady: false } as ToolAvailability,
    tools: [] as import('../../../api/openai.js').OpenAIToolSpec[],
    toolCalls: [] as AgentToolCall[],
    blockedRepeatCalls: new Set<string>(),
    agentEffort: undefined as EffortLevel | undefined,
    requestEffort: undefined as EffortLevel | undefined,
    AGENT_MAX_STEPS: 0,
    AGENT_ATTEMPT_BUDGET: 0,
    turnWatchdog: null as unknown as number | NodeJS.Timeout,
    /** S1 — عدد الأدوات التي تنفَّذ الآن (نبض حي داخل سياج مهلتها) */
    activeToolRuns: 0,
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
    /** R11 — معرّف صف «Provider is busy» الواحد الجاري دمجه (فارغ = لا حلقة انتظار مفتوحة) */
    rateLimitStageId: '' as string,
    providerFallbackUsed: false,
    networkRetries: 0,
    emptyResponseRetries: 0,
    sessionTokenRetries: 0,
    /** R1 — قيمة reasoning_effort المُرسلة فعلاً هذه الجولة ('stripped:param'/'stripped:value' إن جُرِّدت) */
    sentReasoningEffort: undefined as string | undefined,
    fileRetryStartedAt: null as number | null,
    fallbackContext: null as ReturnType<typeof getProviderContext> | null,
    fallbackModel: null as string | null,
    attemptedContext: requestContext,
    attemptedModel: requestModel,
    fallbackProviderRecord: null as ProviderRecord | null,
    /** R4 — شاهد صادق لسلسلة الفشل عند التبديل: يُعرض مع الخطأ النهائي
     * حتى لا تُختزل القصة في «Network Error» بينما الأصل rate limit عابر
     * على المزود الأصلي + بديل غير قابل للوصول من المتصفح. */
    fallbackFailureNote: null as string | null,
    contextWindowScale: 1,
    overflowShrinks: 0,
  }
  ctx.agentEffort = ctx.requestThinking ? clampEffortToModel(ctx, resolveRequestEffort(ctx.initial, ctx.requestSnapshot, getActiveModelEffort())) : undefined
  ctx.requestEffort = ctx.agentEffort
  ctx.AGENT_MAX_STEPS = computeStepBudget(ctx)
  // Attempt budget mirrors the old budget engine: 75% of steps, floor of 12 (retries incl.).
  ctx.AGENT_ATTEMPT_BUDGET = Math.max(12, Math.ceil(ctx.AGENT_MAX_STEPS * 0.75))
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

/* R11 — تحديث نص صف مرحلة نشط دون تغيير حالته: قلب دمج صفوف
   «Provider is busy» في صف واحد حي يتحدث مع كل إعادة (بلا تكديس). */
export const updateStageDetail = (ctx: TurnState, id: string, detail: string) => {
  if (!id) {
    return
  }
  ctx.reply = {
    ...ctx.reply,
    blocks: ctx.reply.blocks.map((block) =>
      block.type === 'agent_stage' && block.id === id && block.status === 'active'
        ? { ...block, detail }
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

  export const isKnownTool = (ctx: TurnState, name: string): boolean =>
    ctx.AGENT_TOOL_NAMES.has(name)

export const saveLoopCheckpoint = (
  ctx: TurnState,
  status: TaskCheckpoint['status'],
  failure?: TaskCheckpoint['failure'],
  trail?: OpenAIChatMessage[]
) => {
  if (!ctx.engineSettings.taskCheckpoints || !ctx.toolsEnabled) {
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
      activeToolRuns: ctx.activeToolRuns,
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

