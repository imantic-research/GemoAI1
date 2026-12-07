import { createId } from '../../../utils/id.js'
import { ApiError } from '../../api/client.js'
import type { AgentToolCall } from '../../api/types.js'
import { completeText, streamOpenAIMessage, type OpenAIChatMessage } from '../../api/openai.js'
import { generateImage, classifyImageError } from '../../api/imageGen.js'
import { enhanceImagePrompt } from '../../agent/imagePrompt.js'
import { isContextOverflowError, isRetryableApiError } from '../../api/errors.js'
import { isProviderRiskRejection, RISK_STAGE_NOTE } from '../../api/riskRejection.js'
import { buildSearchContext, extractSearchQuery, hasImageIntent, searchWeb } from '../../search/webSearch.js'
import { prepareImagePrompt } from '../imagePrompt.js'
import { canGenerateImage, recordImageGenerated } from '../imageQuota.js'
import { finishLiveProjectBuild } from '../../preview/webProjectState.js'
import { buildThreeDPrompt } from '../threeD.js'
import { describeUploadError } from '../../attachments.js'
import { showToast } from '../../../components/base/toastState.js'
import { useSettings } from '../../settings.js'
import { playSound } from '../../sounds.js'
import { maybeAutoReadAloud } from '../../speech/readAloud.js'
import {
  findAnimatedModelId,
  getActiveModelEffort,
  getModelInfoIn,
  getProviderContext,
  GEMO_CLOUD_PROVIDER_ID,
  resolveImageGen,
  useProviders,
  type ImageGenTarget,
} from '../../providers/store.js'
import { ensureFreshToken, refreshToken } from '../../auth/store.js'
import { recordImageGenerationOutcome } from '../../providers/operationRegistry.js'
import { isChatCapableModel, validateOperation } from '../../providers/modelModality.js'
import { getModelCapabilities } from '../../providers/capabilityRegistry.js'
import type { Provider as ProviderRecord } from '../../providers/types.js'
import { markEffortUnsupported, getSupportedEfforts, type EffortLevel } from '../../providers/capabilities.js'
import { getToolPolicy } from '../../integrations/store.js'
import { deriveSnapshotFromMessage, resolveSnapshotProvider, resolveRequestEffort } from '../requestSnapshot.js'
import { buildAgentTools, createAgentStep, fallbackHintFor, TOOL_SPECS, type ToolAvailability, type ToolContext } from '../../agent/tools.js'
import {
  buildProgressiveTools,
  classifyTaskDomain,
  noteToolUsage,
  resetToolDiscovery,
} from '../../agent/toolDiscovery.js'
import { estimateTextTokens, estimateToolSpecsTokens } from '../../agent/tokenEstimate.js'
import { validateToolInput } from '../../agent/toolSchema.js'
import { scanTextToolCalls } from '../../agent/textToolCall.js'
import { resolveToolName } from '../../agent/toolAliases.js'
import { parseDelegateInput, runSubagent, isSafeParallelTool, type SubagentProgressEvent } from '../../agent/subagent.js'
import { registerSubagentRun, releaseSubagentRun } from '../../agent/subagentControl.js'
import { serializeForModel, toUnifiedResult, capToolOutput } from '../../agent/toolResult.js'
import { isRemoteSandboxConfigured } from '../../agent/toolExecutors.js'
import { resolvePermission } from '../../agent/permissions.js'
import { StreamingTracker, recordStreamMetrics } from '../../agent/streamingMetrics.js'
import { runDeepResearch } from '../../agent/research.js'
import {
  openSearchPanel,
  updateSearchPanelSources,
} from '../../../components/search/searchPanelState.js'
import type { Source as PanelSource } from '../../chat/view.js'
import { getProjectRulesPrompt } from '../../agent/projectRules.js'
import { buildSemanticContextPrompt } from '../../agent/semanticIndex.js'
import { getSkillsPrompt } from '../../agent/skills.js'
import { buildFixInstruction, runJudge, type JudgeEvidence } from '../../agent/qualityGate.js'
import { rememberGeneratedImage } from '../../agent/imageOps.js'
import { parsePlanSteps, parseStructuredPlan } from '../../agent/planCore.js'
import { getProjectContext, toContextPrompt, updateProjectContext } from '../../agent/projectContext.js'
import { buildWorkspaceEnvironmentPrompt, collectZipTextInline, hasZipImports, runZipImports } from '../../agent/workspaceImport.js'
import { loadFile } from '../db.js'
import { bumpAgentSteps, settleAgentPhase, setAgentPhase } from '../../agent/runtime.js'
import type {
  AgentReason,
  AgentStageId,
  AgentStagePart,
  AgentToolName,
  PlanStepPart,
  PluginAuthPart,
  ResearchStepPart,
} from '../../agent/types.js'
import { useEngineSettings } from '../../agent/engineSettings.js'
import {
  annotateStalledStages,
  deriveStepBudget,
  evaluateWatchdogTick,
  MAX_AUTO_CONTINUE_ROUNDS,
  AUTO_CONTINUE_DELAY_MS,
  WATCHDOG_TICK_MS,
} from './streamPhases.js'
import { addMemoryDetailed, extractFromAssistantReply, extractFromUserMessage, toMemoryPrompt, type MemoryCategory } from '../../memory/store.js'
import { extractAndStoreMemories } from '../../memory/extract.js'
import {
  clearCheckpoint,
  markCheckpointConsumed,
  saveCheckpointDebounced,
  summarizeArgs,
  type TaskCheckpoint,
} from '../../agent/checkpoints.js'
import { initBudgetEpochs, tryExtendBudget, deriveAttemptBudget } from '../../agent/budgetEngine.js'
import {
  computeBackoff,
  isRecoverableNetworkError,
  isRecoverableRateLimit,
  readRateLimitInfo,
  waitForOnline,
  waitWithAbort,
} from '../../agent/recovery.js'
import { validateToolResult } from '../../agent/validation.js'
import { selectFallback } from '../../providers/fallbackSelection.js'
import { compactAgentTrail, estimateTokens, sanitizeTrailForResume, summarizeTrailForToollessFallback, trimTrailToSafeBoundary } from '../../agent/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../openaiRequest.js'
import { runSelfCheck, deepCheckTs, type SelfCheckResult } from '../../agent/selfCheck.js'
import { verifyClaimedPaths } from '../../agent/pathVerify.js'
import { listWorkspaceTree } from '../../agent/workspaceFsTools.js'
import { recordImprovementObservation } from '../../agent/improvements.js'
import { getPersona } from '../../agent/personas.js'
import { resolveEngineForTurn } from '../engineRouting.js'
import { cognitiveBus } from '../../core/cognitiveBus.js'
import { runtimeHooks } from '../../core/lifecycleHooks.js'
import { judgeVerdictEvent, memoryWriteEvent, routeEvent, taskSettleEvent, toolDoneEvent } from '../../core/busEvents.js'
import { classifyMode } from '../../core/orchestrator.js'
import { classifyChatIntent } from '../intentClassifier.js'
import { recordDiagnosticEvent } from '../../core/diagnostics.js'
import { getPluginToolPolicy, getPluginToolSpecs, isPluginToolName } from '../../agent/pluginTools.js'
import { getDynamicToolPolicy, isDynamicToolName, executeDynamicToolHardened, syncMcpServers } from '../../agent/mcpManager.js'
import { toolMetrics } from '../../agent/toolMetrics.js'
import { bumpEngineCounter } from '../../agent/toolDiagnostics.js'
import { extractDeliveryFiles } from '../fileDelivery.js'
import { shouldEmitAgentStage } from '../stageGate.js'
import {
  analyzeExecutionProgress,
  completionVerdict,
  correctiveRoundDecision,
  diagnoseToolRefusal,
  detectUnexecutedClaim,
  dedupeToolSpecs,
  DISCOVERY_STREAK_LIMIT,
  discoveryBudgetRefusal,
  isArtifactTool,
  isDiscoveryTool,
  classifyArtifactIntent,
  MAX_CORRECTIVE_ROUNDS,
} from '../../agent/toolContract.js'
import { verifyArtifactDeliveries } from '../../agent/verificationLayer.js'
import { recordFileWrite } from '../../agent/fileTracker.js'
import { notifySystem, requestToolApproval } from '../../notifications/store.js'
import { toolActivity } from '../activity.js'
import { translate } from '../../../i18n/index.js'
import { recordUsage } from '../../usage/store.js'
import { applyEvent, canContinueReply, getReplyText, hasRenderableContent, settleReply } from '../reply.js'
import { dequeueQueuedSend } from './sendQueue.js'
import { createLatestReminder } from '../latestReminder.js'
import type { AssistantMessage, ReplyBlock } from '../types.js'
import {
  clearStreamPulse,
  deletingSessions,
  get,
  getSession,
  persist,
  replyWaiters,
  set,
  noteStreamPulse,
  streamFlushes,
  titleRequests,
  toolCallHash,
  updateReply,
  updateSession,
} from './core.js'
import {
  buildOpenAIRequest,
  collectProjectFiles,
  executeHardened,
  executeHardenedPlugin,
  generateOpenAITitle,
  getSystemPrompt,
  hasUndeliveredCodeBlock,
  isEffortRejected,
  isMaxTokensRejected,
  mapErrorToReason,
  notifyReplyError,
  notifyReplySettled,
  prepareFiles,
  reuploadInvalidatedFiles,
  runtimeCapabilityNote,
  stripDuplicateDeliveries,
  waitForRetry,
  FILE_RETRY_WINDOW_MS,
  type Request,
} from './engine.js'
/** 记忆提取节奏计数器（每 2 轮一次 / 长消息立即；见 settleReply 尾部） */
let extractionTurnCounter = 0


/** v1.24.0 (PHASE 10 根修)：路由器时延表提升为模块级持久表 —— 旧实现每次 routeFor
 *  新建空表且 recordLatency 零调用 → 时延项恒为 0（「惯性死项」）。现在每轮真实
 *  模型往返用 recordLatency 记 EWMA（afterModelResponse 侧），同会话内跨轮积累，
 *  routeFor 的 latency 项成为真实测量。仍是监控-only（applied:false 契约不变）。 */
let routerLatencyTable: import('../../core/modelRouter.js').LatencyTable | null = null

/**
 * v1.45.0（image capability notice 门）：宽松的图像话题词 —— 只用于决定是否
 * 注入「工作区已具备生图能力」的 system 通知（图像配置就绪但本轮未路由时）。
 * 故意比 IMAGE_INTENT_RE 宽（不决定路由，只决定要不要说话），杜绝任何
 * «I'm a text-only AI» 自报家门。 */
const IMAGE_KEYWORD_FALLBACK_RE =
  /\b(?:image|images|picture|pictures|pics?|photo|photos|photograph|draw|drawing|paint|painting|sketch|illustration|artwork|logo|poster|wallpaper|portrait|avatar|sticker|pfp)\b|صور|ارسم|رسم|رسمة|لوحة|لوجو|لوغو/i

/**
 * v1.18.0 التوصيل الحي (4/5 · memory): كل كتابة ذاكرة فعلية تُبث بقرار حاكميتها
 * الحقيقي (add/merge/conflict) وطبقتها ومعرّفها — المرفوض حساس/غير صالح لا يولّد
 * حدثًا زائفًا (memoryWriteEvent يعيد null فلا نشر). الحاكمية نفسها تبقى في store.ts.
 */
const rememberTraced = (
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
/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
export const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  const previousRun = get().streaming[sessionId]
  if (previousRun && previousRun !== controller) {
    previousRun.abort()
  }
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  let lastFlushAt = Date.now()
  /** v1.57.0：上一次「静默标注」时间 —— 标注节流（10s 一次），让等待计数诚实增长。 */
  let lastAnnotateAt = 0
  /** v1.57.0：看门狗中止旗标 —— 与「用户主动停止」严格区分：用户停止 → stopped；
   *  看门狗判定真僵死 → 可重试的 timeout 错误（诚实呈现 + 一键重试入口）。 */
  let watchdogFired = false
  let effortRetried = false
  let maxTokensRetried = false
  let maxTokensStripped = false
  const sessionRecord = getSession(sessionId)
  const engineDecision = resolveEngineForTurn(
    sessionRecord?.mode,
    request.forceAgent === true ? 'agent' : 'auto',
    request.question.content
  )
  const isAgentSession = engineDecision === 'agent'
  cognitiveBus.publish(routeEvent({ mode: engineDecision, forceAgent: request.forceAgent === true }))
  void runtimeHooks.emitHook('onSessionStart', {
    sessionId,
    mode: isAgentSession ? 'agent' : 'chat',
  })
  const persona = isAgentSession ? getPersona(sessionRecord?.agentId ?? 'gemo') : undefined
  const requestThinking = initial.thinking === true
  const requestSnapshot =
    initial.requestSnapshot ??
    deriveSnapshotFromMessage({
      model: initial.model,
      thinking: requestThinking,
      createdAt: initial.createdAt,
    }).snapshot
  /** سجل المزوّد الأصلي للقطة — v1.19.0: يُحل بـ providerId الدقيق أولاً
   * (resolveSnapshotProvider) — تكرار اسم الموديل لدى مزوّدين لم يعد يبدّل
   * مزوّد الرسالة عند Retry/Continue/Resume؛ السقوط لاسم الموديل/النشط حصرٌ
   * على الرسائل القديمة (بلا snapshot) أو المزوّد المحذوف — توافق موثّق. */
  const snapshotProviderRecord = resolveSnapshotProvider(requestSnapshot)
  /** المزوّد-الموديل الحقيقيان لهذا الطلب — لا قراءة حيّة بعدها */
  const requestModel = requestSnapshot.modelId
  /** حل سياق الاتصال للقطة (المفتاح يُقرأ من سجل المزوّد وقت الإرسال — لا يدخل snapshot) */
  if (snapshotProviderRecord.id === GEMO_CLOUD_PROVIDER_ID) {
    await ensureFreshToken()
  }
  const requestContext = getProviderContext(snapshotProviderRecord)
  const clampEffortToModel = (effort: EffortLevel | undefined): EffortLevel | undefined => {
    if (effort === undefined) {
      return undefined
    }
    const modelInfo = getModelInfoIn(snapshotProviderRecord, requestModel)
    const supported = getSupportedEfforts(snapshotProviderRecord.id, modelInfo ?? { id: requestModel })
    return supported.includes(effort) ? effort : undefined
  }
  let agentEffort: EffortLevel | undefined = requestThinking
    ? clampEffortToModel(resolveRequestEffort(initial, requestSnapshot, getActiveModelEffort()))
    : undefined
  let sendReasoningOff = !requestThinking
  const requestEffort = agentEffort
  const streamTracker = new StreamingTracker({
    requestId: `req_${createId()}`,
    sessionId,
    providerId: snapshotProviderRecord.id,
    modelId: requestModel,
  })
  controller.signal.addEventListener('abort', () => streamTracker.noteCancellationRequested(), { once: true })
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    if (controller.signal.aborted && get().streaming[sessionId] !== controller) {
      return
    }
    lastFlushAt = Date.now()
    noteStreamPulse(sessionId)
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  //
  //
  //
  const turnWatchdog = globalThis.setInterval(() => {
    const activeStages = reply.blocks.flatMap((block) =>
      block.type === 'agent_stage' && block.status === 'active'
        ? [{ id: block.id, stage: block.stage as string, status: 'active', detail: block.detail }]
        : []
    )
    const decision = evaluateWatchdogTick({
      aborted: controller.signal.aborted,
      pendingFrame: frame !== 0,
      quietMs: Date.now() - lastFlushAt,
      activeStages,
    })
    if (decision.action === 'flush') {
      flush()
      return
    }
    if (decision.action === 'annotate') {
      if (Date.now() - lastAnnotateAt < 10_000) {
        return
      }
      lastAnnotateAt = Date.now()
      const nextStages = annotateStalledStages(activeStages, decision)
      if (!nextStages) {
        return
      }
      const byId = new Map(nextStages.map((stage) => [stage.id, stage]))
      reply = {
        ...reply,
        blocks: reply.blocks.map((block) => {
          if (block.type !== 'agent_stage') {
            return block
          }
          const patch = byId.get(block.id)
          return patch ? { ...block, detail: patch.detail } : block
        }),
      }
      noteStreamPulse(sessionId)
      updateReply(sessionId, reply)
      return
    }
    if (decision.action === 'hard-stall') {
      watchdogFired = true
      controller.abort(
        new ApiError(
          'timeout',
          `Turn watchdog: no engine output for ${decision.seconds}s (no stream bytes, no tool progress, no heartbeat). Aborting so auto-retry can take over instead of hanging forever.`
        )
      )
    }
  }, WATCHDOG_TICK_MS)

  const agentPipeline = isAgentSession || request.tools === true || request.plan === true
  /** Execution Stages（06–13）：由真实引擎事件写入回复 blocks —— 绝不用计时器模拟进度。
 *  阶段块 id 全局唯一；落定（settleStage）按 id 原位更新，绝无重复行。 */
  const emitStage = (stage: AgentStageId, detail?: string): string => {
    if (!shouldEmitAgentStage(stage, { agentPipeline })) {
      return ''
    }
    const id = `stage_${stage}_${createId()}`
    reply = {
      ...reply,
      blocks: [
        ...reply.blocks,
        {
          type: 'agent_stage',
          id,
          stage,
          status: 'active',
          detail,
          round: Math.max(1, engineRound),
          startedAt: Date.now(),
        } satisfies AgentStagePart,
      ],
    }
    flush()
    return id
  }
  const settleStage = (id: string, status: 'done' | 'failed', detail?: string) => {
    if (!id) {
      return
    }
    reply = {
      ...reply,
      blocks: reply.blocks.map((block) =>
        block.type === 'agent_stage' && block.id === id
          ? { ...block, status, ...(detail !== undefined ? { detail } : {}), endedAt: Date.now() }
          : block
      ),
    }
    flush()
  }

  /**
   * v1.55.0（用户投诉 · «يعلق ما يظهر أنه يشتغل ثم يقول كمل» — إصلاح جذري）：
   * نبضة حياة لمرحلة التنفيذ. الأداة الطويلة (preview_run حتى 56s، python_run,
   * delegate_task, api_request) كانت تُترك بلا أي حدث واجهة بعد كتابة صفّها
   * الأولي — المستخدم يرى «Generating response…» ثابتة لدقيقة ونصف ثم يقفز
   * كل شيء مكتملًا. الآن مرحلة tool_execution تُحدَّث كل ثانيةين بالزمن المنقضي
   * الحقيقي (لا تقدّم مزيّف، لا خطوات وهمية) فيبقى العنوان حيًّا ويُثبت أن العمل
   * مستمر. تُوقف النبضة عند أول حالة نهائية (نجاح/فشل/استثناء).
   */
  const startStageHeartbeat = (id: string, label: string): (() => void) => {
    if (!id) {
      return () => {}
    }
    const startedAt = Date.now()
    const timer = globalThis.setInterval(() => {
      if (controller.signal.aborted) {
        return
      }
      const seconds = Math.round((Date.now() - startedAt) / 1000)
      reply = {
        ...reply,
        blocks: reply.blocks.map((block) =>
          block.type === 'agent_stage' && block.id === id && block.status === 'active'
            ? { ...block, detail: `${label} · ${seconds}s` }
            : block
        ),
      }
      flush()
    }, 2000)
    return () => globalThis.clearInterval(timer)
  }

  /** Dynamic Step Budget：按任务复杂度分配 16–64 步（关闭则固定 32）
   *  v1.57.0：权重表提升到 streamPhases.ts（deriveStepBudget — 纯函数，同权重不变） */
  const engineSettings = useEngineSettings.getState()
  const computeStepBudget = (): number =>
    deriveStepBudget({ settings: engineSettings, question: request.question, agentEffort })

  /** 长期记忆：开启时只检索与本轮相关的条目（绝不全量注入；不改变模型权重） */
  const memoryContext =
    engineSettings.memoryEnabled && !request.prefix
      ? toMemoryPrompt(`${request.question.content}\n${request.question.files.map((file) => file.name).join('\n')}`)
      : null

  let agentSteps = 0
  let filesDelivered = 0
  const executedTools: string[] = []
  let fileWriteAttempts = 0
  let correctiveRoundsUsed = 0
  /** 上一轮纠偏时的进度快照（进展门：新真实执行 / 新交付才允许下一轮） */
  let lastRoundRealCalls = 0
  let lastRoundFilesDelivered = 0
  /** 拒绝诊断每类至多注入一次（bounded —— 不与纠偏预算混用） */
  let capabilityRefusalFixUsed = false
  let permissionRefusalFixUsed = false
  let claimFixUsed = false
  let deliveryClaimed = false
  let imagesGenerated = 0
  let imageHonestyNotice: string | undefined
  let imageCapabilityNotice: string | undefined
  let searchNotice: string | undefined
  let engineRound = 0
  let qualityFixRounds = 0
  let lastSelfCheck: SelfCheckResult | null = null
  let learnedThisTask = false
  let independentVerificationIssues: string[] = []
  let loopGuardTool = ''
  let loopGuardRepeats = 0
  let failStreakTool = ''
  let failStreakCount = 0
  let pathVerificationTriggered = false
  const agentTrail: OpenAIChatMessage[] = []
  const trailTokens = { value: 0 }
  const pushTrail = (...messages: OpenAIChatMessage[]) => {
    agentTrail.push(...messages)
    trailTokens.value += estimateTokens(messages)
  }
  const resetTrail = (messages: OpenAIChatMessage[]) => {
    agentTrail.length = 0
    agentTrail.push(...messages)
    trailTokens.value = estimateTokens(agentTrail)
  }
  const deliveredFileBlocks: { name: string; language: string; content: string }[] = []
  const toolHistory: import('../../agent/checkpoints.js').CheckpointToolRecord[] = []
  const checkpointTaskId = request.resume?.taskId ?? `task_${createId()}`
  // v1.18.4 (PHASE A): مزوّد هذه الرسالة من لقطة الطلب — لا getProviderContext()
  // الحي (الذي كان يجعل مهام الرسائل القديمة/المستأنفة تُرسل للمزوّد النشط
  // الجديد حين يبدّله المستخدم — Request/Provider mismatch الجذري).
  // v1.1.1 Chat/Agent Isolation（用户规格：Chat 必须是干净的对话体验）：
  // 工具循环只在「Agent 会话」或「用户显式请求工具」时启用。
  // 旧 v1.0.6 “一个系统”设计（普通对话自带全部工具 + LIGHT TOOL CONTRACT）会让
  // 一条普通问候消息也进入工具循环 —— 引擎随之落 agent_stage 块（tool_selection /
  // observation / final_response / completion…），普通 Chat 回复里出现 Work steps、
  // Round、Agent 执行指示器。现在：toolsEnabled 只随 Agent 会话或显式 @tools 令牌；
  // 权限仍由 Allow/Auto/Ask 把关；DeepSeek 深度思考（服务端搜索、无客户端工具循环）
  // 维持原有边界。模式选择是唯一真源（会话 mode 按钮），绝不自动切换。
  // v1.1.1 Chat/Agent Isolation + v1.18.0（用户命令，ChatGPT/Claude 风格根治）:
  // 普通聊天现在也能静默使用工具 —— 模型自主决定何时调用（adaptiveChatTools 默认开），
  // 活动行以纯文字直播「Searching… / Creating file…」，但系统契约明确要求模型
  // 绝不播报机制（不说「我正在调用工具」），就像 ChatGPT/Claude 那样安静地干完再答。
  // Agent 会话与 @tools 仍是完整智能体管线；权限由 Allow/Auto/Ask 统一把关不变；
  // DeepSeek 服务端搜索（无客户端工具循环）边界不变。模式按钮仍是唯一引擎真源。
  // v1.24.0（P1 adaptive routing 根修）：「intent: null」路径收敛为真实确定性预检信号。
  // 旧行为：adaptiveChatTools 开启时普通聊天无条件带工具（与设置描述的
  // 「置信度激活」不符，问候/闲聊也背上 7 个工具 schema）。现在：普通聊天先跑
  // classifyChatIntent（纯正则、零模型调用、有金标集测试），needTools 且置信度
  // ≥ 0.6 才进入 chat_augmented；显式 @tools（request.tools === true）与 Agent
  // 会话完全不受影响；Read Only / 逐工具策略仍在上层把关不变。
  // 模式按钮仍是唯一引擎真源 —— 这里只是「聊天要不要带轻工具」的门槛，
  // 绝不切换会话模式（resolveEngineForTurn 不变）。
  // v0.6.0 (Issue 3 root fix, artifact-intent pre-check): when a chat turn
  // explicitly asks to create/save something ("create a 3D ocean scene"), the
  // intent gate no longer locks the tool loop out. Old behavior:
  // classifyChatIntent did not match such phrasing -> toolsEnabled=false ->
  // the model could only paste whole files into the message body (no files,
  // no tool cards - the reported "code in chat but no file" root cause).
  // Artifact intent now opens the silent tool loop on equal footing with the
  // search intent and declares the minimal delivery set
  // (toolDiscovery.ts CHAT_DELIVERY_TOOLS).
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
  // v1.19.0 (توصيل Orchestrator — المستهلك الإنتاجي): قرار toolsEnabled يمر عبر
  // classifyMode (نواة الذكاء الموحدة) بدل التعبير المضمّن — بتطابق حتمي:
  //   agent → agent_loop → true؛ @tools/force → chat_augmented → true؛
  //   chat + adaptiveChatTools + intent واثق → chat_augmented → true؛
  //   chat بلا نية → chat_direct → false (الغياب هو الافتراضي كما وثّق المصنف).
  // القرار يُبث على cognitiveBus (نفس بانية routeEvent).
  const orchestratorDecision = classifyMode({
    mode: isAgentSession ? 'agent' : 'chat',
    forceTools: request.tools === true,
    intent: chatIntent,
    adaptiveChatTools: engineSettings.adaptiveChatTools,
    backgroundEnabled: engineSettings.backgroundTasks,
  })
  const toolsEnabled =
    isAgentSession || request.tools === true || chatSilentTools || orchestratorDecision.mode !== 'chat_direct'
  try {
    const { routeFor, createLatencyTable } = await import('../../core/modelRouter.js')
    routerLatencyTable ??= createLatencyTable()
    const estCost = (modelId: string): number => {
      const id = modelId.toLowerCase()
      if (/^(o1|o3|gpt-4|claude-3|claude-4|glm-4\.6|deepseek-r)/.test(id)) return 0.01
      if (/mini|flash|lite|small|8b|7b/.test(id)) return 0.0006
      return 0.002
    }
    const candidates = snapshotProviderRecord.models.slice(0, 12).map((m) => ({
      providerId: snapshotProviderRecord.id,
      modelId: m.id,
      effortSupport: getSupportedEfforts(snapshotProviderRecord.id, m).length > 0
        ? new Set<string>(getSupportedEfforts(snapshotProviderRecord.id, m))
        : null,
      estCostPer1k: estCost(m.id),
      qualityTier: getSupportedEfforts(snapshotProviderRecord.id, m).length > 0 ? 0.85 : 0.6,
    }))
    const routeDecision = routeFor(
      {
        taskId: checkpointTaskId,
        kind: isAgentSession ? 'tool_heavy' : 'chat',
        complexity: request.question.content.length > 800 ? 3 : request.question.content.length > 200 ? 2 : 1,
        estTokens: estimateTextTokens(request.question.content) * 4,
      },
      candidates,
      engineSettings.routingPolicy,
      routerLatencyTable,
    )
    if (routeDecision) {
      recordDiagnosticEvent('modelRouter', 'route.suggested', routeDecision.reason.slice(0, 160))
    }
  } catch {
    /* التوجيه استكشافي فقط — أي فشل لا يمس الطلب */
  }
  /** Execution Checkpoint：保存可恢复现场（启用且本轮走智能体工具循环时）。
   *  v1.0.9：running 中间落点防抖（checkpoints.ts 内部 ≤每 2.5s 一次），
   *  终态（stopped/failed/resumable/…）依旧立即落盘 —— 恢复语义零损失。
   *  v1.1.0 根因修复：trail 保留「最新」80 条（旧 slice(0,80) 留最旧、丢最近
   *  —— 恢复恰好缺失最新步骤）+ 落盘前 sanitizeTrailForResume（工具轮中途
   *  停止的未配对 tool_calls 会让恢复请求被严格服务商 400 拒绝）。 */
  const saveLoopCheckpoint = (
    status: TaskCheckpoint['status'],
    failure?: TaskCheckpoint['failure'],
    agentTrail?: OpenAIChatMessage[]
  ) => {
    if (!engineSettings.taskCheckpoints || !isAgentSession || !toolsEnabled) {
      return
    }
    saveCheckpointDebounced({
      taskId: checkpointTaskId,
      sessionId,
      goal: request.question.content.slice(0, 400),
      phase: 'agent_loop',
      completedSteps: agentSteps,
      toolHistory: toolHistory.slice(-24),
      agentTrail: sanitizeTrailForResume(trimTrailToSafeBoundary(agentTrail ?? [], 80)),
      filesDelivered,
      failure,
      providerId: requestContext.id,
      modelId: requestModel,
      thinking: requestThinking,
      effort: requestEffort,
      status,
      savedAt: Date.now(),
    })
  }

  try {
    let searchContext: string | undefined
    if (!request.prefix) {
      const researchOn = initial.search === true
      const planAhead = request.skipPlan !== true && !researchOn && request.plan === true
      const wantSearch = !planAhead && researchOn
      const deepPolicy = getToolPolicy('deep_research')
      const webSearchEnabled = getToolPolicy('web_search').enabled
      if (wantSearch && !webSearchEnabled && !controller.signal.aborted) {
        searchNotice = [
          'SYSTEM NOTICE (deep research): the user explicitly requested Deep Research this turn, but the web_search tool is disabled in Settings → Tools, so no live web research can run at all.',
          'In your reply: (1) briefly state (in the user\'s language) that Deep Research could not run because web search is disabled in Settings → Tools;',
          '(2) answer from your own knowledge, clearly flagging that it may be outdated;',
          '(3) never pretend you researched the web, and never cite sources you did not receive.',
        ].join('\n')
      } else if (
        wantSearch &&
        webSearchEnabled &&
        !(deepPolicy.enabled && deepPolicy.permission !== 'deny') &&
        !controller.signal.aborted
      ) {
        searchNotice = [
          'SYSTEM NOTICE (deep research): the user requested Deep Research, but the deep_research tool is disabled in Settings → Tools, so this turn ran a single lightweight web search instead of the full multi-stage research.',
          'In your reply: briefly state (in the user\'s language) that a quick web search was used instead of full Deep Research because the deep_research tool is disabled in Settings → Tools, then answer using the sources you actually received.',
        ].join('\n')
      }
      if (wantSearch && webSearchEnabled && !controller.signal.aborted) {
        if (deepPolicy.enabled && deepPolicy.permission !== 'deny') {
          const searchNeedsApproval =
            resolvePermission('web_search', getToolPolicy('web_search')).action === 'approve' ||
            resolvePermission('read_link', getToolPolicy('read_link')).action === 'approve'
          if (deepPolicy.permission === 'ask' || searchNeedsApproval) {
            setAgentPhase(sessionId, 'waiting')
            const approved = await requestToolApproval(
              { key: 'notificationApprovalTitle' },
              { key: 'researchApprovalBody' },
              60_000,
              controller.signal
            )
            if (controller.signal.aborted) {
              return
            }
            if (!approved) {
              reply = settleReply(reply, 'error', Date.now(), {
                kind: 'protocol',
                message: '',
                localMessage: { key: 'toolApprovalDenied' },
              })
              return
            }
          }
          setAgentPhase(sessionId, 'planning')
          const researchId = `research_${createId()}`
          reply = {
            ...reply,
            status: 'streaming',
            blocks: [
              ...reply.blocks,
              {
                type: 'research_step',
                id: researchId,
                phase: 'planning',
                queries: [],
                searched: 0,
                read: 0,
                sources: 0,
                startedAt: Date.now(),
              } satisfies ResearchStepPart,
            ],
          }
          flush()
          const researchPanelEntry = `research:${researchId}`
          const researchPanelSources: PanelSource[] = []
          const pushPanelSources = (
            hits: { title: string; url: string; snippet: string; siteName: string }[]
          ) => {
            let dirty = false
            for (const hit of hits) {
              if (researchPanelSources.some((source) => source.url === hit.url)) {
                continue
              }
              researchPanelSources.push({
                url: hit.url,
                title: hit.title,
                siteName: hit.siteName,
                publishedAt: null,
                snippet: hit.snippet,
                siteIcon: null,
                index: researchPanelSources.length + 1,
              })
              dirty = true
            }
            if (dirty) {
              updateSearchPanelSources(researchPanelEntry, [...researchPanelSources])
            }
          }
          openSearchPanel(researchPanelEntry, [])
          const patchResearch = (patch: Partial<ResearchStepPart>) => {
            const patched: { block: ResearchStepPart | null } = { block: null }
            reply = {
              ...reply,
              blocks: reply.blocks.map((block) => {
                if (block.type === 'research_step' && block.id === researchId) {
                  patched.block = { ...block, ...patch }
                  return patched.block
                }
                return block
              }),
            }
            flush()
          }
          const pushSearchStep = (
            query: string,
            hits: { title: string; url: string; snippet: string; siteName: string }[]
          ) => {
            pushPanelSources(hits)
            const searchId = `srvtoolu_s_local_${createId()}`
            reply = {
              ...reply,
              blocks: [
                ...reply.blocks,
                {
                  type: 'server_tool_use',
                  id: searchId,
                  name: 'deepseek_web_search',
                  input: { action: 'search', queries: [query] },
                  caller: { type: 'direct' },
                  kind: 'deep_search',
                },
                {
                  type: 'web_search_tool_result',
                  tool_use_id: searchId,
                  kind: 'deep_search',
                  content: hits.map((hit) => ({
                    type: 'web_search_result' as const,
                    title: hit.title,
                    url: hit.url,
                    snippet: hit.snippet,
                    site_icon: null,
                    site_name: hit.siteName,
                    encrypted_content: '',
                    page_age: null,
                  })),
                },
              ],
            }
            flush()
          }
          const result = await runDeepResearch({
            question: request.question.content,
            context: requestContext,
            model: requestModel,
            signal: controller.signal,
            onProgress: patchResearch,
            onSearchStep: pushSearchStep,
            onResearchers: (researchers) => patchResearch({ researchers }),
            onVerification: (verification) => patchResearch({ verification }),
            onSourceMap: (sourceMap) => patchResearch({ sourceMap }),
          })
          if (controller.signal.aborted) {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: 'user_cancelled' })
          } else if (result.ok) {
            patchResearch({ phase: 'writing' })
            searchContext = result.context || undefined
          } else {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: result.reason })
            if (result.reason !== 'user_cancelled') {
              searchNotice = [
                'SYSTEM NOTICE (deep research): the user explicitly requested Deep Research this turn, but the research run failed before collecting usable sources (network error: no search engine or page fetch succeeded).',
                'In your reply: (1) briefly state (in the user\'s language) that live web research failed this turn and no sources could be fetched;',
                '(2) answer from your own knowledge, clearly flagging that it may be outdated;',
                '(3) never pretend you researched the web, and never cite sources you did not receive.',
              ].join('\n')
            }
          }
        } else {
          const query = extractSearchQuery(request.question.content)
          const searchId = `srvtoolu_s_local_${createId()}`
          reply = {
            ...reply,
            status: 'streaming',
            blocks: [
              ...reply.blocks,
              {
                type: 'server_tool_use',
                id: searchId,
                name: 'deepseek_web_search',
                input: { action: 'search', queries: [query] },
                caller: { type: 'direct' },
                kind: 'search',
              },
            ],
          }
          flush()
          const hits = await searchWeb(query, controller.signal)
          reply = {
            ...reply,
            blocks: [
              ...reply.blocks,
              {
                type: 'web_search_tool_result',
                tool_use_id: searchId,
                kind: 'search',
                content: hits.map((hit) => ({
                  type: 'web_search_result' as const,
                  title: hit.title,
                  url: hit.url,
                  snippet: hit.snippet,
                  site_icon: null,
                  site_name: hit.siteName,
                  encrypted_content: '',
                  page_age: null,
                })),
              },
            ],
          }
          flush()
          searchContext = buildSearchContext(query, hits) || undefined
        }
      }
    }
    if (controller.signal.aborted) {
      reply = settleReply(reply, 'stopped', Date.now())
      return
    }
    let AGENT_MAX_STEPS = computeStepBudget()
    let budgetState = initBudgetEpochs(AGENT_MAX_STEPS)
    const AGENT_TOOL_NAMES = new Set<string>([
      ...Object.keys(TOOL_SPECS),
      ...getPluginToolSpecs().map((spec) => spec.function.name),
    ])
    const isKnownTool = (name: string): boolean => {
      const canonical = resolveToolName(name)
      return AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)
    }
    let agentToolsOffered = true
    let rescueUsed = false
    let pathFixUsed = false
    let finalizationRounds = 0
    let AGENT_ATTEMPT_BUDGET = deriveAttemptBudget(AGENT_MAX_STEPS)
    const AGENT_LOOP_DEADLINE_MS = engineSettings.loopDeadlineMinutes * 60_000
    const MAX_PARALLEL_SUBAGENTS = 4
    const remoteSandboxReady = isRemoteSandboxConfigured()
    const loopStartedAt = Date.now()
    const repeatedCallCounts = new Map<string, number>()
    let rateLimitRetries = 0
    let providerFallbackUsed = false
    let networkRetries = 0
    let emptyResponseRetries = 0
    let sessionTokenRetries = 0
    let fileRetryStartedAt: number | null = null
    let fallbackContext: ReturnType<typeof getProviderContext> | null = null
    let fallbackModel: string | null = null
    let attemptedContext = requestContext
    let attemptedModel = requestModel
    let fallbackProviderRecord: ProviderRecord | null = null
    let contextWindowScale = 1
    let overflowShrinks = 0
    if (request.resume) {
      resetTrail(sanitizeTrailForResume(trimTrailToSafeBoundary(request.resume.agentTrail, 80)))
      agentSteps = request.resume.completedSteps
      filesDelivered = request.resume.filesDelivered
      markCheckpointConsumed(sessionId)
      pushTrail({
        role: 'user',
        content:
          request.resume.resumeNote ??
          'Task resumed from the last checkpoint. The tool results above are your completed work — do NOT repeat them. Continue from where you stopped and deliver the final result.',
      })
    }
    resetToolDiscovery(sessionId)
    if (request.resume) {
      for (const message of request.resume.agentTrail) {
        if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
          for (const call of message.tool_calls) {
            noteToolUsage(call.function?.name ?? '', sessionId)
          }
        }
      }
    }
    await syncMcpServers()
    for (let attempt = 0; attempt < AGENT_ATTEMPT_BUDGET; attempt += 1) {
      streamTracker.start()
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      let roundHadContent = false
      try {
        if (attempt > 0 && Date.now() - loopStartedAt > AGENT_LOOP_DEADLINE_MS) {
          settleStage(
            emitStage(
              'error_recovery',
              `attempt budget: ${AGENT_ATTEMPT_BUDGET} rounds or ${engineSettings.loopDeadlineMinutes}min wall clock reached`
            ),
            'failed'
          )
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        const providerContext = fallbackContext ?? requestContext
        attemptedContext = providerContext
        attemptedModel = fallbackModel ?? requestModel
        const prepared = await prepareFiles(sessionId, request)
        const zipSummaries = await runZipImports(sessionId, prepared.question.files, loadFile)
        controller.signal.throwIfAborted()
        const chatZipRelevant = !isAgentSession && (zipSummaries.length > 0 || hasZipImports(sessionId))
        const workspaceContext =
          isAgentSession || chatZipRelevant
            ? (
                await buildWorkspaceEnvironmentPrompt(sessionId, {
                  agent: isAgentSession,
                  zipSummaries,
                  inline: chatZipRelevant ? await collectZipTextInline(sessionId) : undefined,
                })
              ) ?? undefined
            : undefined
        preparing = false
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const model = requestModel
        const planWanted =
          request.skipPlan !== true && !prepared.prefix && request.plan === true
        const activeModelInfo = getModelInfoIn(snapshotProviderRecord, model)
        const imageIntentRequested =
          request.image === true || request.gif === true || hasImageIntent(prepared.question.content)
        const imageIntentRoutable =
          !planWanted && !prepared.prefix && request.threeD !== true && imageIntentRequested
        let imageRoutable = imageIntentRoutable && canGenerateImage()
        if (imageIntentRoutable && !canGenerateImage()) {
          imageHonestyNotice = [
            'SYSTEM NOTICE (image quota): the user has reached the daily image generation limit (5 images per day for this account).',
            'In your reply: tell the user (in their language) in one short, friendly line that the daily limit of 5 images is used up today and resets tomorrow. Do NOT generate an SVG, canvas or CSS drawing as a substitute, and never claim an image was generated.',
          ].join('\n')
        }
        const imageResolution = imageRoutable
          ? resolveImageGen({ chatModelId: model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          : null
        const imageConfigReady =
          (imageRoutable
            ? imageResolution
            : resolveImageGen({ chatModelId: model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          )?.target != null
        const toolAvailability: ToolAvailability = { imageReady: imageConfigReady, remoteReady: remoteSandboxReady }
        let imageTarget: ImageGenTarget | null = imageResolution?.target ?? null
        let imageIntentDetected = imageRoutable && !imageTarget
        if (imageTarget && request.gif === true) {
          imageTarget = { ...imageTarget, modelId: findAnimatedModelId(imageTarget.provider) ?? imageTarget.modelId }
        }
        if (imageIntentDetected && imageResolution?.reason === 'model-modality-incompatible') {
          imageHonestyNotice = [
            'SYSTEM NOTICE (image generation): the request was blocked locally before any network call - the explicitly selected image model is structurally incompatible with image generation.',
            `Preflight diagnosis: ${imageResolution.incompatibility?.explanation ?? 'model modality conflict'}.`,
            `What to do instead: ${imageResolution.incompatibility?.recommendation ?? 'select an image-output model in Settings > Providers > Image Model'}.`,
            'In your reply: tell the user (in their language) that the selected image model is not an image model, that nothing was sent to the provider, and point them to the Image Model setting with the Test button.',
          ].join('\n')
        } else if (imageIntentDetected) {
          imageHonestyNotice = [
            'SYSTEM NOTICE (image generation): the user is asking for a real image, but no image generation model is currently configured for this workspace.',
            'In your reply: (1) say clearly and briefly (in the user\'s language) that real image generation needs an image model which is not configured yet; (2) point them to Settings > Providers > Image Model, where they can pick any configured provider and model for image generation independently of the chat provider, with a Test button to verify it actually works; (3) do NOT generate an SVG, canvas or CSS drawing as a substitute for the requested photo/artwork unless the user explicitly asks for code-drawn graphics; (4) never claim an image was generated.',
          ].join('\n')
        } else if (imageConfigReady && !imageRoutable && IMAGE_KEYWORD_FALLBACK_RE.test(prepared.question.content)) {
          imageCapabilityNotice = [
            'SYSTEM NOTICE (image capability): this workspace HAS a working image generation model. Gemo routes image requests to it automatically.',
            'If the user asks to create, draw, or make an image/photo/picture/logo/artwork and no image card appeared for this turn, never claim you cannot create images and never fake it with SVG, canvas or CSS: briefly ask the user (in their language) to tap + then Image in the composer, or to start their message with "make an image of ...", so the request goes through the image pipeline.',
            'For web/UI/code deliverables keep building the requested artifact.',
          ].join('\n')
        }
        if (imageTarget) {
          const imagePrepared = await prepareImagePrompt(
            prepared.question.content,
            providerContext,
            model,
            {
              referenceImages: prepared.question.files.filter((file) => file.isImage).length,
              signal: controller.signal,
            }
          )
          const prompt = imagePrepared.prompt
          const modalityInfo = imageTarget.provider.models.find((candidate) => candidate.id === imageTarget.modelId)
          const imagePreflight = validateOperation({
            operation: 'image.generation',
            protocol: imageTarget.context.kind,
            baseUrl: imageTarget.context.baseUrl,
            modelId: imageTarget.modelId,
            modelModalities: modalityInfo
              ? { inputModalities: modalityInfo.inputModalities, outputModalities: modalityInfo.outputModalities }
              : undefined,
          })
          if (!imagePreflight.compatible) {
            reply = { ...reply, model: imageTarget.modelId, status: 'streaming' }
            reply = {
              ...reply,
              blocks: [{ type: 'image', image: { url: '', prompt }, startedAt: Date.now() }],
            }
            reply = settleReply(reply, 'error', Date.now(), {
              kind: 'http',
              status: 400,
              message: imagePreflight.explanation,
            })
            break
          }
          reply = { ...reply, model: imageTarget.modelId, status: 'streaming' }
          reply = {
            ...reply,
            blocks: [{ type: 'image', image: { url: '', prompt } }],
          }
          flush()
          const startedAt = Date.now()
          reply = {
            ...reply,
            blocks: [{ type: 'image', image: { url: '', prompt }, startedAt }],
          }
          flush()
          try {
            const enhancedPrompt = await enhanceImagePrompt(
              requestContext,
              requestModel,
              prompt,
              controller.signal
            )
            const finalPrompt = enhancedPrompt ?? prompt
            const result = await generateImage(
              imageTarget.context,
              imageTarget.modelId,
              finalPrompt,
              controller.signal
            )
            recordImageGenerationOutcome(imageTarget.context.id, imageTarget.modelId, {
              ok: true,
              endpoint: result.endpoint,
            })
            rememberGeneratedImage(result.src, prompt)
            imagesGenerated += 1
            recordImageGenerated()
            reply = {
              ...reply,
              blocks: [
                { type: 'image', image: { url: result.src, prompt }, startedAt, endedAt: Date.now() },
              ],
            }
            reply = settleReply(reply, 'done', Date.now())
          } catch (imageError) {
            if (controller.signal.aborted) {
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            const error =
              imageError instanceof ApiError
                ? imageError
                : new ApiError('network', imageError instanceof Error ? imageError.message : String(imageError))
            const imageFailureInfo = classifyImageError(error)
            recordImageGenerationOutcome(imageTarget.context.id, imageTarget.modelId, {
              ok: false,
              kind: imageFailureInfo.kind,
              detail: imageFailureInfo.message,
            })
            reply = settleReply(reply, 'error', Date.now(), {
              kind: error.kind,
              message: error.message,
              status: error.status,
              localMessage: error.localMessage,
            })
          }
          if (!getSession(sessionId)?.title) {
            const fallback = prompt.slice(0, 24)
            if (fallback) {
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title: fallback }))
              persist(sessionId)
            }
          }
          break
        }
        if (!imageTarget && !searchContext && planWanted) {
          const instruction =
            'Analyze the user request and produce an execution plan. Output ONLY JSON (no other text): {"goal": "one-sentence goal", "steps": [{"title": "concrete action", "tools": ["tool_name"]}, ...]}. 3 to 8 steps; pick tools from the available set (e.g. write_file, web_search, python_run, run_js, image_generate, gif_generate, edit_file, search_files, code_analysis, run_tests, preview_run, semantic_search, delegate_task); tools may be an empty array. Write the goal and step titles in the same language as the user request.'
          const planningStageId = emitStage('planning', prepared.question.content.slice(0, 60))
          setAgentPhase(sessionId, 'planning')
          let planText = ''
          try {
            planText = await completeText(
              providerContext,
              {
                model,
                messages: [
                  { role: 'system', content: instruction },
                  { role: 'user', content: prepared.question.content.slice(0, 2000) },
                ],
                max_tokens: 4000,
                temperature: 0.3,
              },
              controller.signal
            )
          } catch {
            planText = ''
          }
          let structured = parseStructuredPlan(planText)
          let steps = structured ? structured.steps.map((step) => step.title) : parsePlanSteps(planText)
          if (steps.length < 2 && !controller.signal.aborted) {
            try {
              const retryText = await completeText(
                providerContext,
                {
                  model,
                  messages: [
                    {
                      role: 'system',
                      content:
                        'Respond with ONLY a single JSON object, no reasoning, no markdown fences, no extra text. Schema: {"goal": string, "steps": [{"title": string, "tools": string[]}]}. The steps array must contain between 3 and 8 items. Write goal and titles in the same language as the user request.',
                    },
                    { role: 'user', content: prepared.question.content.slice(0, 2000) },
                  ],
                  max_tokens: 4000,
                  temperature: 0,
                },
                controller.signal
              )
              const retryStructured = parseStructuredPlan(retryText)
              const retrySteps = retryStructured
                ? retryStructured.steps.map((step) => step.title)
                : parsePlanSteps(retryText)
              if (retrySteps.length >= 2) {
                structured = retryStructured
                steps = retrySteps
              }
            } catch {
            }
          }
          if (steps.length >= 2 && !controller.signal.aborted) {
            settleStage(planningStageId, 'done', `${steps.length} steps`)
            const planBlock: PlanStepPart = {
              type: 'plan_step',
              id: `plan_${createId()}`,
              title: structured?.goal || prepared.question.content.slice(0, 80),
              items: steps.map((text, index) => ({
                text,
                status: 'pending' as const,
                ...(structured?.steps[index]?.tools && structured.steps[index]!.tools!.length > 0
                  ? { tools: structured.steps[index]!.tools!.slice(0, 5) }
                  : {}),
              })),
              state: 'draft',
              startedAt: Date.now(),
            }
            reply = {
              ...reply,
              prefix: false,
              blocks: reply.blocks.filter((block) => block.type !== 'text' || block.text.trim()),
            }
            reply = settleReply(
              { ...reply, status: 'streaming', blocks: [...reply.blocks, planBlock] },
              'done',
              Date.now()
            )
            flush()
            titleRequests.delete(controller)
            if (!getSession(sessionId)?.title) {
              const fallback = prepared.question.content.slice(0, 24)
              if (fallback) {
                updateSession(sessionId, (session) => (session.title ? session : { ...session, title: fallback }))
                persist(sessionId)
              }
            }
            break
          }
          settleStage(planningStageId, 'failed', 'plan parsing failed')
        }
        const consumeStream = async (
          events: AsyncGenerator<import('../../api/types.js').MessageStreamEvent>,
          onToolCalls?: (calls: AgentToolCall[]) => void
        ) => {
          const blockIndexes = new Map<number, number>()
          for await (const event of events) {
            if (!requestThinking) {
              if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
                continue
              }
              if (
                event.type === 'content_block_delta' &&
                (event.delta.type === 'thinking_delta' || event.delta.type === 'signature_delta')
              ) {
                continue
              }
            }
            receivedContent ||= event.type === 'content_block_start' || event.type === 'agent_tool_calls'
            roundHadContent ||= event.type === 'content_block_start' || event.type === 'agent_tool_calls'
            if (event.type === 'content_block_delta' || event.type === 'content_block_start') {
              streamTracker.noteContentEvent()
            } else {
              streamTracker.noteFirstByte()
            }
            if (event.type === 'agent_tool_calls') {
              onToolCalls?.(event.calls)
              continue
            }
            if (
              event.type === 'message_delta' &&
              (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
              event.delta.title?.trim() &&
              titleRequests.has(controller) &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
              titleRequests.delete(controller)
            }
            reply = applyEvent(reply, event, Date.now(), blockIndexes)
            if (document.visibilityState === 'hidden') {
              flush()
            } else if (!frame) {
              frame = requestAnimationFrame(flush)
              globalThis.setTimeout(() => {
                if (frame) {
                  flush()
                }
              }, 200)
            }
          }
        }
        const adaptiveToolingNote = [
          'ADAPTIVE TOOLS: the tools declared in this request are the ones you can call right now.',
          'The full workspace catalog is one tool_list_available call away; tool_search finds and ACTIVATES more capabilities for your next round (already-used and promoted tools stay declared from then on).',
          'Never fabricate a tool name or parameter; if a capability is not among the declared tools and tool_search finds nothing like it, it does not exist here - state the limitation honestly.',
        ].join('\n')
        const autonomyPrompt = toolsEnabled
          ? isAgentSession
            ? [
                'AGENT EXECUTION CONTRACT',
                'Work autonomously: call tools yourself instead of telling the user to do anything, and continue through inspect - plan - act - observe - verify until the task is genuinely complete. Do not stop halfway to ask for confirmation unless a step is destructive or truly ambiguous; when approval is required, describe the exact action and wait for the approval result.',
                'CLARIFICATION: when you genuinely need the user\'s decision or missing context before proceeding (ambiguous scope, deck/site brief details, an irreversible action, or a plan that needs sign-off), ask with the INTERACTIVE CARD, not plain text: emit the gemo-interactive fenced JSON and end your turn - ONE question = an options card (kind choice / permission / plan as appropriate); MULTIPLE questions = ONE clarify questionnaire card ({"kind":"clarify","question":"...","questions":["...","..."]}) - the runtime renders a native answer form and returns the answers as a ▸ marked message that continues this same session and task. Never ask the same clarification again after receiving a ▸ marked answer; plain-text questions and numbered question lists are ALWAYS wrong - they are a defect, not a clarification.',
                'FILE DELIVERY: create each NEW file once with write_file; to modify an EXISTING file ALWAYS use edit_file or apply_patch with the smallest targeted diff - never rewrite an entire existing file from scratch. Inspect a file (read_project_file) before editing it. The anti-rewrite guard rejects write_file on an existing path when the content is mostly identical - in that case switch to edit_file / apply_patch, and only pass overwrite: true for a genuinely intentional full rewrite. New files and edits appear automatically in the Files panel and delivery cards with their exact on-disk content, and every edit shows its real unified diff - so never paste complete file contents in your final message or in code blocks. Close with a concise summary of what was built, changed, and how it was verified.',
                `TOOL USE: ${adaptiveToolingNote}`,
                'DISCOVERY IS NOT EXECUTION (v1.20.0): tool_search / tool_describe / tool_list_available only ACTIVATE tools — discovering them never satisfies the task. After discovering, immediately call the real work tools (write_file, edit_file, web_search, python_run, ...) and keep going until the deliverable exists. A run that ends with discovery-only steps and no artifact is a failed run, not a completed one.',
                'PERMISSION CONTRACT: you do not grant yourself permissions. Obey the active permission mode and each tool policy decision; never describe a blocked or unexecuted operation as completed. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                'EXECUTION REALITY (what this runtime can actually run): Python executes in-browser via python_run (Pyodide; no network, no pip). JavaScript executes via run_js in a sandboxed browser worker - it is NOT Node.js and has no terminal or filesystem. HTML/CSS/JS projects run and screenshot via preview_run in a sandboxed browser - use it to VERIFY web builds before claiming completion. run_tests is the built-in JavaScript test runner (jest-like matchers), not Jest or Vitest. You can WRITE and EDIT files in any language (Rust, Go, Java, Bash, C, and others), but this runtime has no compiler or interpreter for them: deliver the source files, verify them by careful reading and code_analysis, and state plainly that they were not executed here. Never claim to have compiled or run code that this runtime cannot execute.',
                'WORKSPACE IS NOT A WEB SERVER (v1.18.1): the files you create live in the workspace - there is no localhost, 127.0.0.1 or file:// server serving them, so read_link / web_download on such addresses is always wrong. To verify an HTML page use preview_run; to inspect any file use read_project_file; read_link / web_download accept absolute public http(s) URLs only. When you want to re-check something you built, NEVER fetch it over the network - open it with the workspace tools.',
              ].join('\n')
            : [
                'LIGHT TOOL CONTRACT',
                // v1.24.0 (PHASE 6 根修)：括号清单与 CHAT_CORE_TOOLS 实际声明的七件
                // 一一对应 —— 旧文本列出 api_request（聊天不声明）误导模型调用不存在
                // 的工具；URL 边界行同样引用了 agent-only 的 read_project_file/preview_run。
                // v0.6.0 (Issue 3): the declared set now dynamically extends to the
                // delivery set with artifact intent - the contract must match the
                // actually declared tools (the old static "use Agent for heavy work"
                // line contradicted the write_file declared by the same request ->
                // the model refused to act and suggested switching modes instead).
                `A compact toolset is declared for this chat (web search, reading public links, quick calculations via sandboxed Python/JS, memory search, semantic workspace search${chatArtifactIntent ? ', creating and editing workspace files' : ''}). ${adaptiveToolingNote}`,
                'SILENT MECHANICS: use tools whenever they genuinely help, but NEVER narrate the mechanics - never say you are searching / calling a tool / reading a file, and never enumerate tool names in the answer. Just do the work quietly and answer naturally in the user\'s language; the interface already shows the live activity lines to the user.',
                ...(chatArtifactIntent
                  ? [
                      // v0.6.0 (Issue 3 root fix): artifact intent hit -> delivery clause
                      // (same discipline as the agent contract): full files via
                      // write_file, the answer stays a short summary - the Files
                      // panel / delivery cards render them automatically.
                      'FILE DELIVERY: when the user asks for a file, a program, a scene, a page or anything that should exist as a file, create it with write_file (one call per NEW file, full content) instead of pasting the code in the chat; modify existing files with edit_file / apply_patch. The runtime shows delivered files automatically in the Files panel and delivery cards - never repeat complete file contents in your answer, close with a short summary instead. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                    ]
                  : [
                      'For heavy workspace work (creating files, images, multi-step builds) the Agent session is the right tool - suggest it when that is clearly what the user needs. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                    ]),
                'URL BOUNDARY: read_link accepts absolute public http(s) URLs only - there is no localhost or file:// server for workspace files; workspace files are handled in the Agent session, not fetched over the network.',
              ].join('\n')
          : undefined
        const toolPolicyFor = (tool: import('../../agent/types.js').BuiltinToolName) => {
          const policy = getToolPolicy(tool)
          const unified = resolvePermission(
            tool === 'agent_delegate' ? 'delegate_task' : tool,
            policy,
            'builtin'
          )
          if (unified.action === 'block') {
            return { enabled: false, permission: policy.permission }
          }
          return { enabled: policy.enabled, permission: policy.permission }
        }
        const recentContext = prepared.history
          .slice(-2)
          .flatMap((message) => (message.role === 'user' ? [message.content] : []))
          .join('\n')
        const taskDomain = classifyTaskDomain(prepared.question.content, recentContext)
        const artifactIntentDetected =
          isAgentSession && toolsEnabled && classifyArtifactIntent(prepared.question.content)
        const pluginToolSpecs = getPluginToolSpecs()
        const declaredToolsRound1 =
          toolsEnabled && agentToolsOffered
            ? dedupeToolSpecs(
                buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !isAgentSession,
                  sessionKey: sessionId,
                  // v0.6.0 (Issue 3): chat + artifact intent -> delivery set counted in the round-1 reserve
                  includeWriteTools: chatArtifactIntent,
                })
              ).specs
            : []
        const toolsReserveTokens = Math.ceil(estimateToolSpecsTokens(declaredToolsRound1) * 1.4)
        const modelWindow = (
          fallbackModel && fallbackProviderRecord
            ? getModelInfoIn(fallbackProviderRecord, fallbackModel)?.contextLength
            : getModelInfoIn(snapshotProviderRecord, model)?.contextLength
        ) ?? null
        const trailReserveTokens =
          toolsEnabled && isAgentSession
            ? Math.floor(
                (modelWindow && modelWindow > 0 ? modelWindow : UNKNOWN_CONTEXT_WINDOW_TOKENS) *
                  contextWindowScale *
                  0.22
              )
            : 0
        const baseRequest = await buildOpenAIRequest(model, prepared.history, prepared.question, {
          prefix: prepared.prefix,
          searchContext: prepared.prefix ? undefined : searchContext,
          persona,
          agentEffort,
          disableReasoning: sendReasoningOff,
          developmentLoop: isAgentSession && toolsEnabled,
          projectContext: isAgentSession
            ? (() => {
                const context = getProjectContext(sessionId)
                return context ? toContextPrompt(context) ?? undefined : undefined
              })()
            : undefined,
          workspaceContext: prepared.prefix ? undefined : workspaceContext,
          autonomyPrompt,
          memoryContext: memoryContext ?? undefined,
          projectRules:
            isAgentSession && !prepared.prefix
              ? (await getProjectRulesPrompt(sessionId)) ?? undefined
              : undefined,
          semanticContext:
            isAgentSession && !prepared.prefix
              ? (await buildSemanticContextPrompt(sessionId, prepared.question.content)) ?? undefined
              : undefined,
          skillsContext:
            isAgentSession && !prepared.prefix && engineSettings.skillEvolution
              ? getSkillsPrompt(prepared.question.content) ?? undefined
              : undefined,
          imageNotice: imageHonestyNotice ?? imageCapabilityNotice,
          searchNotice,
          threeDContext: request.threeD === true ? buildThreeDPrompt() : undefined,
          toolsReserveTokens,
          trailReserveTokens,
          contextWindowScale,
          capabilityNote: runtimeCapabilityNote(declaredToolsRound1, toolsEnabled && agentToolsOffered),
        })
        while (true) {
          roundHadContent = false
          if (Date.now() - loopStartedAt > AGENT_LOOP_DEADLINE_MS) {
            settleStage(
              emitStage('error_recovery', `wall clock limit reached (${engineSettings.loopDeadlineMinutes}min)`),
              'failed'
            )
            reply = settleReply(reply, 'stopped', Date.now())
            return
          }
          engineRound += 1
          const toolsDecl =
            toolsEnabled && agentToolsOffered
              ? buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !isAgentSession,
                  sessionKey: sessionId,
                  availability: toolAvailability,
                  // v0.6.0 (Issue 3): chat + artifact intent -> delivery set (same criteria every round)
                  includeWriteTools: chatArtifactIntent,
                })
              : []
          const dedupedDecl = dedupeToolSpecs(toolsDecl)
          if (dedupedDecl.duplicates.length > 0) {
            bumpEngineCounter('duplicate_tools_dropped', dedupedDecl.duplicates.length)
            recordDiagnosticEvent(
              'toolContract',
              'tools.duplicates.dropped',
              dedupedDecl.duplicates.slice(0, 8).join(', ').slice(0, 160)
            )
          }
          const tools = dedupedDecl.specs
          if (engineSettings.contextCompaction && agentTrail.length > 0) {
            const contextLength = Math.floor(
              ((fallbackModel && fallbackProviderRecord
                ? getModelInfoIn(fallbackProviderRecord, fallbackModel)?.contextLength
                : getModelInfoIn(snapshotProviderRecord, model)?.contextLength
              ) ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) * contextWindowScale
            )
            const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
            if (trailTokens.value > budget) {
              void runtimeHooks.emitHook('beforeCompaction', {
                sessionId,
                trailMessages: agentTrail.length,
                budgetTokens: budget,
              })
              const compacted = compactAgentTrail(agentTrail, budget)
              if (compacted.compacted) {
                resetTrail(compacted.trail)
              }
              void runtimeHooks.emitHook('afterCompaction', {
                sessionId,
                compacted: compacted.compacted,
                summary: compacted.summary ?? null,
              })
              try {
                const { planContextBudget } = await import('../../agent/contextBudget.js')
                const systemPrompt = getSystemPrompt(persona, { developmentLoop: isAgentSession && toolsEnabled })
                const plan = planContextBudget(
                  [
                    { kind: 'system_instructions', content: systemPrompt, protectRank: 0 },
                    { kind: 'current_user_message', content: request.question.content, protectRank: 0 },
                    { kind: 'agent_trail', content: agentTrail.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n').slice(0, 200_000), protectRank: 6 },
                    { kind: 'tool_results', content: compacted.summary ?? '', protectRank: 3 },
                    { kind: 'active_plan', content: '', protectRank: 2 },
                    { kind: 'checkpoint_info', content: '', protectRank: 4 },
                  ],
                  { contextWindow: contextLength }
                )
                if (plan.compactionReason) {
                  recordDiagnosticEvent('contextBudget', 'compact.trail', plan.compactionReason.slice(0, 160))
                }
              } catch {
                /* القياس لا يعطل الضغط أبدًا */
              }
            }
          }
          const openAIRequest = {
            ...baseRequest,
            ...(fallbackModel ? { model: fallbackModel } : {}),
            messages:
              agentTrail.length > 0
                ? [...baseRequest.messages, ...sanitizeTrailForResume(agentTrail)]
                : baseRequest.messages,
            ...(tools.length > 0 ? { tools, tool_choice: 'auto' as const } : {}),
          }
          if (maxTokensStripped) {
            delete (openAIRequest as { max_tokens?: number }).max_tokens
          }
          let toolCalls: AgentToolCall[] = []
          void runtimeHooks.emitHook('beforeModelRequest', {
            sessionId,
            round: engineRound,
            model: fallbackModel ?? model,
            toolCount: tools.length,
            isAgentSession,
          })
          const modelRequestStartedAt = Date.now()
          setAgentPhase(sessionId, 'streaming')
          await consumeStream(
            streamOpenAIMessage(
              providerContext,
              openAIRequest,
              controller.signal,
              { thinking: requestThinking ? 'keep' : 'block' }
            ),
            (calls) => {
              toolCalls = calls
            }
          )
          void runtimeHooks.emitHook('afterModelResponse', {
            sessionId,
            round: engineRound,
            hasToolCalls: toolCalls.length > 0,
            ms: Date.now() - modelRequestStartedAt,
          })
          if (routerLatencyTable) {
            void import('../../core/modelRouter.js')
              .then(({ recordLatency }) =>
                recordLatency(routerLatencyTable!, fallbackModel ?? model, Date.now() - modelRequestStartedAt)
              )
              .catch(() => {})
          }
          if (toolCalls.length === 0 && !controller.signal.aborted) {
            const scanned = scanTextToolCalls(getReplyText(reply), { fenceTools: tools.length > 0 })
            if (scanned.calls.length > 0) {
              if (tools.length > 0) {
                const usable: AgentToolCall[] = []
                const droppedNotes: string[] = []
                let echoTarget = ''
                for (const call of scanned.calls) {
                  const canonical = resolveToolName(call.name)
                  if (AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)) {
                    usable.push({ ...call, name: canonical })
                    continue
                  }
                  let isEcho = false
                  try {
                    const params = JSON.parse(call.arguments || '{}') as Record<string, unknown>
                    const hinted = typeof params.tool === 'string' ? resolveToolName(params.tool) : ''
                    if (params.error && hinted && (AGENT_TOOL_NAMES.has(hinted) || isDynamicToolName(hinted))) {
                      echoTarget = hinted
                      isEcho = true
                    }
                  } catch {
                    /* وليست JSON — تُهمل كغيرها */
                  }
                  droppedNotes.push(isEcho ? `${call.name}→${echoTarget}` : call.name)
                }
                if (usable.length > 0) {
                  toolCalls = usable
                  bumpEngineCounter('text_tool_calls_parsed', usable.length)
                  recordDiagnosticEvent(
                    'toolContract',
                    'tools.text_call.parsed',
                    usable.map((call) => call.name).slice(0, 8).join(', ')
                  )
                }
                if (droppedNotes.length > 0) {
                  bumpEngineCounter('unknown_tool', droppedNotes.length)
                  recordDiagnosticEvent('toolContract', 'tools.text_call.dropped', droppedNotes.slice(0, 6).join(', '))
                  if (toolCalls.length === 0) {
                    pushTrail({
                      role: 'user',
                      content:
                        'Progress note: your last reply contained tool-call markup that could not be executed' +
                        (echoTarget
                          ? ` — the intended ${echoTarget} call was rejected because its JSON arguments failed to parse`
                          : '') +
                        '. Re-emit that SAME tool call now with valid JSON: every double quote inside a string value must be escaped as \\\\. Tools you can call include: ' +
                        tools
                          .map((spec) => spec.function.name)
                          .slice(0, 24)
                          .join(', ') +
                        '.',
                    })
                  }
                }
              }
              reply = {
                ...reply,
                blocks: reply.blocks
                  .map((block) =>
                    block.type === 'text'
                      ? { ...block, text: scanTextToolCalls(block.text, { fenceTools: tools.length > 0 }).cleaned }
                      : block
                  )
                  .map((block) =>
                    block.type === 'text'
                      ? {
                          ...block,
                          text: block.text
                            .split('\n')
                            .filter((line) => !/^[*•\u2022]{1,5}$/.test(line.trim()))
                            .join('\n'),
                        }
                      : block
                  )
                  .filter((block) => block.type !== 'text' || block.text.trim()),
              }
              flush()
            }
          }
          if (toolCalls.length > 0) {
            toolCalls = toolCalls.map((call) => ({ ...call, name: resolveToolName(call.name) }))
          }
          if (
            toolCalls.length > 0 &&
            agentSteps >= AGENT_MAX_STEPS &&
            !controller.signal.aborted
          ) {
            const extension = tryExtendBudget(budgetState, {
              nextTranche: computeStepBudget(),
              executed: executedTools.length,
              files: filesDelivered,
              deadlineRemainingMs: AGENT_LOOP_DEADLINE_MS - (Date.now() - loopStartedAt),
              dynamicBudget: engineSettings.dynamicStepBudget,
              progressExtension: engineSettings.progressBudgetExtension,
              aborted: controller.signal.aborted,
            })
            if (extension.extended) {
              budgetState = extension.state
              AGENT_MAX_STEPS = budgetState.maxSteps
              AGENT_ATTEMPT_BUDGET = deriveAttemptBudget(budgetState.maxSteps)
              settleStage(
                emitStage('error_recovery', extension.reason),
                'done',
                'budget epoch granted'
              )
            } else if (budgetState.epochs === 0) {
              settleStage(
                emitStage('error_recovery', `budget extension refused — ${extension.reason}`),
                'failed'
              )
            }
          }
          if (toolCalls.length > 0 && agentSteps >= AGENT_MAX_STEPS && !controller.signal.aborted) {
            if (finalizationRounds >= 1) {
              pushTrail(
                ...toolCalls.map((call) => ({
                  role: 'tool' as const,
                  tool_call_id: call.id,
                  content: 'Not executed: this run is finalizing. No further tool calls.',
                }))
              )
              reply = settleReply(reply, 'stopped', Date.now())
              return
            }
            finalizationRounds += 1
            settleStage(
              emitStage('error_recovery', `step budget exhausted (${AGENT_MAX_STEPS} steps) — finalizing without tools`),
              'done',
              'final answer round'
            )
            pushTrail(
              {
                role: 'assistant',
                content: null,
                tool_calls: toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments || '{}' },
                })),
              },
              ...toolCalls.map((call) => ({
                role: 'tool' as const,
                tool_call_id: call.id,
                content:
                  'Not executed: the step budget for this task run is exhausted. Do not retry it now.',
              })),
              {
                role: 'user',
                content:
                  'STEP BUDGET EXHAUSTED: no further tool calls can be executed in this run. Using the results already collected above, deliver your best complete final answer now, in the user\'s language: what was accomplished, what was delivered, and what remains unfinished. Do not promise further tool work in this run.',
              }
            )
            agentToolsOffered = false
            continue
          }
          if (toolCalls.length === 0 || agentSteps >= AGENT_MAX_STEPS || controller.signal.aborted) {
            if (
              toolCalls.length === 0 &&
              toolsEnabled &&
              agentToolsOffered &&
              tools.length > 0 &&
              !prepared.prefix &&
              !rescueUsed &&
              filesDelivered === 0 &&
              !controller.signal.aborted &&
              hasUndeliveredCodeBlock(getReplyText(reply))
            ) {
              rescueUsed = true
              settleStage(
                emitStage('error_recovery', 'delivery rescue: asking the model to write files via write_file'),
                'done'
              )
              pushTrail(
                { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                {
                  role: 'user',
                  content:
                    'You pasted complete file content as code blocks. Deliver every complete file now using the write_file tool (path + full content, one call per file). Then reply with only a short summary listing the delivered files - the runtime shows delivered files in the Files panel and delivery cards automatically, so never repeat their contents.',
                }
              )
              continue
            }
            if (!controller.signal.aborted && isAgentSession && toolsEnabled && agentToolsOffered) {
              const replyHasClarificationCard = getReplyText(reply).includes('```gemo-interactive')
              if (!replyHasClarificationCard) {
                const progress = analyzeExecutionProgress(executedTools)
                if (toolCalls.length === 0 && artifactIntentDetected && filesDelivered === 0) {
                  const refusal = diagnoseToolRefusal(getReplyText(reply), tools.map((spec) => spec.function.name))
                  if (refusal.refused && refusal.reason === 'capability-misunderstanding' && !capabilityRefusalFixUsed) {
                    capabilityRefusalFixUsed = true
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(
                      emitStage('error_recovery', 'execution integrity: model refused to write files (capability misunderstanding) → targeted recovery instruction injected'),
                      'done'
                    )
                    pushTrail(
                      { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                      { role: 'user', content: refusal.instruction ?? '' }
                    )
                    continue
                  }
                  if (refusal.refused && refusal.reason === 'permission-stated' && !permissionRefusalFixUsed) {
                    permissionRefusalFixUsed = true
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(
                      emitStage('error_recovery', 'execution integrity: model cited a permission block → permission clarity instruction injected'),
                      'done'
                    )
                    pushTrail(
                      { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                      { role: 'user', content: refusal.instruction ?? '' }
                    )
                    continue
                  }
                }
                if (toolCalls.length === 0 && filesDelivered === 0 && fileWriteAttempts === 0) {
                  const claim = detectUnexecutedClaim(getReplyText(reply))
                  if (claim.claimed) {
                    deliveryClaimed = true
                    const claimDecision = correctiveRoundDecision({
                      roundsUsed: correctiveRoundsUsed,
                      realToolCallsSinceLastRound: progress.realCalls - lastRoundRealCalls,
                      filesDeliveredSinceLastRound: filesDelivered - lastRoundFilesDelivered,
                    })
                    if (claimDecision.allow && !claimFixUsed) {
                      claimFixUsed = true
                      correctiveRoundsUsed += 1
                      lastRoundRealCalls = progress.realCalls
                      lastRoundFilesDelivered = filesDelivered
                      bumpEngineCounter('integrity_fix_round')
                      settleStage(
                        emitStage(
                          'error_recovery',
                          `execution integrity: unexecuted claim ("${claim.marker}") — reply narrates file changes but 0 tools ran → corrective instruction injected (round ${correctiveRoundsUsed}/${MAX_CORRECTIVE_ROUNDS})`
                        ),
                        'done'
                      )
                      pushTrail(
                        { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                        { role: 'user', content: claim.instruction ?? '' }
                      )
                      continue
                    }
                    settleStage(
                      emitStage(
                        'error_recovery',
                        `execution integrity: unexecuted claim detected but corrective rounds stopped (${claimDecision.reason ?? 'unknown'}) — the claimed file changes were NOT executed`
                      ),
                      'failed',
                      claimDecision.reason === 'no-progress'
                        ? 'the model repeated the same narration without executing any tool'
                        : 'corrective budget exhausted'
                    )
                  }
                }
                const integrity = completionVerdict({
                  artifactIntent: artifactIntentDetected || deliveryClaimed,
                  filesDelivered,
                  fileWriteAttempts,
                  toolSteps: agentSteps,
                  discoveryCalls: progress.discoveryCalls,
                  realToolCalls: progress.realCalls,
                  claimedDelivery: deliveryClaimed,
                })
                if (integrity.outcome === 'discovery-only-progress' || integrity.outcome === 'missing-artifact') {
                  const decision = correctiveRoundDecision({
                    roundsUsed: correctiveRoundsUsed,
                    realToolCallsSinceLastRound: progress.realCalls - lastRoundRealCalls,
                    filesDeliveredSinceLastRound: filesDelivered - lastRoundFilesDelivered,
                  })
                  if (decision.allow && integrity.instruction) {
                    correctiveRoundsUsed += 1
                    lastRoundRealCalls = progress.realCalls
                    lastRoundFilesDelivered = filesDelivered
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(
                      emitStage(
                        'error_recovery',
                        `execution integrity: ${integrity.outcome} (${filesDelivered} file(s) delivered · ${fileWriteAttempts} write attempt(s) · corrective round ${correctiveRoundsUsed}/${MAX_CORRECTIVE_ROUNDS}) → corrective instruction injected`
                      ),
                      'done'
                    )
                    pushTrail(
                      { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                      { role: 'user', content: integrity.instruction }
                    )
                    continue
                  }
                  settleStage(
                    emitStage(
                      'error_recovery',
                      `execution integrity: corrective rounds stopped (${decision.reason ?? 'unknown'}) — outcome remains ${integrity.outcome}`
                    ),
                    'failed',
                    decision.reason === 'no-progress'
                      ? 'no real progress since the last corrective round — further injections would repeat the same failure'
                      : 'corrective budget exhausted'
                  )
                }
                if (integrity.outcome === 'missing-artifact' && filesDelivered === 0) {
                  settleStage(
                    emitStage('completion', `${agentSteps} tool step(s) · 0 file(s) delivered · requested artifact NOT delivered`),
                    'failed',
                    'execution integrity: artifact missing after correction rounds'
                  )
                }
              }
            }
            if (filesDelivered > 0 && !controller.signal.aborted) {
              const deliveredFiles = extractDeliveryFiles(getReplyText(reply))
              const toCheck =
                deliveredFileBlocks.length > 0
                  ? deliveredFileBlocks.map((block) => ({
                      name: block.name,
                      language: block.language,
                      code: block.content,
                      bytes: new TextEncoder().encode(block.content).length,
                    }))
                  : deliveredFiles
              if (toCheck.length > 0) {
                const verifyId = emitStage('verification', `checking ${toCheck.length} delivered file(s)`)
                let independentIssues: string[] = []
                try {
                  const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../agent/workspaceFsTools.js')
                  if (await isWorkspaceAvailable()) {
                    const entries = []
                    for (const file of toCheck) {
                      try {
                        const disk = await readWorkspaceEntry(sessionId, file.name)
                        const diskText = typeof disk === 'string' ? disk : ''
                        entries.push({
                          name: file.name,
                          declaredContent: file.code,
                          existsOnDisk: diskText.length > 0,
                          bytesOnDisk: new TextEncoder().encode(diskText).length,
                          diskPreview: diskText,
                        })
                      } catch {
                        entries.push({
                          name: file.name,
                          declaredContent: file.code,
                          existsOnDisk: false,
                          bytesOnDisk: 0,
                          diskPreview: null,
                        })
                      }
                    }
                    const report = verifyArtifactDeliveries(prepared.question.content, entries)
                    independentIssues = report.checks
                      .filter((item) => !item.ok)
                      .map((item) => `independent verification · ${item.name}: ${item.detail}`)
                    if (!report.ok) {
                      independentVerificationIssues = independentIssues.slice(0, 6)
                    }
                  }
                } catch {
                  /* 验证通道故障 = 诚实未知（不注入假问题，也不谎称通过） */
                }
                const check = runSelfCheck(toCheck)
                lastSelfCheck = check
                settleStage(
                  verifyId,
                  check.ok && independentIssues.length === 0 ? 'done' : 'failed',
                  check.ok && independentIssues.length === 0
                    ? `${toCheck.length} file(s) verified`
                    : `${check.checks.filter((item) => !item.ok).length + independentIssues.length} issue(s) found`
                )
                void deepCheckTs(toCheck, check.checks)
                  .then((upgraded) => {
                    if (upgraded !== check.checks) {
                      const ok = upgraded.every((item) => item.ok)
                      lastSelfCheck = {
                        ...check,
                        checks: upgraded,
                        ok,
                        allRigorous: check.allRigorous && ok,
                        at: Date.now(),
                      }
                    }
                  })
                  .catch(() => {
                    /* 编译层升级失败：保留结构层结论 */
                  })
              }
            }
            if (isAgentSession && !pathFixUsed && !controller.signal.aborted && getReplyText(reply).trim()) {
              try {
                const workspacePaths = (await listWorkspaceTree(sessionId)).map((file) => file.path)
                if (workspacePaths.length > 0) {
                  const verification = verifyClaimedPaths(
                    getReplyText(reply),
                    workspacePaths,
                    deliveredFileBlocks.map((block) => block.name)
                  )
                  if (!verification.ok && verification.missing.length > 0) {
                    pathFixUsed = true
                    pathVerificationTriggered = true
                    settleStage(
                      emitStage('error_recovery', `path verification: ${verification.missing.length} claimed path(s) not found`),
                      'done'
                    )
                    pushTrail(
                      { role: 'assistant', content: getReplyText(reply).slice(0, 6000) },
                      {
                        role: 'user',
                        content: `PATH VERIFICATION FAILED: your reply claims to have created/edited the following path(s), but they do NOT exist in the session workspace: ${verification.missing.join(', ')}. Either perform the claimed actions now with the real file tools (write_file / edit_file on the real paths), or correct the reply to name only paths that actually exist. Never reference a file path that is not real.`,
                      }
                    )
                    continue
                  }
                }
              } catch {
              }
            }
            const maxQualityFixRounds = Math.max(0, engineSettings.maxAutoFixRounds ?? 2)
            if (
              engineSettings.qualityGate !== false &&
              toolsEnabled &&
              !controller.signal.aborted &&
              (agentSteps >= 3 || (artifactIntentDetected && filesDelivered === 0))
            ) {
              const judgeEvidence: JudgeEvidence = {
                request: prepared.question.content,
                files: extractDeliveryFiles(getReplyText(reply)).map((file) => file.name),
                checks: lastSelfCheck?.checks ?? [],
                preview: null,
                toolSteps: agentSteps,
                answerExcerpt: getReplyText(reply),
                imageRequested:
                  imageIntentDetected ||
                  request.image === true ||
                  request.gif === true ||
                  hasImageIntent(prepared.question.content),
                imagesGenerated,
                svgFilesWritten: deliveredFileBlocks.filter((block) =>
                  block.name.toLowerCase().endsWith('.svg')
                ).length,
              }
              const judgeId = emitStage(
                'judgment',
                `judge review (round ${qualityFixRounds + 1}/${Math.max(1, maxQualityFixRounds)})`
              )
              const verdict = await runJudge({
                context: providerContext,
                model: fallbackModel ?? model,
                evidence: judgeEvidence,
                signal: controller.signal,
              })
              if (verdict) {
                cognitiveBus.publish(judgeVerdictEvent(verdict.verdict, verdict.score, sessionId))
              }
              if (verdict && verdict.verdict === 'fail') {
                if (maxQualityFixRounds === 0) {
                  settleStage(
                    judgeId,
                    'failed',
                    `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — review-only mode (auto-fix off), see final answer for the judge note`
                  )
                  reply = {
                    ...reply,
                    blocks: [
                      ...reply.blocks,
                      {
                        type: 'text',
                        isTemplate: true,
                        text: `Quality review (judge): FAIL — ${verdict.score}/100${verdict.note ? ` · ${verdict.note}` : ''}. Auto-fix is disabled in Agent Engine settings; review the noted issues and ask for a fix if needed.`,
                      },
                    ],
                  }
                } else if (qualityFixRounds < maxQualityFixRounds) {
                  qualityFixRounds += 1
                  settleStage(
                    judgeId,
                    'failed',
                    `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — auto-fix round ${qualityFixRounds}`
                  )
                  pushTrail(
                    { role: 'assistant', content: getReplyText(reply).slice(0, 4000) },
                    { role: 'user', content: buildFixInstruction(verdict, qualityFixRounds, Math.max(1, maxQualityFixRounds)) }
                  )
                  continue
                }
                settleStage(
                  judgeId,
                  'failed',
                  `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — auto-fix rounds exhausted, delivering with known issues`
                )
              }
              settleStage(
                judgeId,
                'done',
                verdict
                  ? `judge: pass (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''}`
                  : 'judge unavailable — gate skipped'
              )
            }
            if (!controller.signal.aborted && toolsEnabled) {
              settleStage(emitStage('final_response'), 'done')
            }
            break
          }
          const selectionId = emitStage('tool_selection', toolCalls.map((call) => call.name).join(', '))
          settleStage(selectionId, 'done', `${toolCalls.length} tool call(s)`)
          pushTrail({
            role: 'assistant',
            content: null,
            tool_calls: toolCalls.map((call) => ({
              id: call.id,
              type: 'function' as const,
              function: { name: call.name, arguments: call.arguments || '{}' },
            })),
          })
          let loopGuardInjected = false
          const blockedRepeatCalls = new Set<string>()
          for (const call of toolCalls) {
            const repeatKey = toolCallHash(call.name, call.arguments)
            const repeats = (repeatedCallCounts.get(repeatKey) ?? 0) + 1
            repeatedCallCounts.set(repeatKey, repeats)
            if (repeats >= 4) {
              blockedRepeatCalls.add(call.id)
              bumpEngineCounter('repeat_blocked')
              pushTrail({
                role: 'tool',
                tool_call_id: call.id,
                content:
                  'This exact tool call was already executed multiple times with identical arguments and the result is in the conversation. Do NOT call it again. Use the existing results and move on to the next step or produce the final answer.',
              })
            }
            if (repeats === 3 && !loopGuardInjected) {
              loopGuardInjected = true
              loopGuardTool = call.name
              loopGuardRepeats = repeats
              settleStage(
                emitStage(
                  'error_recovery',
                  'loop detected: corrective instruction injected (identical tool call repeated 3×)'
                ),
                'done',
                'corrective instruction injected'
              )
              pushTrail({
                role: 'user',
                content:
                  'Progress note: you are repeating the same tool call with identical arguments. Review the results you already have above, then continue with a DIFFERENT next step or deliver the final answer.',
              })
            }
          }
          // ---------- v9.6 Tool Execution Pipeline ----------
          const executeToolCall = async (call: AgentToolCall): Promise<void> => {
            let paired = false
            const pairResult = (content: string) => {
              if (paired) {
                return
              }
              paired = true
              pushTrail({
                role: 'tool',
                tool_call_id: call.id,
                content,
              })
            }
            if (controller.signal.aborted) {
              pairResult('Cancelled: the run was stopped before this tool could execute.')
              return
            }
            let execStageId: string | undefined
            let stopStageHeartbeat: (() => void) | undefined
            try {
              const name = call.name as AgentToolName
            if (name === 'memory_save' || name === 'skill_save') {
              learnedThisTask = true
            }
            if (blockedRepeatCalls.has(call.id)) {
              return
            }
            const validation = validateToolInput(call.name, call.arguments)
            if (!validation.ok) {
              bumpEngineCounter('schema_rejected')
              const detail = validation.issues.join('; ')
              settleStage(emitStage('permission_check', `${name} · input rejected`), 'failed', detail.slice(0, 120))
              const unknownTool = validation.issues.some((issue) => issue.startsWith('unknown tool'))
              const availableNames = tools
                .map((spec) => spec.function.name)
                .filter((value, index, all) => all.indexOf(value) === index)
                .slice(0, 40)
                .join(', ')
              pairResult(
                `Input rejected by schema validation: ${detail}. ${
                  unknownTool
                    ? `Available tools: ${availableNames}. Pick the closest real tool and retry once.`
                    : 'Fix the arguments and call again.'
                }`
              )
              return
            }
            const input = validation.input
            if (isDiscoveryTool(name)) {
              const discoveryProgress = analyzeExecutionProgress(executedTools)
              if (discoveryProgress.trailingDiscoveryStreak >= DISCOVERY_STREAK_LIMIT) {
                bumpEngineCounter('discovery_budget_blocked')
                settleStage(
                  emitStage('permission_check', `${name} · discovery budget exhausted`),
                  'failed',
                  `${DISCOVERY_STREAK_LIMIT} discovery-only calls in a row — act with the real tools now`
                )
                const refusalStep = createAgentStep(name, input)
                reply = {
                  ...reply,
                  blocks: [
                    ...reply.blocks,
                    {
                      ...refusalStep,
                      status: 'failed' as const,
                      endedAt: Date.now(),
                      result: {
                        summary: 'discovery budget exhausted',
                        detail: 'discovery is reconnaissance, not execution — the tools above are already active',
                      },
                    },
                  ],
                }
                flush()
                pairResult(discoveryBudgetRefusal(name))
                return
              }
            }
            if (!isKnownTool(name)) {
              bumpEngineCounter('unknown_tool')
              const nearest = [...new Set(tools.map((spec) => spec.function.name))].slice(0, 12).join(', ')
              pairResult(
                `Unknown tool "${call.name}". It is not part of this workspace's tool registry, so it was classified as unknown and NOT executed. Closest declared tools: ${nearest}. Use tool_search with keywords (or tool_list_available) to discover the real callable tools.`
              )
              return
            }
            const toolOrigin = isPluginToolName(name)
              ? ('plugin' as const)
              : isDynamicToolName(name)
                ? ('mcp' as const)
                : ('builtin' as const)
            const policy = isPluginToolName(name)
              ? getPluginToolPolicy(name)
              : isDynamicToolName(name)
                ? getDynamicToolPolicy(name)
                : getToolPolicy(name === 'agent_delegate' ? 'delegate_task' : name)
            const apiRequestReadMethod =
              name === 'api_request' &&
              ['GET', 'HEAD'].includes(
                String((input as { method?: unknown })?.method ?? 'GET').toUpperCase()
              )
            const decision =
              apiRequestReadMethod && resolvePermission(name, policy, toolOrigin).action === 'approve'
                ? ({ action: 'run', reason: 'GET/HEAD api_request is a read-only fetch (no body, no auth headers)' } as const)
                : resolvePermission(name, policy, toolOrigin)
            if (decision.action === 'block') {
              bumpEngineCounter('permission_denied')
              const readonlyBlock = decision.reason.includes('Read Only')
              settleStage(
                emitStage('permission_check', `${name} · ${readonlyBlock ? 'blocked by Read Only mode' : 'not permitted'}`),
                'failed',
                readonlyBlock ? 'read-only permission mode' : 'denied'
              )
              pairResult(
                readonlyBlock
                  ? `Tool "${name}" was blocked: the workspace is in Read Only mode (Settings → Agent Engine → Permissions). Only read/search/analysis tools are allowed. Tell the user, or suggest switching to Standard.`
                  : `Tool "${name}" is disabled or denied by the tool policy (Settings → Integrations → Tools). Continue without it and explain briefly.`
              )
              return
            }
            const toolHookResult = await runtimeHooks.emitHook(
              'beforeToolCall',
              {
                sessionId,
                tool: name,
                args: input,
                permissionAction: decision.action === 'run' ? 'run' : 'approve',
              },
              { signal: controller.signal }
            )
            if (toolHookResult.vetoes.length > 0) {
              bumpEngineCounter('permission_denied')
              settleStage(
                emitStage('permission_check', `${name} · blocked by beforeToolCall hook`),
                'failed',
                toolHookResult.vetoes.map((v) => `${v.id}: ${v.reason.slice(0, 60)}`).join('; ').slice(0, 120)
              )
              pairResult(
                `Tool "${name}" was blocked by a registered beforeToolCall policy hook (${toolHookResult.vetoes[0].reason.slice(0, 120)}). Continue without it and explain briefly.`
              )
              return
            }
            let approved = decision.action === 'run'
            if (decision.action === 'approve') {
              const permissionStageId = emitStage('permission_check', name)
              setAgentPhase(sessionId, 'waiting', { tool: name })
              void runtimeHooks.emitHook('onApprovalRequired', { sessionId, tool: name }, { signal: controller.signal })
              const approvalMapping = toolActivity(name, { input, status: 'running' })
              const approvalLabel = approvalMapping.label
              const actionText =
                approvalLabel.kind === 'key'
                  ? translate(approvalLabel.key, approvalLabel.params)
                  : approvalLabel.text
              approved = await requestToolApproval(
                { key: 'notificationApprovalTitle' },
                { key: 'notificationApprovalBodyGeneric', params: { action: actionText } },
                60_000,
                controller.signal,
                { sessionId, tool: name, detail: actionText }
              )
              if (controller.signal.aborted) {
                settleStage(permissionStageId, 'failed', 'cancelled')
                pairResult('Cancelled: the run was stopped before this tool could execute.')
                return
              }
              if (resolvePermission(name, policy, toolOrigin).action === 'block') {
                settleStage(permissionStageId, 'failed', 'permission revoked during approval window')
                pairResult(
                  `Tool "${name}" was blocked after approval: the permission mode or the tool policy changed while approval was pending. Continue without it and explain briefly.`
                )
                return
              }
              settleStage(permissionStageId, approved ? 'done' : 'failed', approved ? 'approved' : 'declined by user')
            }
            const step = createAgentStep(name, input)
            if (!approved) {
              reply = {
                ...reply,
                blocks: [
                  ...reply.blocks,
                  { ...step, status: 'user_cancelled', endedAt: Date.now() },
                ],
              }
              flush()
              pairResult('The user declined this tool call. Continue without it and explain briefly if needed.')
              return
            }
            execStageId = emitStage('tool_execution', name)
            stopStageHeartbeat = startStageHeartbeat(execStageId, name)
            executedTools.push(name)
            if (isArtifactTool(name)) {
              fileWriteAttempts += 1
            }
            reply = { ...reply, blocks: [...reply.blocks, { ...step, round: engineRound }] }
            flush()
            bumpAgentSteps(sessionId, name)
            const toolContext: ToolContext = {
              provider: providerContext,
              signal: controller.signal,
              projectFiles: () => collectProjectFiles(sessionId),
              workspaceSessionId: sessionId,
              model: requestModel,
              compactTrail: () => {
                const contextLength = Math.floor(
                  (getModelInfoIn(snapshotProviderRecord, model)?.contextLength ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) *
                    contextWindowScale
                )
                const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
                const compacted = compactAgentTrail(agentTrail, budget)
                if (compacted.compacted) {
                  resetTrail(compacted.trail)
                }
                return { compacted: compacted.compacted, summary: compacted.summary }
              },
            }
            const execStartedAt = Date.now()
            let result: import('../../agent/tools.js').ToolExecuteResult & {
              fileBlocks?: { name: string; language: string; content: string }[]
            }
            let imageToolRef: string | null = null
            if (name === 'delegate_task' || name === 'agent_delegate') {
              const delegationStageId = emitStage('delegation', `${String(input.role ?? '').slice(0, 24)}: ${String(input.goal ?? '').slice(0, 50)}`)
              const delegation = parseDelegateInput(input)
              const { beginDelegation } = await import('../../agent/hierarchy.js')
              const leaderRemaining = Math.max(1, AGENT_MAX_STEPS - agentSteps)
              const hierarchyVerdict = beginDelegation(sessionId, {
                role: delegation.role,
                parentDepth: 0,
                parentRemainingSteps: leaderRemaining,
              })
              if (hierarchyVerdict.ok && typeof delegation.maxSteps === 'number') {
                delegation.maxSteps = Math.min(delegation.maxSteps, hierarchyVerdict.budget)
              }
              if (!delegation.goal) {
                settleStage(delegationStageId, 'failed', 'invalid delegation')
                result = {
                  ok: false,
                  summary: 'Invalid delegation',
                  output: 'delegate_task requires a non-empty "goal" describing the self-contained subtask.',
                  reason: 'aborted',
                }
              } else if (!hierarchyVerdict.ok) {
                settleStage(delegationStageId, 'failed', `delegation policy: ${hierarchyVerdict.reason}`)
                result = {
                  ok: false,
                  summary: 'Delegation rejected by hierarchy policy',
                  output: `Delegation denied by the session hierarchy policy (${hierarchyVerdict.reason}). Do not retry the same delegation; complete the work yourself or split it differently within the allowed depth (2) and leaf budget.`,
                  reason: 'aborted',
                }
              } else {
                const subagentTools = buildAgentTools((tool) => {
                  const policy = getToolPolicy(tool)
                  const unified = resolvePermission(tool, policy, 'builtin')
                  return unified.action === 'block'
                    ? { enabled: false, permission: policy.permission }
                    : { enabled: policy.enabled, permission: policy.permission }
                }, toolAvailability).filter((spec) => {
                  const specName = (spec as { function?: { name?: string } }).function?.name
                  if (
                    (specName === 'delegate_task' || specName === 'agent_delegate') &&
                    specName !== name
                  ) {
                    return false
                  }
                  return true
                })
                const runController = new AbortController()
                const onSessionAbort = () => runController.abort()
                controller.signal.addEventListener('abort', onSessionAbort, { once: true })
                registerSubagentRun({
                  stepId: step.id,
                  role: delegation.role,
                  cancel: () => runController.abort(),
                  startedAt: Date.now(),
                })
                const patchSubSteps = (
                  updater: (subs: NonNullable<(typeof step)['subSteps']>) => NonNullable<(typeof step)['subSteps']>
                ) => {
                  reply = {
                    ...reply,
                    blocks: reply.blocks.map((block) =>
                      block.type === 'agent_step' && block.id === step.id
                        ? { ...block, subSteps: updater(block.subSteps ?? []) }
                        : block
                    ),
                  }
                  flush()
                }
                const emitSubagentProgress = (event: SubagentProgressEvent) => {
                  if (event.type === 'step_start') {
                    patchSubSteps((subs) => [
                      ...subs.slice(-11),
                      { tool: event.tool, label: event.label, status: 'running' },
                    ])
                  } else {
                    patchSubSteps((subs) => {
                      for (let index = subs.length - 1; index >= 0; index -= 1) {
                        if (subs[index]!.tool === event.tool && subs[index]!.status === 'running') {
                          const next = [...subs]
                          next[index] = { ...next[index]!, status: event.ok ? 'done' : 'failed' }
                          return next
                        }
                      }
                      return [...subs.slice(-11), { tool: event.tool, label: event.label, status: event.ok ? 'done' : 'failed' }]
                    })
                  }
                }
                let subagentResult: Awaited<ReturnType<typeof runSubagent>>
                try {
                  subagentResult = await runSubagent({
                    role: delegation.role,
                    goal: delegation.goal,
                    depth: 1,
                    allowedTools: delegation.allowedTools,
                    maxSteps: delegation.maxSteps,
                    context: { ...toolContext, subagentToolSpecs: subagentTools },
                    onProgress: emitSubagentProgress,
                    runSignal: runController.signal,
                  })
                  if (
                    !subagentResult.ok &&
                    subagentResult.reason !== 'user_cancelled' &&
                    !controller.signal.aborted &&
                    !runController.signal.aborted
                  ) {
                    emitSubagentProgress({ type: 'step_start', tool: 'retry', label: 'auto-retry after failure' })
                    subagentResult = await runSubagent({
                      role: delegation.role,
                      goal: `${delegation.goal}\n\nNOTE: a previous attempt failed (${subagentResult.summary}). Complete the task properly this time.`,
                      depth: 1,
                      allowedTools: delegation.allowedTools,
                      maxSteps: delegation.maxSteps,
                      context: { ...toolContext, subagentToolSpecs: subagentTools },
                      onProgress: emitSubagentProgress,
                      runSignal: runController.signal,
                    })
                    emitSubagentProgress({ type: 'step_end', tool: 'retry', label: 'auto-retry after failure', ok: subagentResult.ok })
                  }
                } finally {
                  controller.signal.removeEventListener('abort', onSessionAbort)
                  releaseSubagentRun(step.id)
                }
                settleStage(
                  delegationStageId,
                  subagentResult.ok ? 'done' : 'failed',
                  `depth 1 · ${subagentResult.steps} steps · ${subagentResult.toolsUsed.length} tools`
                )
                {
                  const { settleDelegation, detectFileConflicts, inspectDelegationLedger } = await import('../../agent/hierarchy.js')
                  const writtenFiles = (subagentResult.fileBlocks ?? []).map((file) => file.name)
                  if (hierarchyVerdict.ok) {
                    settleDelegation(
                      sessionId,
                      hierarchyVerdict.delegationId,
                      controller.signal.aborted ? 'cancelled' : subagentResult.ok ? 'done' : 'failed',
                      writtenFiles
                    )
                  }
                  try {
                    const { recordOrchestrationEvidence } = await import('../../evolution/agentEvolution.js')
                    const sessionConflicts = detectFileConflicts(
                      inspectDelegationLedger(sessionId)
                        .filter((node) => node.depth === 1 && node.filesWritten.length > 0)
                        .map((node) => ({ role: node.role, files: node.filesWritten }))
                    )
                    recordOrchestrationEvidence({
                      sessionId,
                      role: delegation.role,
                      depth: 1,
                      ok: subagentResult.ok,
                      steps: subagentResult.steps,
                      filesWritten: writtenFiles,
                      conflicts: sessionConflicts.map((conflict) => conflict.file),
                    })
                  } catch {
                  }
                }
                result = subagentResult
                for (const fileBlock of result.fileBlocks ?? []) {
                  filesDelivered += 1
                  deliveredFileBlocks.push(fileBlock)
                  const op = recordFileWrite(sessionId, fileBlock.name, {
                    size: new TextEncoder().encode(fileBlock.content).length,
                    language: fileBlock.language,
                  })
                  if (op === 'created') {
                    reply = {
                      ...reply,
                      blocks: [
                        ...reply.blocks,
                        {
                          type: 'text',
                          isDelivery: true,
                          text: `\n\`\`\`${fileBlock.language} title="${fileBlock.name}"\n${fileBlock.content}\n\`\`\`\n`,
                        },
                      ],
                    }
                  }
                }
              }
            } else {
              if (name === 'image_generate' && !controller.signal.aborted) {
                const queuedPrompt =
                  typeof (input as { prompt?: unknown }).prompt === 'string'
                    ? ((input as { prompt: string }).prompt.trim().slice(0, 200))
                    : ''
                if (queuedPrompt) {
                  imageToolRef = `toolimg_${call.id}`
                  reply = {
                    ...reply,
                    blocks: [
                      ...reply.blocks,
                      {
                        type: 'image',
                        image: { url: '', prompt: queuedPrompt },
                        startedAt: Date.now(),
                        toolRef: imageToolRef,
                      },
                    ],
                  }
                  flush()
                }
              }
              try {
                result = isPluginToolName(name)
                  ? await executeHardenedPlugin(name, input, toolContext)
                  : isDynamicToolName(name)
                    ? await executeDynamicToolHardened(name, input, toolContext)
                    : await executeHardened(name, input, toolContext)
              } catch (error) {
                result = {
                  ok: false,
                  summary: `${name} crashed`,
                  output: `Tool "${name}" threw an unexpected error: ${
                    error instanceof Error ? error.message : String(error)
                  }. Treat it as failed and continue with another approach.`,
                  reason: controller.signal.aborted ? 'aborted' : 'provider_error',
                }
              }
              if (!result.ok && imageToolRef) {
                reply = {
                  ...reply,
                  blocks: reply.blocks.filter(
                    (block) => !(block.type === 'image' && block.toolRef === imageToolRef)
                  ),
                }
                flush()
              }
            }
            stopStageHeartbeat?.()
            settleStage(execStageId, result.ok ? 'done' : 'failed', result.summary)
            cognitiveBus.publish(toolDoneEvent(name, result.ok, Date.now() - execStartedAt, sessionId))
            if (!result.ok && name === failStreakTool) {
              failStreakCount += 1
            } else if (!result.ok) {
              failStreakTool = name
              failStreakCount = 1
            } else {
              failStreakTool = ''
              failStreakCount = 0
            }
            if (failStreakCount >= 3) {
              settleStage(
                emitStage(
                  'error_recovery',
                  `loop detected: "${name}" failed 3× in a row (different arguments) → corrective instruction injected`
                ),
                'done',
                'corrective instruction injected'
              )
              pushTrail({
                role: 'user',
                content: `Progress note: the "${name}" tool has failed 3 times in a row with different arguments. Stop retrying it with variations - the approach itself is wrong. Switch to a different tool or strategy, or deliver the final answer honestly stating what could not be done.`,
              })
              failStreakTool = ''
              failStreakCount = 0
            }
            reply = {
              ...reply,
              blocks: reply.blocks.map((block) =>
                block.type === 'agent_step' && block.id === step.id
                  ? {
                      ...block,
                      status: result.ok
                        ? 'done'
                        : result.reason && result.reason !== 'aborted'
                          ? result.reason
                          : controller.signal.aborted
                            ? ('aborted' as const)
                            : ('failed' as const),
                      endedAt: Date.now(),
                      result: {
                        summary: result.summary,
                        detail: result.output.slice(
                          0,
                          name === 'edit_file' || name === 'apply_patch' ? 2400 : 500
                        ),
                        ...(result.ok && result.fileBlock
                          ? {
                              file: {
                                name: result.fileBlock.name,
                                language: result.fileBlock.language,
                                content: result.fileBlock.content.slice(0, 4000),
                                truncated: result.fileBlock.content.length > 4000,
                              },
                            }
                          : {}),
                      },
                    }
                  : block
              ),
            }
            if (result.ok) {
              settleStage(emitStage('observation', result.summary.slice(0, 80)), 'done')
            }
            let evaluationIssues: string[] | null = null
            if (result.ok && !result.authRequest) {
              const evaluation = validateToolResult(name, input, result)
              settleStage(
                emitStage('evaluation', evaluation.ok ? 'output valid' : evaluation.issues[0]),
                evaluation.ok ? 'done' : 'failed',
                evaluation.ok ? undefined : evaluation.issues.join('; ')
              )
              if (!evaluation.ok) {
                evaluationIssues = evaluation.issues
              }
            }
            if (result.authRequest) {
              const authPart: PluginAuthPart = {
                type: 'plugin_auth',
                id: `auth_${createId()}`,
                app: result.authRequest.app,
                tool: result.authRequest.tool,
                createdAt: Date.now(),
              }
              reply = { ...reply, blocks: [...reply.blocks, authPart] }
            }
            if (result.ok && result.fileBlock) {
              filesDelivered += 1
              deliveredFileBlocks.push(result.fileBlock)
              let artifactVerificationNote: string | undefined
              try {
                const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../agent/workspaceFsTools.js')
                if (await isWorkspaceAvailable()) {
                  const onDisk = await readWorkspaceEntry(sessionId, result.fileBlock.name)
                  const onDiskBytes = typeof onDisk === 'string' ? new TextEncoder().encode(onDisk).length : 0
                  if (onDiskBytes > 0) {
                    artifactVerificationNote = `verified on disk (${result.fileBlock.name} · ${onDiskBytes} bytes)`
                  } else {
                    artifactVerificationNote = `NOT found in workspace after write (${result.fileBlock.name}) — treated as undelivered`
                    evaluationIssues = [
                      ...(evaluationIssues ?? []),
                      `artifact verification failed: "${result.fileBlock.name}" is empty or missing in the workspace after the write — fix the write and deliver again`,
                    ]
                  }
                }
              } catch {
                /* 核验通道故障 = 诚实未知（不注入假问题，也不谎称已核验） */
              }
              if (artifactVerificationNote) {
                settleStage(
                  emitStage('verification', `${name} → ${artifactVerificationNote}`),
                  artifactVerificationNote.startsWith('verified') ? 'done' : 'failed'
                )
              }
              if (artifactVerificationNote?.startsWith('verified')) {
                try {
                  const onDiskNow = await (async () => {
                    try {
                      const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../agent/workspaceFsTools.js')
                      if (await isWorkspaceAvailable()) {
                        return await readWorkspaceEntry(sessionId, result.fileBlock!.name)
                      }
                    } catch {
                      /* 读不到就用交付内容回落 */
                    }
                    return null
                  })()
                  const liveContent = onDiskNow ?? result.fileBlock!.content
                  const { syncLiveProjectFile } = await import('../../preview/webProjectState.js')
                  syncLiveProjectFile(sessionId, {
                    name: result.fileBlock!.name,
                    language: result.fileBlock!.language,
                    content: liveContent,
                  })
                  const artifactsState = await import('../../../components/artifacts/artifactsPanelState.js')
                  const lowerName = result.fileBlock!.name.toLowerCase()
                  const previewKind = lowerName.endsWith('.svg')
                    ? ('svg' as const)
                    : lowerName.endsWith('.html') || lowerName.endsWith('.htm')
                      ? ('html' as const)
                      : lowerName.endsWith('.md') || lowerName.endsWith('.markdown')
                        ? ('markdown' as const)
                        : null
                  if (previewKind) {
                    const entryKey = `tracker-${sessionId}/${result.fileBlock!.name}`
                    const canvasState = artifactsState.useArtifactsPanel.getState()
                    if (canvasState.artifact?.entry !== entryKey) {
                      artifactsState.openLiveArtifact(entryKey, {
                        kind: previewKind,
                        language: result.fileBlock!.language || (previewKind === 'svg' ? 'svg' : previewKind === 'markdown' ? 'md' : 'html'),
                        code: liveContent,
                      })
                    } else {
                      artifactsState.syncArtifactFileVersion(sessionId, result.fileBlock!.name, liveContent)
                    }
                  } else {
                    artifactsState.syncArtifactFileVersion(sessionId, result.fileBlock!.name, liveContent)
                  }
                } catch {
                  /* 预览未打开 / 同步通道故障 —— 不影响主流程 */
                }
              }
              const op = recordFileWrite(sessionId, result.fileBlock.name, {
                size: new TextEncoder().encode(result.fileBlock.content).length,
                language: result.fileBlock.language,
              })
              if (op === 'created') {
                reply = {
                  ...reply,
                  blocks: [
                    ...reply.blocks,
                    {
                      type: 'text',
                      isDelivery: true,
                      text: `\n\`\`\`${result.fileBlock.language} title="${result.fileBlock.name}"\n${result.fileBlock.content}\n\`\`\`\n`,
                    },
                  ],
                }
              }
            }
            if (result.ok && result.imageBlocks && result.imageBlocks.length > 0) {
              imagesGenerated += result.imageBlocks.length
              const now = Date.now()
              for (const block of result.imageBlocks.slice(0, 12)) {
                const placeholderIndex =
                  imageToolRef != null
                    ? reply.blocks.findIndex(
                        (candidate) => candidate.type === 'image' && candidate.toolRef === imageToolRef
                      )
                    : -1
                const finalBlock = {
                  type: 'image' as const,
                  image: { url: block.url, prompt: block.prompt ?? '' },
                  startedAt: now,
                  endedAt: now,
                }
                if (placeholderIndex >= 0) {
                  const blocks = [...reply.blocks]
                  blocks[placeholderIndex] = finalBlock
                  imageToolRef = null
                  reply = { ...reply, blocks }
                } else {
                  reply = {
                    ...reply,
                    blocks: [...reply.blocks, finalBlock],
                  }
                }
              }
              if (imageToolRef != null) {
                reply = {
                  ...reply,
                  blocks: reply.blocks.filter(
                    (block) => !(block.type === 'image' && block.toolRef === imageToolRef)
                  ),
                }
              }
            }
            flush()
            const unified = toUnifiedResult(result, {
              tool: name,
              callId: call.id,
              durationMs: Date.now() - execStartedAt,
              origin: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
              issues: evaluationIssues ?? undefined,
            })
            let trailContent = capToolOutput(name, serializeForModel(unified))
            if (!result.ok) {
              const fallbackHint = fallbackHintFor(name)
              if (fallbackHint) {
                trailContent += `\n${fallbackHint}`
              }
            }
            if (evaluationIssues) {
              trailContent += `\n\nVALIDATION ISSUES (fix or work around them, do not pretend they passed): ${evaluationIssues.join('; ')}`
            }
            pairResult(trailContent)
            agentSteps += 1
            noteToolUsage(name, sessionId)
            toolMetrics.record({
              tool: name,
              ok: result.ok,
              ms: Date.now() - execStartedAt,
              cancelled: !result.ok && (result.reason === 'user_cancelled' || controller.signal.aborted),
              at: Date.now(),
            })
            void runtimeHooks.emitHook('afterToolCall', {
              sessionId,
              tool: name,
              ok: result.ok,
              ms: Date.now() - execStartedAt,
              source: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
            })
            toolHistory.push({
              tool: name,
              argsSummary: summarizeArgs(input),
              ok: result.ok,
              summary: result.summary.slice(0, 120),
              at: Date.now(),
            })
            saveLoopCheckpoint('running', undefined, agentTrail)
            } catch (error) {
              stopStageHeartbeat?.()
              if (execStageId !== undefined) {
                settleStage(
                  execStageId,
                  'failed',
                  `${call.name} crashed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 160)
                )
              }
              pairResult(
                `Tool "${call.name}" crashed while processing its result: ${
                  error instanceof Error ? error.message : String(error)
                }. Treat it as failed and continue with another approach.`
              )
            }
          }
          const remainingBudget = AGENT_MAX_STEPS - agentSteps
          const batch = toolCalls.slice(0, Math.max(1, remainingBudget))
          const droppedCalls = toolCalls.slice(batch.length)
          if (droppedCalls.length > 0) {
            for (const call of droppedCalls) {
              if (blockedRepeatCalls.has(call.id)) {
                continue
              }
              pushTrail({
                role: 'tool',
                tool_call_id: call.id,
                content:
                  'Not executed: the step budget for this task run is exhausted. Do not retry in this run; if essential, describe it in your final answer.',
              })
            }
          }
          streamTracker.noteToolCallStart()
          const parallelBatch: AgentToolCall[] = []
          const delegationBatch: AgentToolCall[] = []
          const sequentialBatch: AgentToolCall[] = []
          for (const call of batch) {
            const name = call.name as AgentToolName
            const policy = isPluginToolName(name)
              ? getPluginToolPolicy(name)
              : isDynamicToolName(name)
                ? getDynamicToolPolicy(name)
                : getToolPolicy(name === 'agent_delegate' ? 'delegate_task' : name)
            const batchOrigin: import('../../agent/permissions.js').ToolOrigin = isPluginToolName(name)
              ? 'plugin'
              : isDynamicToolName(name)
                ? 'mcp'
                : 'builtin'
            const needsInteraction = !isKnownTool(name) || resolvePermission(name, policy, batchOrigin).action !== 'run'
            const delegating = name === 'delegate_task' || name === 'agent_delegate'
            if (
              !needsInteraction &&
              !delegating &&
              isSafeParallelTool(name) &&
              isKnownTool(name)
            ) {
              parallelBatch.push(call)
            } else if (
              !needsInteraction &&
              delegating &&
              isKnownTool(name) &&
              delegationBatch.length < MAX_PARALLEL_SUBAGENTS
            ) {
              delegationBatch.push(call)
            } else {
              sequentialBatch.push(call)
            }
          }
          if (parallelBatch.length + delegationBatch.length > 1) {
            settleStage(
              emitStage(
                'tool_execution',
                `running ${parallelBatch.length + delegationBatch.length} tools in parallel`
              ),
              'done'
            )
          }
          await Promise.allSettled(parallelBatch.map((call) => executeToolCall(call)))
          const delegationBatchFiles: { role: string; files: string[] }[] = []
          await Promise.allSettled(
            delegationBatch.map(async (call) => {
              await executeToolCall(call)
              let role = 'subagent'
              try {
                role = parseDelegateInput(JSON.parse(call.arguments || '{}') as Record<string, unknown>).role
              } catch {
                role = 'subagent'
              }
              const { inspectDelegationLedger } = await import('../../agent/hierarchy.js')
              const written = inspectDelegationLedger(sessionId)
                .filter((node) => node.role === role && node.filesWritten.length > 0)
                .flatMap((node) => node.filesWritten)
              delegationBatchFiles.push({ role, files: [...new Set(written)] })
            })
          )
          {
            const { detectFileConflicts } = await import('../../agent/hierarchy.js')
            const conflicts = detectFileConflicts(delegationBatchFiles)
            if (conflicts.length > 0) {
              const conflictLines = conflicts
                .slice(0, 4)
                .map((conflict) => `- ${conflict.file}: written by ${[...new Set(conflict.roles)].join(', ')}`)
                .join('\n')
              pushTrail({
                role: 'user',
                content: `COORDINATION NOTE (engine): parallel subagents wrote the same files:\n${conflictLines}\nBefore the final answer, read the final file contents (read_project_file) and reconcile — the delivery panel keeps the last write, but conflicting edits may have lost required changes. Mention the reconciliation in your summary if content differs from any agent's claim.`,
              })
            }
            const delegatedFilesNow = deliveredFileBlocks.length
            if (delegatedFilesNow > 0 && isAgentSession) {
              pushTrail({
                role: 'user',
                content: `VERIFICATION NOTE (engine): subagents delivered ${delegatedFilesNow} file(s) this session. Before presenting the result: (1) verify the key files actually exist and contain what was claimed (read_project_file / list_project_files); (2) run the strongest available check (preview_run for web projects, run_tests for code); (3) never present a subagent's claim as verified without your own tool result.`,
              })
            }
          }
          for (const call of sequentialBatch) {
            await executeToolCall(call)
          }
          setAgentPhase(sessionId, 'working')
          streamTracker.noteToolCallEnd()
        }
        if (isAgentSession && filesDelivered > 0) {
          const deliveredBodies = new Set(
            reply.blocks.flatMap((block) =>
              block.type === 'text' && block.isDelivery
                ? extractDeliveryFiles(block.text).map((file) => file.code.replace(/\s+/g, ' ').trim())
                : []
            )
          )
          if (deliveredBodies.size > 0) {
            reply = {
              ...reply,
              blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
                if (block.type !== 'text' || block.isDelivery) {
                  return [block]
                }
                const deduped = stripDuplicateDeliveries(block.text, deliveredBodies)
                return deduped ? [{ ...block, text: deduped }] : []
              }),
            }
          }
        }
        if (toolsEnabled && agentSteps > 0 && !controller.signal.aborted) {
          settleStage(
            emitStage(
              'completion',
              `${agentSteps} tool step(s) · ${filesDelivered} file(s) delivered${
                independentVerificationIssues.length > 0
                  ? ` · ${independentVerificationIssues.length} verification issue(s)`
                  : ''
              }`
            ),
            independentVerificationIssues.length > 0 ? 'failed' : 'done',
            independentVerificationIssues.length > 0
              ? independentVerificationIssues.join(' | ').slice(0, 400)
              : undefined
          )
          if (engineSettings.memoryEnabled && !learnedThisTask && (filesDelivered > 0 || agentSteps >= 8) && !request.prefix) {
            const fileNames = extractDeliveryFiles(getReplyText(reply)).map((file) => file.name).slice(0, 6).join(', ')
            const verified = lastSelfCheck ? (lastSelfCheck.ok ? 'self-check verified' : 'self-check found issues') : 'self-check not run'
            rememberTraced(
              `Task done: "${request.question.content.replace(/\s+/g, ' ').slice(0, 110)}" — ${filesDelivered} file(s)${fileNames ? ` (${fileNames})` : ''}, ${agentSteps} tool steps, ${verified}.`,
              'workflow',
              { source: 'auto', baseScore: 0.55 }
            )
          }
        }
        if (
          !controller.signal.aborted &&
          reply.stopReason !== 'refusal' &&
          !hasRenderableContent(reply)
        ) {
          if (emptyResponseRetries < 1) {
            emptyResponseRetries += 1
            settleStage(
              emitStage('error_recovery', 'provider returned an empty answer → retrying once'),
              'done'
            )
            reply = {
              ...reply,
              status: 'streaming',
              error: undefined,
              blocks: reply.blocks.filter(
                (block) =>
                  block.type === 'agent_step' ||
                  block.type === 'agent_stage' ||
                  block.type === 'research_step' ||
                  block.type === 'plan_step' ||
                  block.type === 'plugin_auth'
              ),
            }
            flush()
            const survived = await waitWithAbort(900, controller.signal)
            if (!survived) {
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            attempt -= 1
            continue
          }
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: 'provider completed without producing any usable answer content',
            localMessage: { key: 'errorEmptyResponse' },
            retryable: true,
          })
          break
        }
        if (controller.signal.aborted && watchdogFired) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'timeout',
            message: 'engine stalled with no output for over 90s (watchdog)',
            localMessage: { key: 'errorStalledEngine' },
            retryable: true,
          })
          break
        }
        reply = settleReply(reply, controller.signal.aborted ? 'stopped' : 'done', Date.now())
        if (!controller.signal.aborted) {
          try {
            const { recordChatCompletionOutcome } = await import('../../providers/operationRegistry.js')
            recordChatCompletionOutcome(providerContext.id, model, { ok: true })
          } catch {
            /* 回执通道故障不影响主流程 */
          }
        }
        if (titleRequests.has(controller) && !get().importingHistory) {
          titleRequests.delete(controller)
          void generateOpenAITitle(sessionId, providerContext, model, prepared.question)
        }
        break
      } catch (error) {
        if (controller.signal.aborted) {
          if (watchdogFired) {
            reply = settleReply(reply, 'error', Date.now(), {
              kind: 'timeout',
              message: error instanceof Error ? error.message : 'engine stalled (watchdog)',
              localMessage: { key: 'errorStalledEngine' },
              retryable: true,
            })
          } else {
            reply = settleReply(reply, 'stopped', Date.now())
          }
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        if (error instanceof ApiError && isProviderRiskRejection(error)) {
          settleStage(emitStage('error_recovery', RISK_STAGE_NOTE), 'failed')
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: { key: 'replyRiskRejected' },
            retryable: false,
          })
          break
        }
        if (
          error instanceof ApiError &&
          error.status === 401 &&
          error.serverType === 'auth_session' &&
          !receivedContent &&
          !controller.signal.aborted &&
          sessionTokenRetries < 1
        ) {
          sessionTokenRetries += 1
          const recoveryId = emitStage(
            'error_recovery',
            'session identity rejected → refreshing token and resending'
          )
          const freshToken = await refreshToken()
          if (!freshToken) {
            settleStage(recoveryId, 'failed', 'no signed-in identity to refresh')
            reply = settleReply(reply, 'error', Date.now(), {
              kind: error.kind,
              message: error.message,
              status: error.status,
              localMessage: { key: 'replySessionExpired' },
              retryable: false,
            })
            break
          }
          if ((fallbackContext ?? requestContext).id === GEMO_CLOUD_PROVIDER_ID) {
            fallbackContext = getProviderContext(snapshotProviderRecord)
          }
          settleStage(recoveryId, 'done', 'identity refreshed — resending')
          attempt -= 1
          continue
        }
        // ---------- v9.5.1 Rate Limit Recovery（Stage 11 Error Recovery） ----------
        // 429 / 限流 / 服务繁忙：读 Retry-After → 指数退避+抖动 → 有限重试；
        // 可选备用 provider（用户明确允许才切换，绝不静默）；配额耗尽不重试。
        // v0.6.0 (Issue 4 root fix): drop the `error instanceof ApiError` gate.
        // isRecoverableRateLimit already returns true for plain errors whose
        // message contains "Too many requests" / 429 (commit 28348b1 added the
        // detection half), but this instanceof blocked the other half: a bare
        // Error("Too many requests. Please try again later.") thrown by a
        // provider proxy / gateway was judged recoverable yet never retried ->
        // the user still saw the error. Judging and retrying now share one
        // contract; Retry-After is read by the widened readRateLimitInfo for
        // any error shape (bare Error included).
        if (
          engineSettings.autoRetryRateLimit &&
          !receivedContent &&
          isRecoverableRateLimit(error)
        ) {
          if (!providerFallbackUsed && engineSettings.allowProviderFallback) {
            const currentId = fallbackContext?.id ?? getProviderContext().id
            const selection = selectFallback(
              useProviders
                .getState()
                .providers.filter((item) => item.kind === 'openai')
                .map((item) => {
                  const dm = item.defaultModel ?? item.models.find((m) => isChatCapableModel(m))?.id ?? null
                  const model = item.models.find((m) => m.id === dm)
                  const caps = model ? getModelCapabilities(item as unknown as { id: string; kind: string }, model) : undefined
                  return {
                    id: item.id,
                    label: item.name,
                    baseUrl: item.baseUrl,
                    apiKey: (item.apiKey ?? '').trim(),
                    defaultModel: dm,
                    health: 'healthy' as const,
                    capabilities: caps
                      ? {
                          streaming: caps.streaming === 'supported',
                          toolCalling: caps.toolCalling === 'supported',
                          parallelToolCalls: caps.parallelToolCalls === 'supported',
                          vision: caps.vision === 'supported',
                          reasoning: caps.reasoning === 'supported',
                          contextWindow: caps.contextWindow ?? null,
                        }
                      : undefined,
                  }
                }),
              currentId,
              {
                needsStreaming: true,
                needsToolCalls: request.tools === true,
              }
            )
            const candidate = selection.selected
              ? {
                  id: selection.selected.id,
                  label: selection.selected.label,
                  baseUrl: selection.selected.baseUrl,
                  apiKey: selection.selected.apiKey,
                  defaultModel: selection.selected.defaultModel,
                }
              : null
            if (candidate) {
              const providerRecord = useProviders.getState().providers.find((item) => item.id === candidate.id)
              if (providerRecord) {
                providerFallbackUsed = true
                fallbackContext = getProviderContext(providerRecord)
                fallbackModel = candidate.defaultModel
                fallbackProviderRecord = providerRecord
                const recoveryId = emitStage(
                  'error_recovery',
                  `rate limited → switching to provider "${candidate.label}"${fallbackModel ? ` (${fallbackModel})` : ''}`
                )
                settleStage(recoveryId, 'done')
                showToast({
                  key: 'providerFallbackNotice',
                  params: { provider: candidate.label },
                })
                attempt -= 1
                continue
              }
            }
          }
          if (rateLimitRetries < engineSettings.rateLimitMaxRetries) {
            rateLimitRetries += 1
            // v0.6.0: readRateLimitInfo is widened to unknown - retryAfterMs is
            // read uniformly from any error shape (ApiError structured value or
            // seconds parsed from the message). Retry-After still wins over
            // exponential backoff, capped at max(backoffMaxMs, 30s) as before.
            const info = readRateLimitInfo(error)
            const delay = computeBackoff(rateLimitRetries, info.retryAfterMs)
            const waitSeconds = Math.max(1, Math.round(delay / 1000))
            const recoveryId = emitStage(
              'error_recovery',
              `rate limit detected · waiting ${waitSeconds}s before retry ${rateLimitRetries}/${engineSettings.rateLimitMaxRetries}`
            )
            setAgentPhase(sessionId, 'waiting')
            const survived = await waitWithAbort(delay, controller.signal)
            if (!survived) {
              settleStage(recoveryId, 'failed', 'cancelled while waiting')
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            settleStage(recoveryId, 'done', 'resuming task')
            attempt -= 1
            continue
          }
          settleStage(
            emitStage('error_recovery', 'rate limit retries exhausted'),
            'failed'
          )
        }
        if (
          engineSettings.networkAutoRetry &&
          engineSettings.networkMaxRetries > 0 &&
          !receivedContent &&
          !controller.signal.aborted &&
          isRecoverableNetworkError(error)
        ) {
          if (networkRetries < engineSettings.networkMaxRetries) {
            networkRetries += 1
            const offline = typeof navigator !== 'undefined' && !navigator.onLine
            const delay = computeBackoff(networkRetries)
            const waitSeconds = Math.max(1, Math.round(delay / 1000))
            const recoveryId = emitStage(
              'error_recovery',
              `connection lost${offline ? ' (offline)' : ''} → reconnecting, retry ${networkRetries}/${engineSettings.networkMaxRetries} in ${waitSeconds}s`
            )
            setAgentPhase(sessionId, 'waiting')
            const backOnline = await waitForOnline(controller.signal, 15_000)
            if (!backOnline) {
              settleStage(recoveryId, 'failed', 'cancelled while waiting to reconnect')
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            const survived = await waitWithAbort(delay, controller.signal)
            if (!survived) {
              settleStage(recoveryId, 'failed', 'cancelled while waiting')
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            settleStage(recoveryId, 'done', 'connection restored — resending')
            setAgentPhase(sessionId, 'working')
            attempt -= 1
            continue
          }
          settleStage(
            emitStage('error_recovery', `reconnect retries exhausted (${engineSettings.networkMaxRetries})`),
            'failed'
          )
        }
        if (!receivedContent && reuploadInvalidatedFiles(sessionId, request, error)) {
          fileRetryStartedAt ??= Date.now()
          if (Date.now() - fileRetryStartedAt <= FILE_RETRY_WINDOW_MS) {
            settleStage(emitStage('error_recovery', 'attachment invalidated → re-uploading and resending'), 'done')
            await waitForRetry(attempt, controller.signal)
            if (controller.signal.aborted) {
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            continue
          }
          settleStage(emitStage('error_recovery', 'attachment re-upload window exhausted'), 'failed')
        }
        if (
          !roundHadContent &&
          overflowShrinks < 2 &&
          error instanceof ApiError &&
          error.status === 400 &&
          isContextOverflowError(error)
        ) {
          overflowShrinks += 1
          contextWindowScale = Math.max(0.25, contextWindowScale / 2)
          settleStage(
            emitStage(
              'error_recovery',
              `context window overflow → shrinking window assumption to ${Math.round(contextWindowScale * 100)}% and resending`
            ),
            'done'
          )
          attempt -= 1
          continue
        }
        if (
          !receivedContent &&
          agentToolsOffered &&
          error instanceof ApiError &&
          error.status === 400 &&
          /tool|function/i.test(error.message) &&
          !/duplicate/i.test(error.message)
        ) {
          agentToolsOffered = false
          const toollessDigest = summarizeTrailForToollessFallback(agentTrail)
          resetTrail([])
          if (toollessDigest) {
            pushTrail({
              role: 'user',
              content: [
                'TOOLS BECAME UNAVAILABLE: the provider rejected tool declarations, so this run continues without tools.',
                'Your previously completed tool work for this task (digest, newest last):',
                toollessDigest,
                'Treat these operations as already done — do NOT redo them. Deliver the best final result possible with what was already collected.',
              ].join('\n'),
            })
          }
          settleStage(emitStage('error_recovery', 'tools not supported → resending without tool declarations (work digest preserved)'), 'done')
          continue
        }
        if (!receivedContent && !effortRetried && (agentEffort !== undefined || sendReasoningOff) && isEffortRejected(error)) {
          effortRetried = true
          agentEffort = undefined
          sendReasoningOff = false
          markEffortUnsupported(requestContext.id, requestModel)
          notifySystem({ key: 'notificationEffortDisabled' }, null)
          settleStage(emitStage('error_recovery', 'reasoning_effort rejected → resending without it'), 'done')
          continue
        }
        if (!receivedContent && !maxTokensRetried && isMaxTokensRejected(error)) {
          maxTokensRetried = true
          maxTokensStripped = true
          settleStage(emitStage('error_recovery', 'max_tokens rejected → resending without it'), 'done')
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          const quotaExceeded = /quota[_ ]?exceeded/i.test(error.message ?? '')
          try {
            const { recordChatCompletionOutcome } = await import('../../providers/operationRegistry.js')
            recordChatCompletionOutcome(attemptedContext.id, attemptedModel, {
              ok: false,
              status: error.status,
              message: error.message ?? null,
            })
          } catch {
            /* 回执通道故障不影响错误呈现 */
          }
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            serverType: error.serverType,
            localMessage:
              error.localMessage ??
              (quotaExceeded
                ? { key: 'errorQuotaExceeded' }
                : error.serverType === 'auth_session'
                  ? { key: 'replySessionExpired' }
                  : undefined),
            retryable: quotaExceeded ? false : isRetryableApiError(error),
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    globalThis.clearInterval(turnWatchdog)
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    finishLiveProjectBuild(sessionId)
    recordStreamMetrics(
      streamTracker.finish(
        controller.signal.aborted ? 'cancelled' : reply.status === 'error' ? 'error' : 'done',
        {
          finalUsage:
            reply.usage && reply.usage.input_tokens !== undefined
              ? { inputTokens: reply.usage.input_tokens, outputTokens: reply.usage.output_tokens ?? 0 }
              : undefined,
          errorKind: reply.error?.kind,
        }
      )
    )
    reply = {
      ...reply,
      blocks: reply.blocks.map((block) => {
        if (block.type !== 'agent_stage' || block.status !== 'active') {
          return block
        }
        return {
          ...block,
          status: 'failed' as const,
          ...(block.detail ? {} : { detail: reply.status === 'stopped' ? 'cancelled by user' : 'interrupted' }),
          endedAt: Date.now(),
        }
      }),
    }
    const finalReason: AgentReason =
      reply.status === 'done'
        ? 'completed'
        : reply.status === 'stopped'
          ? 'user_cancelled'
          : reply.error
            ? mapErrorToReason(reply.error)
            : 'interrupted'
    reply = {
      ...reply,
      blocks: reply.blocks.map((block) => {
        if (block.type !== 'research_step' || block.phase === 'done' || block.phase === 'failed') {
          return block
        }
        if (reply.status === 'done') {
          return { ...block, phase: 'done' as const, endedAt: Date.now() }
        }
        if (reply.status === 'stopped') {
          return { ...block, phase: 'failed' as const, endedAt: Date.now(), reason: 'user_cancelled' }
        }
        return { ...block, phase: 'failed' as const, endedAt: Date.now(), reason: finalReason }
      }),
    }
    settleAgentPhase(
      sessionId,
      reply.status === 'done' ? 'done' : reply.status === 'stopped' ? 'idle' : 'blocked',
      finalReason
    )
    const hadAgentWork = reply.blocks.some(
      (block) => block.type === 'agent_step' || block.type === 'agent_stage'
    )

    if (hadAgentWork) {
      if (reply.status === 'stopped' && agentSteps > 0 && !request.resume) {
        saveLoopCheckpoint('resumable', { reason: 'user_cancelled', message: 'stopped by user' }, agentTrail)
      } else if (reply.status === 'error' && agentSteps > 0 && !request.resume) {
        saveLoopCheckpoint(
          'resumable',
          { reason: finalReason, message: reply.error?.message ?? '' },
          agentTrail
        )
      } else if (reply.status === 'done') {
        clearCheckpoint(sessionId)
      }
    }
    if (engineSettings.memoryEnabled && reply.status === 'done' && !request.prefix) {
      const userText = request.question.content
      const assistantText = reply.blocks
        .filter((block) => block.type === 'text' && !block.isTemplate && !block.isDelivery)
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n')
      for (const candidate of extractFromUserMessage(userText)) {
        rememberTraced(candidate.content, candidate.category, { source: 'auto', baseScore: 0.6 })
      }
      for (const candidate of extractFromAssistantReply(assistantText)) {
        rememberTraced(candidate.content, candidate.category, { source: 'auto', baseScore: 0.5 })
      }
      const extractionContext = getProviderContext()
      const extractionModel = requestModel
      extractionTurnCounter += 1
      const extractionDue =
        extractionTurnCounter % 2 === 0 || userText.trim().length >= 240
      if (extractionDue && userText.trim().length >= 12) {
        void extractAndStoreMemories(extractionContext, extractionModel, userText, assistantText)
      }
    }
    if (reply.status === 'done' && isAgentSession && toolsEnabled && agentSteps > 0 && !controller.signal.aborted) {
      const taskSummary = request.question.content
      if (pathVerificationTriggered) {
        recordImprovementObservation('path-verification', sessionId, taskSummary, 'Path verification blocked a final answer: it referenced workspace path(s) that do not exist.')
      }
      if (qualityFixRounds > 0) {
        const issues = lastSelfCheck
          ? lastSelfCheck.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.note ?? 'failed'}`).join('; ')
          : ''
        recordImprovementObservation('quality-fix', sessionId, taskSummary, `Judge auto-fix rounds: ${qualityFixRounds}.${issues ? ` Self-check issues: ${issues.slice(0, 300)}` : ''}`)
      }
      if (loopGuardTool && loopGuardRepeats >= 3) {
        recordImprovementObservation('loop-guard', sessionId, taskSummary, `Tool call "${loopGuardTool}" repeated ${loopGuardRepeats} times with identical arguments (loop guard triggered).`)
      }
    }
    const waiter = replyWaiters.get(reply.id)
    if (waiter) {
      replyWaiters.delete(reply.id)
      waiter(reply.status)
    }
    updateReply(sessionId, reply)
    if (reply.status === 'done' || reply.status === 'stopped') {
      playSound('reply')
    } else if (reply.status === 'error') {
      playSound('error')
    }
    if (reply.status === 'done') {
      const text = reply.blocks
        .filter((block) => block.type === 'text' && !block.isTemplate)
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n\n')
        .trim()
      if (text) {
        maybeAutoReadAloud(reply.id, text)
      }
    }
    if (reply.usage && (reply.status === 'done' || reply.status === 'stopped')) {
      recordUsage(
        requestContext,
        requestModel,
        getModelInfoIn(snapshotProviderRecord, requestModel),
        reply.usage,
        sessionId
      )
    }
    notifyReplySettled(sessionId, reply)
    notifyReplyError(reply)
    set((state) => {
      if (state.streaming[sessionId] !== controller) {
        return state
      }
      return {
        streaming: Object.fromEntries(
          Object.entries(state.streaming).filter(([id]) => id !== sessionId)
        ),
      }
    })
    if (get().streaming[sessionId] === undefined) {
      clearStreamPulse(sessionId)
    }
    if (get().streaming[sessionId] === undefined) {
      dequeueQueuedSend(sessionId)
    }
    persist(sessionId)
    if (reply.status === 'done' || reply.status === 'stopped' || reply.status === 'error') {
      cognitiveBus.publish(taskSettleEvent(sessionId, reply.status))
      void runtimeHooks.emitHook('onSessionEnd', {
        sessionId,
        mode: isAgentSession ? 'agent' : 'chat',
        status: reply.status === 'done' || reply.status === 'stopped' ? reply.status : 'error',
      })
    }
    const settledSession = getSession(sessionId)
    if (
      settledSession &&
      isAgentSession &&
      (reply.status === 'done' || reply.status === 'stopped')
    ) {
      updateProjectContext(sessionId, settledSession)
    }
    if (
      reply.status === 'done' &&
      reply.stopReason === 'max_tokens' &&
      reply.prefix === true &&
      !controller.signal.aborted &&
      hasRenderableContent(reply) &&
      !request.resume &&
      request.plan !== true &&
      request.image !== true &&
      request.gif !== true &&
      request.threeD !== true &&
      (request.autoContinueDepth ?? 0) < MAX_AUTO_CONTINUE_ROUNDS &&
      canContinueReply({ ...reply, status: 'done' })
    ) {
      const depth = (request.autoContinueDepth ?? 0) + 1
      window.setTimeout(() => {
        if (
          deletingSessions.has(sessionId) ||
          get().streaming[sessionId] !== undefined ||
          !getSession(sessionId)
        ) {
          return
        }
        void streamReply(
          sessionId,
          {
            ...reply,
            status: 'pending',
            stopReason: undefined,
            stopDetails: undefined,
            error: undefined,
          },
          {
            history: request.history,
            question: request.question,
            prefix: reply,
            ...(request.tools === true ? { tools: true } : {}),
            autoContinueDepth: depth,
          }
        )
      }, AUTO_CONTINUE_DELAY_MS)
    }
  }
}
