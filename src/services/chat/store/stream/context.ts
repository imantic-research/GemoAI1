import { createId } from '../../../../utils/id.js'
import { ApiError } from '../../../api/client.js'
import type { ToolCall } from '../../../api/types.js'
import type { OpenAIChatMessage } from '../../../api/openai.js'
import { getActiveModelEffort, getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID } from '../../../providers/store.js'
import { ensureFreshToken, hasFreshCachedToken } from '../../../auth/store.js'
import type { Provider as ProviderRecord } from '../../../providers/types.js'
import type { EffortLevel } from '../../../reasoning/types.js'
import { planReasoning } from '../../../reasoning/planner.js'
import { deriveSnapshotFromMessage, resolveSnapshotProvider, resolveRequestEffort } from '../../requestSnapshot.js'
import { toolNames as registryToolNames } from '../../../tools/core/registry.js'
import { buildCapabilityKey, getCapability } from '../../../providers/capabilityCache.js'
import type { ToolAvailability } from '../../../tools/core/types.js'
import { StreamingTracker } from '../../../tools/streamingMetrics.js'
import type { ProcessStageId, ProcessStagePart } from '../../../tools/types.js'
import { useEngineSettings } from '../../../tools/engineSettings.js'
import { remoteAllowed } from '../../../flags/remoteFlags.js'
import { annotateStalledStages, deriveStepBudget, evaluateWatchdogTick, WATCHDOG_TICK_MS } from '../streamPhases.js'
import { useSettings } from '../../../settings.js'
import { addMemoryDetailed, toMemoryPrompt, type MemoryCategory } from '../../../memory/store.js'
import { buildSessionMemoryPrompt } from '../../../memory/sessionMemory.js'
import { estimateTokens } from '../../../tools/contextCompact.js'
import { shouldEmitStage } from '../../stageGate.js'
import type { AssistantMessage } from '../../types.js'
import { get, getSession, persistStreaming, set, noteStreamPulse, streamFlushes, titleRequests, updateReply } from '../core.js'
import type { Request } from '../engine.js'
import { beginMainTurn } from '../../backgroundWork.js'

export const rememberTraced = (
  content: string,
  category: MemoryCategory,
  options?: { source?: 'user' | 'auto'; baseScore?: number; expiresAt?: number; pinned?: boolean; sessionId?: string }
): string => addMemoryDetailed(content, category, options).status

/**
 * Gemo Chat Runtime v3 — سياق الجولة (TurnState).
 *
 * فصل الميزانيات (المرحلة 4 من إزالة نظام الوكيل):
 *   • TOOL_MAX_STEPS — سقف عدد استدعاءات الأدوات في الجولة (Tool Runtime).
 *   • REQUEST_RETRY_BUDGET — سقف إعادات إرسال طلب النموذج (rate limit /
 *     شبكة / هوية / جهد / توكنات / رد فارغ). قيمة ثابتة مستقلة تمامًا عن
 *     سقف الأدوات — كانت ميزانية الوكيل القديمة (75% من الخطوات، أرضية 12)
 *     تربط إعادة محاولة النموذج بعدد خطوات الأدوات، فكانت المحادثة
 *     البسيطة تحمل ميزانية وكيل لا تخصها. الآن: الشات البسيط بلا أدوات له
 *     كامل ميزانية الإعادة لنفسه، والأدوات لا تستهلكها إطلاقًا (جولات
 *     الأدوات تُحسب بـ toolSteps وسقف TOOL_MAX_STEPS الخاص بها).
 *   • TURN_DEADLINE_MS — السقف الزمني للجولة كاملة (بلا أدوات: رد واحد).
 */
const REQUEST_RETRY_BUDGET = 24

const createState = (
  sessionId: string,
  initial: AssistantMessage,
  request: Request,
  controller: AbortController
) => {

  const sessionRecord = getSession(sessionId)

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

  const reasoning = planReasoning({
    requested: requestThinking,
    providerId: snapshotProviderRecord.id,
    providerKind: snapshotProviderRecord.kind,
    baseUrl: snapshotProviderRecord.baseUrl,
    model: getModelInfoIn(snapshotProviderRecord, requestModel) ?? { id: requestModel },
    effort: resolveRequestEffort(initial, requestSnapshot, getActiveModelEffort()),
  })

  const streamTracker = new StreamingTracker({
    requestId: `req_${createId()}`,
    sessionId,
    providerId: snapshotProviderRecord.id,
    modelId: requestModel,
  })

  const engineSettings = useEngineSettings.getState()

  /* v3.3 — سياق الذاكرة الموحد: حقائق المستخدم (البنك) + سجلات الجلسات السابقة.
     كان السياق يقتصر على الحقائق وحدها، فكان النموذج يجهل ما دار في الجولة
     السابقة. الآن يُحقن سجل الجلسات السابقة مع تعليمات الإجابة المباشرة منه. */
  const memoryQuery = `${request.question.content}\n${request.question.files.map((file) => file.name).join('\n')}`
  const memoryContext =
    engineSettings.memoryEnabled &&
    remoteAllowed('memory') &&
    !request.prefix
      ? [
          toMemoryPrompt(memoryQuery),
          buildSessionMemoryPrompt(memoryQuery, {
            currentSessionId: sessionId,
            freshSession: request.history.length === 0,
          }),
        ]
          .filter((part): part is string => Boolean(part))
          .join('\n\n') || null
      : null

  const executedTools: string[] = []

  /** مسار الأدوات داخل الجولة الحية فقط — سجل بروتوكول الأدوات، لا ذاكرة وكيل */
  const toolTrail: OpenAIChatMessage[] = []

  const trailTokens = { value: 0 }

  const deliveredFileBlocks: { name: string; language: string; content: string }[] = []

  /* v2.4 (أمر «كان تحقق احس مزال في نضام اجينت فمشروو في انضمه تبه تتحكم بي
   * نضام شات») — الأدوات تُفعَّل حصراً بطلب صريح من المستخدم — @tools —
   * والشات الصريح يبقى شاتاً نقياً.
   * v3: لا يوجد أي تمييز «جلسة وكيل»؛ الأدوات خدمة داخل الشات لا وضع جلسة.
   * v2.13 — مسار ثالث موحد (مثل Claude): مفتاح «Web search» في Settings →
   * General يمنح كل جولة أدوات الويب فقط (scope='web')؛ @tools يبقى المفتاح
   * الوحيد لكل الأدوات (scope='all'). طلب البحث الصريح («ابحث» أو @web)
   * يُنفّذه مسار البحث البحثي مباشرة بلا أدوات معلنة. */
  const webSearchAuto = useSettings.getState().webSearchEnabled
  const toolsSwitchOn = useSettings.getState().toolsEnabled !== false
  const toolsEnabled = request.tools === true || webSearchAuto
  const toolScope: 'all' | 'web' = request.tools === true ? 'all' : 'web'
  /* تعلّم لكل مزوّد+نموذج: إذا رفض النموذج الأدوات سابقاً (مثل phi3.5 على
     Ollama) لا نعيد إعلانها في كل جولة — الجولة تذهب بلا أدوات مباشرة. */
  const toolsUnsupportedKey = buildCapabilityKey({
    providerId: snapshotProviderRecord.id,
    modelId: requestModel,
    endpoint: 'chat.completions',
    capability: 'toolCalling',
  })
  const toolsOfferedInitially = getCapability(toolsUnsupportedKey) !== 'unsupported'

  const KNOWN_TOOL_NAMES: ReadonlySet<string> = registryToolNames()

  const isKnownTool = (name: string): boolean => KNOWN_TOOL_NAMES.has(name)

  const TURN_DEADLINE_MS = engineSettings.loopDeadlineMinutes * 60_000

  const turnStartedAt = Date.now()

  const repeatedCallCounts = new Map<string, number>()

  const toolCallCounts = new Map<string, number>()

  // One main turn: cancels leftover background work and keeps the background
  // lane closed until this turn settles (quota protection).
  const mainTurn = beginMainTurn()

  const ctx = {
    sessionId,
    initial,
    request,
    controller,
    sessionRecord,
    reasoning,
    activeReasoning: reasoning,
    /** v3.8.1 — يُرفع مرة واحدة لكل دورة بعد عدّ استخدام المهارات المحقونة. */
    skillsUseTracked: false,
    requestSnapshot,
    snapshotProviderRecord,
    requestModel,
    requestContext,
    streamTracker,
    engineSettings,
    memoryContext,
    executedTools,
    toolTrail,
    trailTokens,
    deliveredFileBlocks,
    toolsEnabled: toolsEnabled && toolsSwitchOn,
    toolsUnsupportedKey,
    toolScope,
    KNOWN_TOOL_NAMES,
    isKnownTool,
    TURN_DEADLINE_MS,
    turnStartedAt,
    repeatedCallCounts,
    toolCallCounts,
    searchContext: undefined as string | undefined,
    providerContext: requestContext,
    model: requestModel,
    toolAvailability: {} as ToolAvailability,
    tools: [] as import('../../../api/openai.js').OpenAIToolSpec[],
    toolCalls: [] as ToolCall[],
    blockedRepeatCalls: new Set<string>(),
    turnEffort: undefined as EffortLevel | undefined,
    requestEffort: undefined as EffortLevel | undefined,
    TOOL_MAX_STEPS: 0,
    REQUEST_RETRY_BUDGET,
    turnWatchdog: null as unknown as number | NodeJS.Timeout,
    /** S1 — عدد الأدوات التي تنفَّذ الآن (نبض حي داخل سياج مهلتها) */
    activeToolRuns: 0,
reply: initial,
    frame: 0,
    flushFallbackTimer: 0 as unknown as number | NodeJS.Timeout,
    backgroundSignal: mainTurn.signal,
    endMainTurn: mainTurn.end,
    lastFlushAt: Date.now(),
    lastPersistAt: Date.now(),
    lastAnnotateAt: 0,
    watchdogFired: false,
    effortRetried: false,
    maxTokensRetried: false,
    maxTokensStripped: false,
    toolSteps: 0,
    filesDelivered: 0,
    fileWriteAttempts: 0,
    correctiveRoundsUsed: 0,
    lastRoundRealCalls: 0,
    lastRoundFilesDelivered: 0,
    capabilityRefusalFixUsed: false,
    permissionRefusalFixUsed: false,
    claimFixUsed: false,
    deliveryClaimed: false,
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
    toolsOffered: toolsOfferedInitially,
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
    /** v2.12 — silent retries after an interrupted stream with zero renderable text */
    interruptedEmptyRetries: 0,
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
    /** v2.14 — unified citation numbering: first-seen source URLs this turn,
     *  in the same order their blocks were recorded. The registry (view.ts)
     *  numbers sources chronologically, so this counter is the live mirror
     *  of "the next index the registry will assign", and every pack/tool
     *  numbers its sources from it — [citation:N] written by the model then
     *  resolves to the same N the Citations UI renders. */
    citationSeenUrls: new Set<string>(),
  }
  ctx.turnEffort = ctx.reasoning.effort
  ctx.requestEffort = ctx.turnEffort
  ctx.TOOL_MAX_STEPS = computeStepBudget(ctx)
  return ctx
}

export type TurnState = ReturnType<typeof createState>

/** v2.14 — the next registry index a NEW source url will get (chronological). */
export const citationBaseOf = (ctx: TurnState): number => ctx.citationSeenUrls.size

/** Record source urls in block order — mirror of the view registry. */
export const noteTurnSourceUrls = (ctx: TurnState, urls: string[]): void => {
  for (const url of urls) {
    if (url) {
      ctx.citationSeenUrls.add(url)
    }
  }
}

/** Periodic durable save while a reply streams, so a reload/tab close keeps the partial text. */
const STREAM_PERSIST_INTERVAL_MS = 500

export const flush = (ctx: TurnState) => {
  cancelAnimationFrame(ctx.frame)
  ctx.frame = 0
  if (ctx.flushFallbackTimer) {
    globalThis.clearTimeout(ctx.flushFallbackTimer)
    ctx.flushFallbackTimer = 0
  }
  if (ctx.controller.signal.aborted && get().streaming[ctx.sessionId] !== ctx.controller) {
    return
  }
  const now = Date.now()
  ctx.lastFlushAt = now
  noteStreamPulse(ctx.sessionId)
  updateReply(ctx.sessionId, ctx.reply)
  // Relying on pagehide alone loses the partial reply when the unload aborts
  // the IndexedDB write. Persist a throttled snapshot of ONLY the live reply
  // during the stream — never the whole session (O(session) per flush made
  // long sessions stutter and queued megabytes of copies in memory).
  if (now - ctx.lastPersistAt >= STREAM_PERSIST_INTERVAL_MS) {
    ctx.lastPersistAt = now
    persistStreaming(ctx.sessionId, ctx.reply)
  }
}

export const emitStage = (ctx: TurnState, stage: ProcessStageId, detail?: string): string => {
  if (!shouldEmitStage(stage, { toolsRound: ctx.toolsEnabled })) {
    return ''
  }
  const id = `stage_${stage}_${createId()}`
  ctx.reply = {
    ...ctx.reply,
    blocks: [
      ...ctx.reply.blocks,
      {
        type: 'process_stage',
        id,
        stage,
        status: 'active',
        detail,
        round: Math.max(1, ctx.engineRound),
        startedAt: Date.now(),
      } satisfies ProcessStagePart,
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
      block.type === 'process_stage' && block.id === id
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
      block.type === 'process_stage' && block.id === id && block.status === 'active'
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
        block.type === 'process_stage' && block.id === id && block.status === 'active'
          ? { ...block, detail: `${label} · ${seconds}s` }
          : block
      ),
    }
    flush(ctx)
  }, 2000)
  return () => globalThis.clearInterval(timer)
}

export const computeStepBudget = (ctx: TurnState): number =>
  deriveStepBudget({ settings: ctx.engineSettings, question: ctx.request.question, effort: ctx.turnEffort })

export const pushTrail = (ctx: TurnState, ...messages: OpenAIChatMessage[]) => {
  ctx.toolTrail.push(...messages)
  ctx.trailTokens.value += estimateTokens(messages)
}

export const resetTrail = (ctx: TurnState, messages: OpenAIChatMessage[]) => {
  ctx.toolTrail.length = 0
  ctx.toolTrail.push(...messages)
  ctx.trailTokens.value = estimateTokens(ctx.toolTrail)
}

export const isKnownTool = (ctx: TurnState, name: string): boolean =>
  ctx.KNOWN_TOOL_NAMES.has(name)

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
  try {
    if (ctx.snapshotProviderRecord.id === GEMO_CLOUD_PROVIDER_ID && !hasFreshCachedToken()) {
      await ensureFreshToken()
    }
  } catch (error) {
    ctx.endMainTurn()
    throw error
  }
  ctx.controller.signal.addEventListener('abort', () => ctx.streamTracker.noteCancellationRequested(), { once: true })
  streamFlushes.set(sessionId, () => flush(ctx))
  ctx.turnWatchdog = globalThis.setInterval(() => {
    const activeStages = ctx.reply.blocks.flatMap((block) =>
      block.type === 'process_stage' && block.status === 'active'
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
          if (block.type !== 'process_stage') {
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
