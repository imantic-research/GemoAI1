import { createId } from '../../../utils/id.js'
import { ApiError } from '../../api/client.js'
import type { AgentToolCall } from '../../api/types.js'
import { completeText, streamOpenAIMessage, type OpenAIChatMessage } from '../../api/openai.js'
import { generateImage, classifyImageError } from '../../api/imageGen.js'
// v1.49.0 Image Prompt Studio：生图前的意图重写层（ChatGPT Images 同款）
import { enhanceImagePrompt } from '../../agent/imagePrompt.js'
import { isContextOverflowError, isRetryableApiError } from '../../api/errors.js'
// v1.22.1：服务商内容风控拒绝（「高风险被拒」）的识别 + 诚实阶段行
import { isProviderRiskRejection, RISK_STAGE_NOTE } from '../../api/riskRejection.js'
import { buildSearchContext, extractSearchQuery, hasImageIntent, searchWeb } from '../../search/webSearch.js'
// v1.46.0（用户命令 «من الجذور»）：图像 prompt 三段式管线（清洗/参考图/LLM 精炼）
import { prepareImagePrompt } from '../imagePrompt.js'
// v1.47.0：每日图像配额（5 张/天）—— 管线入口守卫 + 真实成功计数
import { canGenerateImage, recordImageGenerated } from '../imageQuota.js'
// v1.46.0：回合结束 → 结束 Live Project 构建态（面板骨架 → 揭幕）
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
// v1.48.4（401 根修）：会话 token 主动保鲜 + 401 透明重试 —— 消灭「API Key 无效」误报
import { ensureFreshToken, refreshToken } from '../../auth/store.js'
// v1.19.0.1 Capability Intelligence：真实生成结果写回操作能力注册表（正面/负面回执）
import { recordImageGenerationOutcome } from '../../providers/operationRegistry.js'
// v1.20.1（用户规格 6）：操作预检 —— 发请求前校验 模型×操作×端点 兼容性（零网络请求拦截）
import { isChatCapableModel, validateOperation } from '../../providers/modelModality.js'
import { getModelCapabilities } from '../../providers/capabilityRegistry.js'
import type { Provider as ProviderRecord } from '../../providers/types.js'
import { markEffortUnsupported, getSupportedEfforts, type EffortLevel } from '../../providers/capabilities.js'
import { getToolPolicy } from '../../integrations/store.js'
// v1.18.4 (PHASE A): Request Snapshot — مصدر الحقيقة الوحيد لمزوّد/موديل/جهد الطلب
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
// v1.25.0 (واقعية الإعلان): مصدر الحقيقة لتوفر الصندوق البعيد — نفسه الذي يقرؤه التنفيذ
import { isRemoteSandboxConfigured } from '../../agent/toolExecutors.js'
import { resolvePermission } from '../../agent/permissions.js'
// v1.18.4.1 (تكامل حقيقي — كان StreamingTracker بلا مستهلك إنتاجي واحد): قياسات
// دورة البث الفعلية (TTFB/TTFT/فجوات/إلغاء) تُسجل من محرك البث نفسه وتقرأها التشخيص.
import { StreamingTracker, recordStreamMetrics } from '../../agent/streamingMetrics.js'
import { runDeepResearch } from '../../agent/research.js'
// v1.48.7（用户命令 «تبع search results ليش في زوز صلح خلي فقط تبع اللي نفس تصميم
// Qwen ai search ui»）：Deep Research 的来源直播改走唯一的 Qwen 风格搜索结果
// 面板（SearchPanel 滑轨 + 来源卡）—— 旧的双面板（ResearchPanel）整体退役。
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
// v1.57.0（مرحلة أولى من تفكيك stream.ts · بلا تغيير سلوك）：الطبقات الخالصة
// للمراحل الخمس (تجميع الطلب / تحليل البثّ / حلقة الأدوات / ما بعد المعالجة / الحفظ) —
// قرارات قابلة للاختبار في Node، والتنفيذ ذو الأثر الجانبي يبقى طبقة رقيقة هنا.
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
// v1.25.0 محرك الميزانية الديناميكية: عصور امتداد عند التقدم الحقيقي — لا توقف بسقف خطوات ثابت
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
// v1.24.1：未编目模型的窗口回落真源（不再各处散落 32K/32768 硬码）
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../openaiRequest.js'
import { runSelfCheck, deepCheckTs, type SelfCheckResult } from '../../agent/selfCheck.js'
// v1.17.0 Anti-Hallucination：声称路径核查 + 工作区真实清单（核查数据源）
import { verifyClaimedPaths } from '../../agent/pathVerify.js'
import { listWorkspaceTree } from '../../agent/workspaceFsTools.js'
// v1.17.0 Bounded Autonomy：任务后复盘候选规则（只进 Memory Studio，绝不进对话）
import { recordImprovementObservation } from '../../agent/improvements.js'
import { getPersona } from '../../agent/personas.js'
import { resolveEngineForTurn } from '../engineRouting.js'
// v1.18.0 التوصيل الحي: النقاط الخمس تنشر على ناقل الإدراك عبر بناة آثار نقية واحدة —
// نفس البناة التي طابقتها الاختبارات الذهبية على آثار المحادثات (test-golden-traces 22/22).
import { cognitiveBus } from '../../core/cognitiveBus.js'
// v1.24.0 (PHASE 5)：生命周期钩子层 —— 与只读总线互补的真实拦截点（唯一生产注册面）
import { runtimeHooks } from '../../core/lifecycleHooks.js'
import { judgeVerdictEvent, memoryWriteEvent, routeEvent, taskSettleEvent, toolDoneEvent } from '../../core/busEvents.js'
// v1.19.0 (توصيل نواة الذكاء الموحدة): المنسّق قرار toolsEnabled، والتشخيص نافذة
import { classifyMode } from '../../core/orchestrator.js'
// v1.24.0 (P1 adaptive routing)：确定性预检意图信号 —— 补上 classifyMode 的
// intent 形参从「永远 null」到真实数据的最后一环（该分类器已存在且被金标集测试，
// 但此前未接入生产流；设置文案承诺的「confidence-based activation」由此变为真实行为）。
import { classifyChatIntent } from '../intentClassifier.js'
import { recordDiagnosticEvent } from '../../core/diagnostics.js'
import { getPluginToolPolicy, getPluginToolSpecs, isPluginToolName } from '../../agent/pluginTools.js'
// v1.18.2（Phase 3/4）：MCP 动态工具 —— 注册、声明提供者与真实执行入口（真实连接生命周期）
import { getDynamicToolPolicy, isDynamicToolName, executeDynamicToolHardened, syncMcpServers } from '../../agent/mcpManager.js'
// v1.18.2（Phase 13）：工具引擎真实观测指标（此前 toolMetrics 零消费方 —— 模块存在但从未喂数）
import { toolMetrics } from '../../agent/toolMetrics.js'
// v1.18.2（Phase 13）：引擎层拒绝计数（schema/权限/未知工具 —— 真实事件的观测层）
import { bumpEngineCounter } from '../../agent/toolDiagnostics.js'
import { extractDeliveryFiles } from '../fileDelivery.js'
// v1.19.0.1：Chat/Agent 活动呈现分离闸门（审计第 8 条 —— 普通聊天不再落智能体管线阶段）
import { shouldEmitAgentStage } from '../stageGate.js'
// v1.20.0 Agent Execution Integrity（用户规格 Phase 1/3/4/5/8/9 的纯函数层）：
// 中心化工具去重（provider 400 "duplicate names" 根防线）+ 发现/执行分离 +
// 证据化完成判定 + 工件纠偏指令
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
// v1.20.1（用户规格 3/4）：独立验证层 —— 与模型/Judge 无关的确定性交付验证
import { verifyArtifactDeliveries } from '../../agent/verificationLayer.js'
import { recordFileWrite } from '../../agent/fileTracker.js'
import { notifySystem, requestToolApproval } from '../../notifications/store.js'
// v1.22.0：审批通知的人类可读动作标签（时间线同源映射，杜绝裸工具名）
import { toolActivity } from '../activity.js'
import { translate } from '../../../i18n/index.js'
import { recordUsage } from '../../usage/store.js'
import { applyEvent, canContinueReply, getReplyText, hasRenderableContent, settleReply } from '../reply.js'
// v1.22.0 Queued Sends：回合并入时 flush 排队发送（flush 实现在 send.ts 注入）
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
// ---------- v1.0.9 性能层模块态 ----------
/** 记忆提取节奏计数器（每 2 轮一次 / 长消息立即；见 settleReply 尾部） */
let extractionTurnCounter = 0

// ---------- v1.48.1 Auto-Continue（输出触顶自动续写） ----------
// v1.57.0：常量提升到 streamPhases.ts（مرحلة أولى من التفكيك — مصدر واحد لكل ثوابت
// المراحل）。MAX_AUTO_CONTINUE_ROUNDS = 5 与 AUTO_CONTINUE_DELAY_MS = 350 语义不变，
// 由文件顶部 import 提供（续写链深度上限 / 触顶后缓冲）。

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
  // v1.20.0 执行完整性（用户规格 Phase 6 · session isolation）：同一会话同一时刻
  // 恰好一个权威执行。旧实现直接覆盖 streaming 表项 —— 两次并行的 streamReply
  // 会互相覆盖控制器：先结束的一方在 finally 里把后跑一方的 Stop 按钮一起摘掉
  // （Stop 与真实运行脱钩），且两个循环交叉写同一回复。现在：入口处显式接管 ——
  // 旧控制器被中止（其 finally 正常收尾），本控制器成为唯一权威。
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
  // v1.57.0（تعليق الجذور · Root hang fix）：lastFlushAt 是「最后一笔真实落盘」的
  // 真源 —— 每一次 flush（字节落盘 / 心跳 / 阶段行）都会推进它。Turn Watchdog
  // 用它区分「引擎在工作但界面没画出来」（rAF 饿死 → 立即代刷）与「引擎真静默」
  // （长时间无任何事件 → 如实标注 + 最后防线中止）。
  let lastFlushAt = Date.now()
  /** v1.57.0：上一次「静默标注」时间 —— 标注节流（10s 一次），让等待计数诚实增长。 */
  let lastAnnotateAt = 0
  /** v1.57.0：看门狗中止旗标 —— 与「用户主动停止」严格区分：用户停止 → stopped；
   *  看门狗判定真僵死 → 可重试的 timeout 错误（诚实呈现 + 一键重试入口）。 */
  let watchdogFired = false
  // reasoning_effort 被拒后的自动降级只执行一次，避免其他 400 报错造成循环
  let effortRetried = false
  // v1.42.0：max_tokens 被严格服务商拒绝时剥离重发一次（主请求现在携带 8192）
  let maxTokensRetried = false
  let maxTokensStripped = false
  // 工作区分流（v1.0.2 按钮锁定）：会话 mode 由 Agent 按钮唯一决定 ——
  // 'agent' = 完整智能体管线，'chat'（含旧 'auto' 数据）= 干净单轮聊天。
  // v1.0.3：唯一例外是本条消息的显式强制（手打 @agent / 入口 engine 参数）——
  // 随请求传递、只对本条生效；绝不回写会话 mode，绝不跨消息残留。
  const sessionRecord = getSession(sessionId)
  const engineDecision = resolveEngineForTurn(
    sessionRecord?.mode,
    request.forceAgent === true ? 'agent' : 'auto',
    request.question.content
  )
  const isAgentSession = engineDecision === 'agent'
  // v1.18.0 التوصيل الحي (1/5 · route): قرار التوجيه الحقيقي للجولة يُبث لحظة اتخاذه
  cognitiveBus.publish(routeEvent({ mode: engineDecision, forceAgent: request.forceAgent === true }))
  // v1.24.0 (PHASE 5)：会话轮开始钩子（观测性 —— 不等待、不阻塞、异常被注册表隔离）
  void runtimeHooks.emitHook('onSessionStart', {
    sessionId,
    mode: isAgentSession ? 'agent' : 'chat',
  })
  // v1.0.7：Agent 会话的人设真源 = 会话自身 agentId，缺省回到队长 gemo ——
  // 不再回退工作区专家（localStorage 残留会永久劫持所有 Agent 会话；专家只能
  // 通过专家机组的显式启动进入会话）。
  const persona = isAgentSession ? getPersona(sessionRecord?.agentId ?? 'gemo') : undefined
  // v1.0.5 Effort 单一真源 + v1.18.0 توحيد التفكير (المفتاح الواحد لكل النماذج):
  // settings.thinking هو المفتاح الوحيد — ON → القوة المختارة تُرسل فعليًا (للشات
  // والوكيل معًا بعد قصّها على ما يدعمه النموذج حرفيًا)؛ OFF → لا reasoning_effort
  // يُطلب إطلاقًا. لا نظاما تحكم: DeepSeek (thinking param) ونماذج التوافق
  // (reasoning_effort) كلاهما يتبع نفس المفتاح من هنا.
  // v1.18.3 عقد الطلب الموحّد: مصدر الحقيقة الوحيد لدفعة الطلب هو حالة الرسالة
  // نفسها (initial.thinking — التُقطت في createReply/continueReply لحظة الإرسال)،
  // لا قراءة حيّة للإعداد أثناء التنفيذ. المستخدم قد يقلب المفتاح بين الإنشاء
  // والبثّ، أو يعيد محاولة رسالة قديمة — الطلب بأكمله يلتزم حالة الرسالة:
  // Retry/Continue/Resume يرثون حالة طلبهم الأصلي، والرسائل القديمة لا تتأثر
  // بتغيير إعداد الرسائل الجديدة.
  // v1.18.4 (PHASE A · Unified Request Snapshot): العقد كامل الآن — المزوّد
  // والموديل والجهد أيضًا يُلتقطون مع الرسالة (requestSnapshot) ويُشتقون مرة
  // واحدة هنا، ثم يظل الطلب بأكمله يلتزمهم مهما بدّل المستخدم المزوّد/الموديل/
  // المفتاح أثناء البث أو في جلسة أخرى. الرسائل القديمة بلا snapshot تُشتق
  // لها لقطة توابق صريحة (deriveSnapshotFromMessage) — لا تخمين.
  const requestThinking = initial.thinking === true
  // لقطة الطلب الموحّدة (المزوّد/الموديل/الجهد الحقيقيون لهذه الرسالة تحديدًا):
  // - رسالة v1.18.4+: snapshot الرسالة نفسها هي الحقيقة.
  // - رسالة قديمة: مشتقة (الموديل من الرسالة، المزوّد مَن يملكه من السجل، وإلا
  //   المزوّد النشط كما كان سلوك 1.18.3 — legacy:true للتشخيص).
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
  // v1.48.4（401 根修 · 前置防线）：Gemo Cloud 请求出发前保证 Firebase ID token
  // 新鲜（空 / 年逾 50min 就先换新）。标签页后台挂了几小时后的第一条消息不再
  // 带着过期 token 出门被 Worker 拒成 401。
  if (snapshotProviderRecord.id === GEMO_CLOUD_PROVIDER_ID) {
    await ensureFreshToken()
  }
  const requestContext = getProviderContext(snapshotProviderRecord)
  const clampEffortToModel = (effort: EffortLevel | undefined): EffortLevel | undefined => {
    if (effort === undefined) {
      return undefined
    }
    // v1.18.4: القصّ على موديل اللقطة (لا الموديل النشط الحي) — جهد الرسالة
    // يُرسل فقط إذا كان موديل الرسالة نفسه يدعمه.
    const modelInfo = getModelInfoIn(snapshotProviderRecord, requestModel)
    const supported = getSupportedEfforts(snapshotProviderRecord.id, modelInfo ?? { id: requestModel })
    return supported.includes(effort) ? effort : undefined
  }
  // الجهد من اللقطة عبر قرار صرف واحد قابل للاختبار (resolveRequestEffort في
  // requestSnapshot.ts): الرسائل الحاملة للقطة تلتزم جهد لقطتها حرفيًا، والرسائل
  // القديمة المشتقة وحدها تسقط للجهد الحي مرة واحدة (توافق 1.18.3). القصّ النهائي
  // على موديل اللقطة يبقى هنا (ردّ الخادم قد يثبت الرفض بين الإنشاء والإرسال).
  let agentEffort: EffortLevel | undefined = requestThinking
    ? clampEffortToModel(resolveRequestEffort(initial, requestSnapshot, getActiveModelEffort()))
    : undefined
  // v1.22.0：Thinking OFF → 显式 reasoning_effort:'none'（服务端真关推理）。
  // 严格服务商拒绝该值时与力度档同一条重发路径剥离（sendReasoningOff 翻回 false）。
  let sendReasoningOff = !requestThinking
  // v1.18.4.1 (إصلاح جهد الاستئناف): الجهد المُرسل فعليًا لهذا الطلب — يُحفظ في
  // Checkpoint لحظة كتابته (لكل حالة running/النهايات) فيصل إلى snapshotFromCheckpoint
  // عند الاستئناف بدل أن يقرأ الأخير جهدًا حيًا (كان جذر drift الاستئناف).
  const requestEffort = agentEffort
  // v1.18.4.1 (PHASE C تكامل): مُقيّس البث الفعلي لهذه الرسالة — يبدأ مع أول محاولة،
  // يُغذّى من أحداث البث الحقيقية، ويُسجل في نافذة الصحة عند انتهاء الدورة.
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
    // v1.20.1（用户规格 6 · Cross-Execution Event Integrity）：被接管的运行停止写入。
    // 新运行在入口 abort 旧控制器并接管 streaming 表项 —— 旧运行此刻已无写入权：
    // 它自己的 finally 会把它的回复按 stopped 落定一次，此后任何残留的 rAF flush
    // 都不再触碰会话状态（防止迟到的旧帧覆写接管方或终态回复）。
    if (controller.signal.aborted && get().streaming[sessionId] !== controller) {
      return
    }
    // v1.57.0：真实落盘时间戳 —— Turn Watchdog 的「引擎活着」证据。
    lastFlushAt = Date.now()
    // v1.56.0：每次真实落盘 = 一次真实脉搏 —— 界面据此显示「最后输出距今 Ns」。
    noteStreamPulse(sessionId)
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  // ---------- v1.57.0（تعليق الجذور · Root hang fix）：Turn Watchdog ----------
  // 用户投诉（«لما يعمل شي يعلق او يتوقف، ما يظهر أنه يشتغل، وبعد التعليق يوريك أنه
  // كمل»）的三条根因，一次性根治：
  //
  // ① rAF 饿死（主犯）：旧实现在流式增量时只走 `frame ||= requestAnimationFrame(flush)`
  //    —— 分屏模式（用户平板实拍即分屏）、后台标签页、部分安卓 WebView 里 rAF 被
  //    暂停/降到 0-1fps，而 document.visibilityState 仍是 'visible'（旧代码只处理了
  //    'hidden' 分支）→ 流式期间界面完全冻结，回合结束后一次性画出全部内容 ——
  //    正是「先挂住、然后突然显示已完成」。根修：scheduleFlush() 时间兜底 —— rAF
  //    派出后 200ms 内没画出来（被饿死），setTimeout 直接落盘。任何场景下 UI 都能
  //    每秒推进，绝不依赖 rAF 是否幸存。
  //
  // ② 静默不可见：模型长思考 / 工具长执行 / 退避重试期间，若某条路径没有自己的
  //    心跳，时间线一行都不动 → 用户以为挂死。Watchdog 每秒检查：静默超过 12s 且
  //    有活动阶段行时，只把真实等待秒数写进该行 detail（«name · 27s»）—— 不伪造
  //    步骤、不假进度，只是把「引擎还在等」如实画出来。
  //
  // ③ 最后防线：所有已知等待点都有界（工具围栏、审批 60s、SSE 空闲 45s、退避封顶）
  //    但历史证明总有第三方组合拳能绕过。若 90s 内连一笔落盘都没有（心跳与字节
  //    全灭），判定真实僵死 —— 用 timeout 语义中止本轮，让 recovery 的自动重试
  //    接管（网络/超时类错误本就可恢复），而不是永远挂着。
  // v1.57.0：决策逻辑提升到 streamPhases.ts（evaluateWatchdogTick — 纯函数、Node 可测），
  // 这里只保留副作用薄层：读当前状态 → 取决策 → 执行（flush / 标注 / 中止）。
  const turnWatchdog = globalThis.setInterval(() => {
    // 活动阶段行的轻量快照（决策层只需要 id/stage/status/detail）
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
      // ① 待画帧 + rAF 饿死 → 立即代刷（flush 自身幂等：清帧、清零、落盘）
      flush()
      return
    }
    if (decision.action === 'annotate') {
      // ② 如实的静默标注：只把真实等待秒数写进仍 active 的阶段行（不伪造步骤）。
      // lastFlushAt 不推进（它是「真实进展」的真源，标注不是进展）；节流 10s 一次，
      // 让可见计数器诚实增长：waiting 12s → 22s → 32s…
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
      // ③ 完全静默 + 没有任何活动阶段可标注 = 真僵死（心跳/字节/围栏全灭）
      watchdogFired = true
      controller.abort(
        new ApiError(
          'timeout',
          `Turn watchdog: no engine output for ${decision.seconds}s (no stream bytes, no tool progress, no heartbeat). Aborting so auto-retry can take over instead of hanging forever.`
        )
      )
    }
  }, WATCHDOG_TICK_MS)

  // ---------- v9.5.1 Agent Execution Intelligence：阶段事件 / 动态预算 / 记忆 / 恢复 ----------
  // v1.19.0.1（审计第 8 条「Do not use Agent execution stages as ordinary Chat
  // activity」）：普通聊天的静默工具循环（adaptiveChatTools）绝不再落智能体管线
  // 阶段块 —— 旧实现无差别 emitStage，普通聊天里出现「Final answer · 1s」「Done」
  // 等机制行（用户实测截图的重复标签）。闸门是纯函数 stageGate.ts（可测）：
  // Agent 会话 / 显式 @tools / 显式 Plan = 完整管线；普通聊天只保留真实的工具行
  // 与两个解释真实引擎事件的阶段（error_recovery / permission_check）。
  const agentPipeline = isAgentSession || request.tools === true || request.plan === true
  /** Execution Stages（06–13）：由真实引擎事件写入回复 blocks —— 绝不用计时器模拟进度。
 *  阶段块 id 全局唯一；落定（settleStage）按 id 原位更新，绝无重复行。 */
  const emitStage = (stage: AgentStageId, detail?: string): string => {
    // v1.19.0.1 Stage Gate：普通聊天不落智能体管线阶段（返回空 id，settleStage 幂等忽略）
    if (!shouldEmitAgentStage(stage, { agentPipeline })) {
      return ''
    }
    const id = `stage_${stage}_${createId()}`
    reply = {
      ...reply,
      blocks: [
        ...reply.blocks,
        // v1.0.7 Rounds：阶段块带上引擎轮号（Round 的唯一真源）—— 时间线 UI 不再靠
        // 顺序猜测分组；循环开始前的规划阶段（engineRound=0）归入第 1 轮。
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
    // v1.19.0.1 Stage Gate：被闸门抑制的阶段返回空 id —— 落定调用幂等无害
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

  // ---------- v9.5.1：循环状态提升到 try 外（finally 里的检查点保存需要访问） ----------
  let agentSteps = 0
  let filesDelivered = 0
  // v1.20.0 执行完整性（证据化完成 / Phase 5）：
  // - executedTools：本轮真实执行过的工具名序列（发现 vs 执行分析的单一真源；
  //   被拒 / 未执行的调用绝不计入 —— 与「可用 ≠ 成功」同一诚实口径）；
  // - fileWriteAttempts：文件写入尝试次数（含失败 —— 零尝试 = 从未动手）；
  // - v1.20.1 Adaptive Recovery（用户规格 1）：固定「每类一次」升级为有界、证据
  //   驱动的纠偏预算（MAX_CORRECTIVE_ROUNDS 轮共享；后续轮需真实进展 —— 新执行
  //   或新交付，零进展即停，防烧钱防循环）。
  const executedTools: string[] = []
  let fileWriteAttempts = 0
  let correctiveRoundsUsed = 0
  /** 上一轮纠偏时的进度快照（进展门：新真实执行 / 新交付才允许下一轮） */
  let lastRoundRealCalls = 0
  let lastRoundFilesDelivered = 0
  /** 拒绝诊断每类至多注入一次（bounded —— 不与纠偏预算混用） */
  let capabilityRefusalFixUsed = false
  let permissionRefusalFixUsed = false
  // v1.22.0：假完成防线（unexecuted claim）每运行至多注入一次 —— 命中后由
  // 纠偏预算 + 进展门接手（与 classifyArtifactIntent 联合判定，见完成闸门处）
  let claimFixUsed = false
  let deliveryClaimed = false
  // v1.0.7 Image Router：本轮真实生成的图片数（Judge 图像诚实性证据）与
  // 「无图像模型」诚实告知指令（有画图意图但未配置时注入本轮 system 消息）
  let imagesGenerated = 0
  let imageHonestyNotice: string | undefined
  // v1.45.0（用户实测 «Creat photo cat 🐈 → I'm a text-only AI»）：能力声明 ——
  // 工作区已配置可用图像模型、但本轮没走生图管线时，给模型一句能力告知：
  // 绝不自称 text-only / 绝不用 SVG 冒充照片（诚实且可行动，~35 tokens）。
  let imageCapabilityNotice: string | undefined
  // v1.12.0 Deep Research 诚实告知：显式 @deepresearch 被策略禁用 / 降级 /
  // 研究本身失败时，旧实现默默落到普通回答（用户：“开了完全没反应”）。
  // 现在注入 SYSTEM NOTICE —— 模型必须在回复里如实说明研究为什么没跑/降级，
  // 绝不假装研究过。与 imageHonestyNotice 同一注入通道（buildOpenAIRequest）。
  let searchNotice: string | undefined
  // v1.0.7 Rounds：引擎轮号 —— 每进入一次工具循环（while 迭代）+1，永不清零、无上限；
  // emitStage / 工具步骤用它落 round 字段，时间线按它分组（Round 1、Round 2…稳定递增）。
  let engineRound = 0
  // v9.7.3 Quality Gate：Judge 评审轮数 / 最近一次真实自检结果 / 本任务是否已自主学习
  let qualityFixRounds = 0
  let lastSelfCheck: SelfCheckResult | null = null
  let learnedThisTask = false
  // v1.20.1（用户规格 3/4）：独立验证层的未通过细节（跨作用域共享 —— finalize 分支
  // 的确定性验证与工具执行循环的 evaluationIssues 是两条通道，完成行都要如实呈现）
  let independentVerificationIssues: string[] = []
  // v1.17.0 Reflexion 信号（提升到 try 外 —— finally 的复盘记录需要读取）：
  // 循环卡死（同一工具同参 3 连发）与声称路径核查触发
  let loopGuardTool = ''
  let loopGuardRepeats = 0
  // v1.18.1：同工具连续失败护栏（任意参数）—— 旧护栏只抓「完全相同的调用 3 连发」，
  // 抓不住换着 URL 空转的幻觉循环（实测：read_link 连试 file:// → localhost → 127.0.0.1 → ftp://…）。
  // 现在同一工具连续失败 3 次（不管参数怎么换）就注入一次纠正指令并清零计数。
  let failStreakTool = ''
  let failStreakCount = 0
  let pathVerificationTriggered = false
  const agentTrail: OpenAIChatMessage[] = []
  // v1.1.0 增量 token 记账：旧实现每轮对整条 trail 全量重估 O(n)（长任务平方级
  // 卡顿）。pushTrail / resetTrail 维护运行总数，压缩时一次性重算 —— 检查 O(1)。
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
  // v1.0.3：本轮真实交付/修改的全部文件块（write_file / edit_file / apply_patch /
  // web_download / 子智能体）—— 验证阶段的自检数据源（不再依赖聊天里是否贴了代码）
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
  const chatIntent = !isAgentSession && engineSettings.adaptiveChatTools
    ? classifyChatIntent(request.question.content)
    : null
  const chatSilentTools =
    !isAgentSession &&
    engineSettings.adaptiveChatTools &&
    chatIntent !== null &&
    chatIntent.needTools &&
    chatIntent.confidence >= 0.6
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
  // v1.19.0 (توصيل ModelRouter — وضع المراقبة الصادق): قرار التوجيه المقترح
  // للجولة (quality/balanced/cheap حسب إعداد المستخدم) يُحسب من مرشحي المزوّد
  // الفعليين ويُسجّل في نافذة التشخيص — applied:false دائمًا (لا تبديل صامت
  // للمزوّد أبدًا؛ العقد الموثّق في modelRouter.ts نفسه).
  try {
    const { routeFor, createLatencyTable } = await import('../../core/modelRouter.js')
    routerLatencyTable ??= createLatencyTable()
    // تقدير تكلفة تحفّظي (دولار/1k توكن مختلط) — من فئة الموديل لا من أسعار حية
    // (لا ادّعاء تسعير دقيق؛ للترتيب النسبي في وضع المراقبة فقط)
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
      // v1.24.1：落盘前安全边界修剪 —— 硬 slice(-80) 可能切在 assistant(tool_calls)
      // 与它的 tool 结果之间，恢复清洗层随后丢掉孤儿结果 → 已完成步骤凭空消失。
      // trimTrailToSafeBoundary 保证起点不落在孤儿 tool 结果上，配对结构无损。
      agentTrail: sanitizeTrailForResume(trimTrailToSafeBoundary(agentTrail ?? [], 80)),
      filesDelivered,
      failure,
      providerId: requestContext.id,
      modelId: requestModel,
      // v1.18.4 (PHASE A · Resume Integrity): Checkpoint يحمل حالة Thinking الأصلية —
      // Resume يستعيدها منها بدل الإعداد الحي (بفضول checkpoint.thinking عند الحفظ).
      thinking: requestThinking,
      // v1.18.4.1 (إصلاح جهد الاستئناف): الجهد الفعلي للطلب يُحفظ هنا —
      // snapshotFromCheckpoint يقرؤه عند الاستئناف ولا يقرأ الجهد الحي.
      effort: requestEffort,
      status,
      savedAt: Date.now(),
    })
  }

  try {
    // 客户端联网（OpenAI 兼容服务商）：
    // v1.2.2（根因修复·用户拍板）：Deep Research 只随显式选择 —— @ 面板芯片
    // 或手打 @deepresearch / @research / @web。旧版「Agent 会话 + 命中搜索
    // 关键词 → 自动整场研究」已整体删除（用户没要求搜索也被跑）。普通聊天
    // 与 Agent 会话一律零自动研究；引擎轮需要联网由模型显式调 web_search 工具。
    let searchContext: string | undefined
    if (!request.prefix) {
      const researchOn = initial.search === true
      // 本轮会先出编号计划（计划优先，不预研究）
      // v9.7.2：显式 @deepresearch（researchOn）优先于计划 —— 用户要的是研究本身，
      // 不该先给一份计划再等批准（实测发现：计划步骤反而把研究拖进每一步重复触发）
      // v1.0.2：计划只由用户开关决定（同下方 planWanted）—— 显式 Plan 开启时本轮先出计划，
      // 研究由计划步骤内按需触发，不在计划前预研究。
      const planAhead = request.skipPlan !== true && !researchOn && request.plan === true
      // 唯一触发：显式 @ 指令（researchOn）。计划执行轮（skipPlan）同样只认
      // researchOn —— 步骤标题含搜索词也绝不点燃研究（引擎需要联网时显式调工具）。
      const wantSearch = !planAhead && researchOn
      const deepPolicy = getToolPolicy('deep_research')
      const webSearchEnabled = getToolPolicy('web_search').enabled
      // v1.12.0 诚实化：显式研究请求被逐工具策略拦下时不再无声无息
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
          // Deep Research 权限为 ask 时先经通知中心审批；
          // v1.1.0：web_search 的统一权限（ask_all 模式 / 逐工具 ask）同样生效 ——
          // 旧实现对深度研究完全不设防，用户设的审批等级被整场研究绕过。
          // v1.1.0 修复：审批门覆盖研究员实际会执行的全部工具（web_search 与
          // read_link）—— 旧条件只查 web_search，read_link 逐工具 ask 时研究照跑，
          // 研究员（自主子智能体，无审批面）照样执行，用户对该工具的审批要求被绕过。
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
          // v1.48.7：研究开始 —— 自动打开唯一的 Qwen 风格搜索结果面板；来源
          // 随每个 web_search 实时滑入（去重、编号）。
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
            // v1.48.7：同一批命中同时进唯一的搜索结果面板（Qwen 风格滑轨，去重编号）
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
            // v1.18.4 (PHASE A): البحث العميق يتبع لقطة الطلب (المزوّد/الموديل الأصليين)
            context: requestContext,
            model: requestModel,
            signal: controller.signal,
            onProgress: patchResearch,
            onSearchStep: pushSearchStep,
            // v9.7.2：并行研究员 / 交叉验证 / 来源地图直播进研究卡
            onResearchers: (researchers) => patchResearch({ researchers }),
            onVerification: (verification) => patchResearch({ verification }),
            onSourceMap: (sourceMap) => patchResearch({ sourceMap }),
          })
          // v9.7.2：标记本会话研究时间（意图限流用）
          // v1.0.1：限流已随「步骤指令不再触发意图研究」修复移除，此处不再记录
          if (controller.signal.aborted) {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: 'user_cancelled' })
          } else if (result.ok) {
            patchResearch({ phase: 'writing' })
            searchContext = result.context || undefined
          } else {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: result.reason })
            // v1.12.0 诚实化：研究本身失败（多引擎零命中 / 网络层全灭）时，
            // 旧实现不声不响落到普通回答 —— 用户只看到一条没头没尾的回答。
            // 现在如实告知失败并让模型明说，绝不伪造来源。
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
    // Agent 循环状态（跨重试保留：工具结果在补传 / 降级重发后仍然有效）
    // v9.5.1 Dynamic Step Budget：按任务复杂度 16–64（替代固定 32）
    // v1.25.0 (استقلالية حقيقية): الميزانيتان صارتا قابلتين للامتداد — عند نفاد
    // الخطوات لا يتوقف الوكيل إن كان يتقدم بفعالية (عصور امتداد عبر budgetEngine)؛
    // جدار الزمن هو الحد الموردي الوحيد غير القابل للامتداد.
    let AGENT_MAX_STEPS = computeStepBudget()
    let budgetState = initBudgetEpochs(AGENT_MAX_STEPS)
    // 工具授权范围：v1.1.0 起从注册表（TOOL_SPECS）单一真源派生 ——
    // 旧实现手抄 42+ 名单，skills / 未来新工具忘了抄就被运行时门拦成
    // "Unknown tool"（skill_save / skill_list 整个 Skill Bank 因此死代码化）。
    // 注册表 + 已连接插件工具 = 全量可调用名；权限仍在决策点逐工具校验。
    const AGENT_TOOL_NAMES = new Set<string>([
      ...Object.keys(TOOL_SPECS),
      ...getPluginToolSpecs().map((spec) => spec.function.name),
    ])
    // v1.18.2（Phase 3）：动态（MCP）工具同属可调用名 —— 中途注册的也认（isKnownTool）
    // v1.24.3（tool unification）：المرادف الكنوني يُحل قبل الفحص — الأسماء
    // الشائعة المخترعة (list_directory / read_file / save_file…) تُعرف فورًا
    // كأدوات حقيقية وتنفَّذ بدل جولة «Unknown tool» مهدورة.
    const isKnownTool = (name: string): boolean => {
      const canonical = resolveToolName(name)
      return AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)
    }
    let agentToolsOffered = true
    let rescueUsed = false
    // v1.17.0 Anti-Hallucination：声称路径核查（每轮最多一次整改指令）
    let pathFixUsed = false
    // v1.6.0：步数耗尽收尾轮计数（H1：最多一轮收尾）
    let finalizationRounds = 0
    // v9.5 循环健康度：同一工具 + 同一参数连续重复 3 次 = 卡死信号，注入纠偏提醒；
    // 重试轮次封顶（网络层已有自身重试），防异常服务商拖住会话。
    // v9.6.1 Dynamic Attempt Budget：固定 8 次 → 随步数预算伸缩（复杂任务更多轮），
    // 并加 10 分钟墙钟安全线；真正的防呆由循环检测（重复 3/4 次纠偏/阻断）承担，
    // 用户可随时停止 —— 不再用小常数人为限死长任务。
    // v1.25.0: مشتقة من الميزانية القابلة للامتداد — كل عصر امتداد يعيد اشتقاقها
    let AGENT_ATTEMPT_BUDGET = deriveAttemptBudget(AGENT_MAX_STEPS)
    // v1.0.7：墙钟安全线用户可调（Settings → Agent Engine，默认 30 分钟）——
    // 不再用固定 10 分钟人为限死长任务。
    const AGENT_LOOP_DEADLINE_MS = engineSettings.loopDeadlineMinutes * 60_000
    // v1.0.7：同轮并行子智能体上限（队长一票多派的并发护栏；超过的调用排回串行批）
    const MAX_PARALLEL_SUBAGENTS = 4
    // v1.25.0: توفر الصندوق البعيد يُحسب مرة لكل مهمة (نفس مصدر التنفيذ)
    const remoteSandboxReady = isRemoteSandboxConfigured()
    const loopStartedAt = Date.now()
    const repeatedCallCounts = new Map<string, number>()
    // ---------- v9.5.1 Rate Limit Recovery / Fallback 状态 ----------
    let rateLimitRetries = 0
    let providerFallbackUsed = false
    // v9.7.5 断网重连状态：Network Error / 流中断（未收到内容时）自动重发
    let networkRetries = 0
    // v1.48.4（用户命令 «صلح … empty response … مرات تراه لما قله شي يصير»）：
    // 服务商静默空收尾（仅 usage 帧 / 空 content 增量 / Thinking OFF 下纯推理回复）
    // 的透明自动重试 —— 首次空收尾不立刻摔错，自动重发一次（绝大多数为偶发，
    // 重发即有正文）；第二次仍空才落 error（如实呈现 + 可重试）。
    let emptyResponseRetries = 0
    // v1.48.4（401 根修）：会话身份恢复状态 —— Worker auth_session 拒绝时
    // 强制刷新 Firebase ID token 并透明重发一次（至多一次，绝不循环）。
    let sessionTokenRetries = 0
    // v9.6.1：附件重传窗口起点（首次失效时刻；窗口内动态重试，不数次数）
    let fileRetryStartedAt: number | null = null
    let fallbackContext: ReturnType<typeof getProviderContext> | null = null
    let fallbackModel: string | null = null
    // v1.22.0：聊天能力回执的「最后实际尝试」——每次真正发请求前更新；
    // catch 里据此落模型级拒绝的负面回执（回执永远针对真实发出去的组合）。
    let attemptedContext = requestContext
    let attemptedModel = requestModel
    // v1.6.0（M10）：回退服务商记录 —— 窗口 / 预算的真源随回退切换
    let fallbackProviderRecord: ProviderRecord | null = null
    // v1.24.1：窗口溢出收缩档位 —— 服务商回 context-length 400 时按半折收缩
    // 窗口假设（1 → 0.5 → 0.25，有界两档）并重发；任务不丢，未编目的小窗口
    // 模型同样安全，大窗口模型保持完整能力。
    let contextWindowScale = 1
    let overflowShrinks = 0
    // ---------- v9.5.1 Session Resume：从检查点接续（不重复已完成的步骤） ----------
    if (request.resume) {
      // v1.1.0 根因修复（对照 v1.0.9 两处）：
      // 1) slice(0, 80) 保留的是「最旧」80 条 —— 长任务恢复恰恰丢失最近的工
      //    作步骤（resume 却声称「以上是已完成的工作」→ 模型重做最新步骤）。
      //    改为保留最新 80 条（与 checkpoints.ts 的 sanitizeTrail 同口径）。
      // 2) 恢复现场先经 sanitizeTrailForResume：检查点可能停在「工具调用执行到
      //    一半」（未配对的 assistant tool_calls / 孤儿 tool 结果）—— 直接续发
      //    会被 OpenAI 严格服务商 400 拒绝。清洗后配对完整、可安全续跑。
      // 3) v1.24.1：修剪走 trimTrailToSafeBoundary —— 旧硬 slice(-80) 的切割边界
      //    可能落在 assistant(tool_calls) 与它的 tool 结果之间，清洗层随后把孤儿
      //    结果静默丢弃 → 已完成的工作在恢复现场里凭空消失（恢复注记却声称
      //    「以上是已完成的工作」→ 模型重做已完成的步骤）。安全边界起点绝不
      //    落在孤儿 tool 结果上，配对结构无损。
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
    // v1.0.9：工具发现集的整轮生命周期管理 —— 每轮任务开始前重置一次（晋升 / 使用
    // 记录不泄漏到新任务）；恢复任务时把已用工具从 trail 里重新播进使用集，
    // 声明集从第一步就覆盖上次会话用过的一切。旧实现放在 attempt 内部：重试会
    // 静默丢掉已用工具的声明，模型下一轮就会「失手」调不到刚刚用过的工具。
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
    // v1.18.2（Phase 4）：与已登记的 MCP 服务器同步真实连接（enabled 开/关 → 连/断），
    // 声明层经 toolDiscovery 的动态 provider 自动跟随 —— 零接入时是无操作
    await syncMcpServers()
    for (let attempt = 0; attempt < AGENT_ATTEMPT_BUDGET; attempt += 1) {
      // v1.18.4.1 (PHASE C): محاولة بث جديدة تبدأ قياساً جديداً (المحاولات تُحتسب داخل المُقيّس)
      streamTracker.start()
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      // v1.24.1：本轮（while 的单次迭代）是否收到过流内容 —— overflow 恢复的
      // 安全门：400 是请求级拒绝（流还没开始），本轮无内容才自动重发，绝不重复
      // 已交付给用户的正文。
      let roundHadContent = false
      try {
        // v9.6.1 墙钟安全线：超时不再发起新一轮（可随时手动停止；正常任务远达不到）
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
        // v9.5.1：限流回退后本会话轮次改用备用服务商上下文（绝不静默 —— 回退时已明确通知用户）
        // v1.18.4 (PHASE A): الأساس هو سياق لقطة الطلب (requestContext) — لا getProviderContext() الحي؛
        // fallbackContext لا يزال يعمل كما هو بعد رفض المزوّد الأصلي (سلوك 1.18.3 محفوظ).
        const providerContext = fallbackContext ?? requestContext
        attemptedContext = providerContext
        attemptedModel = fallbackModel ?? requestModel
        const prepared = await prepareFiles(sessionId, request)
        // v1.14.0（用户命令根治：发 ZIP 智能体必须在自己的环境里打开它）：
        // 附件里的 ZIP 在发送时解包进本会话真实工作区（保留目录结构，幂等），
        // 真实结果（写入数 / 跳过 / 树）在下面注入系统上下文 —— 绝不伪造「已读」。
        const zipSummaries = await runZipImports(sessionId, prepared.question.files, loadFile)
        // v1.14.0：解包有界但仍可能跨过用户的停止 —— 落定后再继续，不做半截请求
        controller.signal.throwIfAborted()
        // v1.14.0 环境意识注入：智能体知道自己身处哪个项目/环境 —— 工作区统计、
        // ZIP 导入结果、顶层条目与路径树全部来自真实状态；两边都空则不注入。
        // 普通聊天：ZIP 摘要在本会话后续轮保持在场（hasZipImports），并在诚实
        // 预算内内联小文本文件 —— 普通对话也能真正读到压缩包里的内容。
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
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const model = requestModel
        // v1.0.3 计划优先级（实测缺陷：Agent+Plan 同亮却从不规划）：
        // Plan 开关是用户的显式选择 —— 先出计划待批准，再逐步执行；
        // 图像意图猜测 / 智能搜索都在计划批准后的步骤里按需触发，
        // 不再悄悄绕过计划直接把整轮路由去生图 / 研究。
        const planWanted =
          request.skipPlan !== true && !prepared.prefix && request.plan === true
        // 图像生成路由（v1.19.0.1 Image Router 根因修复 —— 单一权威解析层）：
        // 旧实现（v1.0.7）有两条互相独立的路由：① 激活聊天模型被元数据/正则判定为
        // 图像模型时，直接拿「聊天服务商 + 聊天模型」发 /images/generations ——
        // 完全绕过用户显式配置的 Image Provider / Image Model，还会混用快照上下文
        // 与活体激活服务商；② 只有 ① 不命中时才读 getImageGenTarget()。聚合网关
        // （fireworks_ai/accounts/fireworks/routers/…）于是收到「聊天模型 × 图像
        // 端点」的组合，报「supports /chat/completions and /responses, but not
        // /images/generations」—— 这就是「设置里选了 Image Model、实际请求却打到
        // 聊天模型」的根因。现在的契约：
        // 1) 真实画图意图（用户显式 image/gif 或意图检测）才进入图像管线 ——
        //    纯文本提问绝不被图像路由劫持（旧 ① 连意图都不看）；
        // 2) 目标由 getImageGenTarget() 唯一解析（显式模型 → 显式服务商内自动 →
        //    聊天模型层 → 服务商自动发现；显式服务商挑不出 → 如实拒绝不换家）；
        //    聊天模型只作为其中一层参与判定，且传入的是请求快照的模型（不混活体）；
        // 3) 有意图但解析不出目标 → 注入「诚实告知」指令（不拿代码绘图冒充真图）。
        const activeModelInfo = getModelInfoIn(snapshotProviderRecord, model)
        // v1.6.0：@3d 轮绝不落入图像管线 —— "build a 3D model" 类请求里的
        // generate/create + image/model 词形可能命中图像意图正则，把整轮劫走
        const imageIntentRequested =
          request.image === true || request.gif === true || hasImageIntent(prepared.question.content)
        // v1.47.0（用户命令 «ليي مستخدم اعمل حد يومي لي صور 5»）：每日图像配额守卫 ——
        // 额度耗尽的第 6 张在本地图像管线入口被拦截（一个网络请求都不发），
        // 并以「诚实告知」指令让模型用用户语言说明限额与明天的重置；
        // 计数只在真实成功后递增（recordImageGenerated），失败 / 取消不占额度。
        const imageIntentRoutable =
          !planWanted && !prepared.prefix && request.threeD !== true && imageIntentRequested
        let imageRoutable = imageIntentRoutable && canGenerateImage()
        if (imageIntentRoutable && !canGenerateImage()) {
          imageHonestyNotice = [
            'SYSTEM NOTICE (image quota): the user has reached the daily image generation limit (5 images per day for this account).',
            'In your reply: tell the user (in their language) in one short, friendly line that the daily limit of 5 images is used up today and resets tomorrow. Do NOT generate an SVG, canvas or CSS drawing as a substitute, and never claim an image was generated.',
          ].join('\n')
        }
        // v1.20.1（用户规格 3/6）：解析完整结果（不只目标）—— 模态不兼容等拒绝
        // 原因要如实抵达用户（精确解释），而不是缩水成「未配置图像模型」的泛化告知。
        const imageResolution = imageRoutable
          ? resolveImageGen({ chatModelId: model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          : null
        // v1.25.0 (واقعية الإعلان): جاهزية المزودات لحظة الإعلان — مستقلة عن نية
        // هذا الطلب (الإعلان يخص العدة كلها لا أدوات النية فقط). نفس مصدر الحقيقة
        // الذي يستخدمه التنفيذ: resolveImageGen للصور، isRemoteSandboxConfigured للبعيد.
        const imageConfigReady =
          (imageRoutable
            ? imageResolution
            : resolveImageGen({ chatModelId: model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          )?.target != null
        const toolAvailability: ToolAvailability = { imageReady: imageConfigReady, remoteReady: remoteSandboxReady }
        let imageTarget: ImageGenTarget | null = imageResolution?.target ?? null
        let imageIntentDetected = imageRoutable && !imageTarget
        if (imageTarget && request.gif === true) {
          // GIF：优先动画 / 视频模型（cogvideo / kling / wanx …），没有再回退解析出的图像模型
          imageTarget = { ...imageTarget, modelId: findAnimatedModelId(imageTarget.provider) ?? imageTarget.modelId }
        }
        if (imageIntentDetected && imageResolution?.reason === 'model-modality-incompatible') {
          // v1.20.1（用户规格 6）：预检拒绝的精确解释上屏 —— 显式选择的模型属于
          // 其它模态家族（如 MiMo TTS），结构上无法生图；本地拦截、零网络请求。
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
          // v1.45.0（用户实测 «I'm a text-only AI assistant» 根因之一）：系统提示词
          // 从不声明图像能力，而 GEMO_CORE 又要求「绝不在意捏造能力」→ 诚实模型
          // 对任何画图请求都会自报 text-only。工作区确有可用图像模型时补一句
          // 能力声明：绝不自称不能生图，也绝不用 SVG 冒充（诚实 + 可行动）。
          imageCapabilityNotice = [
            'SYSTEM NOTICE (image capability): this workspace HAS a working image generation model. Gemo routes image requests to it automatically.',
            'If the user asks to create, draw, or make an image/photo/picture/logo/artwork and no image card appeared for this turn, never claim you cannot create images and never fake it with SVG, canvas or CSS: briefly ask the user (in their language) to tap + then Image in the composer, or to start their message with "make an image of ...", so the request goes through the image pipeline.',
            'For web/UI/code deliverables keep building the requested artifact.',
          ].join('\n')
        }
        if (imageTarget) {
          // v1.46.0（用户命令 «صلح امه من جذووو — يفهم طلب بي دقه مش عشوائي»）：
          // 图像 prompt 管线（imagePrompt.ts 三段式）取代「整条消息原文直塞」：
          // 清洗祈使皮 → 参考图语义 → 轻量 LLM 精炼成精确英文图像 prompt。
          // 失败回落清洗文本，绝不静默丢语义；块里存的就是最终 prompt ——
          // Regenerate / Try again 与主路径永远一致。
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
          // v1.20.1（用户规格 6 操作预检 · 纵深防御）：解析层已过滤不兼容模型，
          // 发请求前再做一次本地 validateOperation —— 结构化模态冲突（如 MiMo TTS
          // 被旧数据显式选为 Image Model）→ 拦截在本地，一个网络请求都不发，
          // 错误如实说明冲突模态与替代建议（绝不报「服务商离线」）。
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
          // v1.45.0（ChatGPT Images 体验 · 用户规格 1-2-3）：先落「queued」占位块
          //（无 startedAt —— ImageCard 据此区分 queued/generating）并立即 flush，
          // 占位画布上屏后才开始真实请求 —— 无假进度、无打字指示器。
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
            // v1.49.0 Image Prompt Studio：意图 → 结构化英文画面（ChatGPT Images
            // 同款提示词工程层），失败回退原提示 —— 占位画布已在屏，重写期间
            // 用户看到的是真实的生成等待，不是假进度。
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
            // v1.19.0.1 Capability Intelligence：真实成功 → 正面回执写回注册表
            //（confirmed · server-receipt · TTL 7 天）—— 下次解析层/选择器直接受益。
            recordImageGenerationOutcome(imageTarget.context.id, imageTarget.modelId, {
              ok: true,
              endpoint: result.endpoint,
            })
            // v1.0.7：登记会话图像注册表（后续 image_* 工具可用 "latest"/序号 引用）+ 持久化生成历史
            rememberGeneratedImage(result.src, prompt)
            imagesGenerated += 1
            // v1.47.0：真实成功 → 每日图像配额计数 +1（失败 / 取消绝不占额度）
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
            // v1.19.0.1 Capability Intelligence：模型级真实拒绝（聚合网关
            // 「supports /chat/completions … but not /images/generations」等）→
            // 负面回执写回注册表 —— 同一模型不再重复撞墙（本地拒绝）。账户级/
            // 端点级/网络级失败不是能力证据，绝不录入。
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
          // 图片会话不用文本模型补标题，直接沿用提问摘要
          if (!getSession(sessionId)?.title) {
            const fallback = prompt.slice(0, 24)
            if (fallback) {
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title: fallback }))
              persist(sessionId)
            }
          }
          break
        }
        // ---------- 计划模式（Plan Mode）：先出编号计划待用户确认，不直接执行 ----------
        // v1.0.2：计划只由用户开关决定（Plan 按钮 / @plan）—— Agent 会话不再隐式自动规划
        // （实测反馈：用户要的是“Agent+Plan 同亮 → 明确出计划等批准”，而不是“有时偷偷计划
        //  有时直接跑”的不确定感）。计划执行步骤（skipPlan）不重复规划。
        // v1.0.3：planWanted 已提升到图像路由之前（计划优先）；仅显式 @deepresearch
        // （researchOn → searchContext）仍优先于计划 —— 用户要的是研究本身。
        if (!imageTarget && !searchContext && planWanted) {
          // v9.7.0 Plan Mode 升级：结构化规划（目标分析 + 每步建议工具），JSON 优先，
          // 解析失败回落旧编号清单（零破坏）。planning 阶段事件同步时间线。
          // v1.0.1：指令本身固定英文（系统指令与界面语言无关）；计划内容跟随用户语言。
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
                // v1.0.3：推理模型（Sage-S2.1-Flash 等）先烧 reasoning tokens 再出正文 ——
                // 旧上限 1600 会被推理吃掉，JSON 被截断 → 解析失败 → 「从不规划」。
                // 上限放宽到 4000，且解析失败后用更硬的指令重试一次。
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
          // v1.0.3 规划重试：首轮解析不出 ≥2 步（推理截断 / 格式跑偏）时，
          // 用「禁止推理、只要 JSON」的更硬指令再试一次 —— 计划开关必须可靠出计划。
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
              // 重试也失败 → 落回正常流式回答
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
            // v1.0.2：计划一律待批准（用户明确要求先审后跑）—— Agent+Plan 同亮时同样等待；
            // 批准后执行器逐项走当前引擎（Agent 会话 = 智能体管线逐步执行）。
            break
          }
          settleStage(planningStageId, 'failed', 'plan parsing failed')
          // 计划解析失败 → 落回正常流式回答
        }
        // ---------- 流式请求：DeepSeek 专有协议 / OpenAI 兼容（Agent 循环） ----------
        // ═══════════ PHASE 2/5 · تحليل البثّ (Stream Analysis) ═══════════
        // v1.57.0：拆解标识 —— SSE 事件流 → 回复块（thinking 闸门 / 标题捕获 /
        // 脉冲调度）。事件消费的每一步都直接落 reply，无隐藏状态。
        const consumeStream = async (
          events: AsyncGenerator<import('../../api/types.js').MessageStreamEvent>,
          onToolCalls?: (calls: AgentToolCall[]) => void
        ) => {
          const blockIndexes = new Map<number, number>()
          for await (const event of events) {
            // v1.18.3 دفاع ثانٍ (DeepSeek وكل موصل آخر): الطلب أُرسل OFF — أي
            // حدث thinking يصل رغمًا (بوابات تعيد thinking blocks حتى مع
            // thinking: disabled) يُحجب هنا قبل applyEvent: لا يصبح بلوكًا،
            // لا يُخزَّن، لا يُعرض. النص والأدوات والاستخدام تمر كما هي.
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
            // v1.24.1：本轮内容旗标（overflow 恢复安全门 —— 见 roundHadContent 声明处）
            roundHadContent ||= event.type === 'content_block_start' || event.type === 'agent_tool_calls'
            // v1.18.4.1 (PHASE C تكامل): التغذية من أحداث البث الحقيقية — أول بايت/محتوى
            // وفجوات الأحداث (كشف البث الدفعي من المزوّد مقابل البث المتدرّج الفعلي).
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
              // v1.57.0（تعليق الجذور ①）：rAF 时间兜底 —— 分屏/后台标签/受节流的
              // WebView 里 visibilityState 仍是 'visible'，但 rAF 被暂停或降到
              // 0-1fps → 旧实现整轮冻结、结束后一次性画出全部内容。现在 rAF 派出
              // 后 200ms 内未被回调（被饿死）就用 setTimeout 直接落盘；rAF 正常时
              // flush() 已清帧，兜底计时器只会空转一次，零额外开销。
              frame = requestAnimationFrame(flush)
              globalThis.setTimeout(() => {
                if (frame) {
                  flush()
                }
              }, 200)
            }
          }
        }
        // 智能体会话（Claude Code 风格）：请求自动携带浏览器工具声明；模型按需调用 → 本地执行 →
        // 结果回传 → 继续，直到最终回答或步数上限。服务端拒绝 tools 参数时去掉后重发一次。
        // v1.0.9 自适应声明：普通对话只带轻量只读核心 + 元工具；Agent 首轮带任务域核心，
        // 后续轮单调增长（使用过的工具保持声明）—— 全部能力仍 100% 可达，
        // schema 预付成本从 ~6,300 token/条降到 ~1,500–2,200 token/条。
        // v1.0.1 Imantic Agent 指令层：自治契约 + 工具发现 + 权限契约 + 执行现实
        // （用户核心洞察：Agent 必须懂每件工具的用途/输入/输出/执行语言/边界/验证方式，
        //   而不是只认识工具名 —— 这是 Imantic Agent Engine 的关键一跃）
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
                // v1.48.0（用户命令 «لازم يسئل بي نضام Question مش نص حر»）: CLARIFICATION
                // 契约升级 —— 多项上下文走 clarify 问卷卡（questions[]），纯文本提问列表
                // 恒为违约；展示层另有确定性拦截兜底（clarifyCards.ts）。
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
                `A compact read/explore toolset is declared for this chat (web search, reading public links, quick calculations via sandboxed Python/JS, memory search, semantic workspace search, workspace file listing). ${adaptiveToolingNote}`,
                'SILENT MECHANICS: use tools whenever they genuinely help, but NEVER narrate the mechanics - never say you are searching / calling a tool / reading a file, and never enumerate tool names in the answer. Just do the work quietly and answer naturally in the user\'s language; the interface already shows the live activity lines to the user.',
                'For heavy workspace work (creating files, images, multi-step builds) the Agent session is the right tool - suggest it when that is clearly what the user needs. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                'URL BOUNDARY: read_link accepts absolute public http(s) URLs only - there is no localhost or file:// server for workspace files; workspace files are handled in the Agent session, not fetched over the network.',
              ].join('\n')
          : undefined
        // v1.0.9：工具声明策略（统一口径 —— 预算预留与每轮声明共用同一函数）：
        // v9.7.1 统一权限参与声明层：被当前模式拒绝的工具（如 Read Only 下的写入类）
        // 不再向模型声明，避免无谓尝试；运行时门仍是双保险。
        const toolPolicyFor = (tool: import('../../agent/types.js').BuiltinToolName) => {
          const policy = getToolPolicy(tool)
          // v1.49.0（P2）：声明层与执行门同一签名 —— builtin origin 显式传入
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
        // v1.0.9：任务域分类只做一次（问题与近期上下文在循环内不变 ——
        // 旧实现每轮重跑一次分类 + 全量重建声明集）。
        const recentContext = prepared.history
          .slice(-2)
          .flatMap((message) => (message.role === 'user' ? [message.content] : []))
          .join('\n')
        const taskDomain = classifyTaskDomain(prepared.question.content, recentContext)
        // v1.20.0 证据化完成（Phase 5）：工件意图只在 Agent 会话判定 ——
        // 普通聊天不预付写入工具（能力边界由轻量契约如实告知），绝不据此强迫聊天造文件
        const artifactIntentDetected =
          isAgentSession && toolsEnabled && classifyArtifactIntent(prepared.question.content)
        const pluginToolSpecs = getPluginToolSpecs()
        // v1.0.9 预算完整性：本轮声明集的 schema 估算 → 一并计入上下文预算
        // v1.1.0 增长余量：渐进式声明单调增长（使用过的工具保持声明），
        // 预留只按首轮估算会被后续轮「悄悄吃掉」预算 → 按 1.4× 预留增长空间。
        const declaredToolsRound1 =
          toolsEnabled && agentToolsOffered
            ? dedupeToolSpecs(
                buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !isAgentSession,
                  sessionKey: sessionId,
                })
              ).specs
            : []
        const toolsReserveTokens = Math.ceil(estimateToolSpecsTokens(declaredToolsRound1) * 1.4)
        // v1.1.0 trail 预算预留：智能体工具循环的 trail 压缩阈值 = 窗口 22%
        //（contextCompact 阈值同源）—— 长任务必然涨到该值，不预留则
        // 历史 70% + trail 22% + system + 注入 > 窗口 → 中途 400 / 重试风暴。
        // v1.6.0（M10）：窗口真源随回退切换 —— 回退轮查回退服务商注册表里的
        // 回退模型；查不到（模型未入册）回落 UNKNOWN_CONTEXT_WINDOW_TOKENS
        // （131072 —— v1.24.1：不再把未编目模型一律压到 32K 把能力限死；
        // 真实窗口更小时由 overflow 恢复路径按档位收缩）。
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
        // ═══════════ PHASE 1/5 · تجميع الطلب (Request Assembly) ═══════════
        // v1.57.0：拆解标识 —— 系统提示 / 上下文注入 / 工具预留 / 窗口档位在此汇成
        // 一个 buildOpenAIRequest 选项对象（纯数据装配，无网络副作用）。
        const baseRequest = await buildOpenAIRequest(model, prepared.history, prepared.question, {
          prefix: prepared.prefix,
          // v9.5.1 搜索结果只在首轮提问时注入（续写不重复注入）
          searchContext: prepared.prefix ? undefined : searchContext,
          persona,
          agentEffort,
          // v1.22.0（速度根修）：Thinking OFF → 显式 reasoning_effort:'none'
          // —— 服务端真的关推理，不再「不发参数 = 默认档位照跑白烧 token」
          disableReasoning: sendReasoningOff,
          // v1.24.0 (PHASE 6)：DEV_LOOP 契约只随真实客户端工具循环注入（Chat/DeepSeek 不再收到 agent 工具清单）
          developmentLoop: isAgentSession && toolsEnabled,
          // 项目上下文文件（Agent 记忆层）：模型无需用户重复解释项目
          projectContext: isAgentSession
            ? (() => {
                const context = getProjectContext(sessionId)
                return context ? toContextPrompt(context) ?? undefined : undefined
              })()
            : undefined,
          // v1.14.0 工作区环境（真实状态）：ZIP 导入结果 + 工作区文件树 ——
          // 智能体先读真文件再回答；续写轮不重复注入（trail 已携带）
          workspaceContext: prepared.prefix ? undefined : workspaceContext,
          autonomyPrompt,
          memoryContext: memoryContext ?? undefined,
          // v9.7.2：项目规则文件（GEMO.md/AGENTS.md）与语义相关文件块 —— 只在智能体轮且非续写时
          projectRules:
            isAgentSession && !prepared.prefix
              ? (await getProjectRulesPrompt(sessionId)) ?? undefined
              : undefined,
          semanticContext:
            isAgentSession && !prepared.prefix
              ? (await buildSemanticContextPrompt(sessionId, prepared.question.content)) ?? undefined
              : undefined,
          // v9.7.3 Skill Bank：相关技能注入（智能体轮且非续写；受 Skill Evolution 开关控制）
          skillsContext:
            isAgentSession && !prepared.prefix && engineSettings.skillEvolution
              ? getSkillsPrompt(prepared.question.content) ?? undefined
              : undefined,
          // v1.0.7 Image Router：有画图意图但未配置图像模型 → 诚实告知指令注入本轮
          // v1.45.0：能力声明（已配置但本轮未路由）走同一通道 —— 两分支互斥
          imageNotice: imageHonestyNotice ?? imageCapabilityNotice,
          // v1.12.0 Deep Research 诚实告知（禁用 / 降级 / 失败）
          searchNotice,
          // v1.6.0 @3d：三维构建契约注入（类型推断 + 三类交付契约，本轮强制）
          threeDContext: request.threeD === true ? buildThreeDPrompt() : undefined,
          // v1.0.9：声明工具 schema 的 token 预留（预算内裁历史，不再「隐形超载」）
          toolsReserveTokens,
          // v1.1.0：agent trail 预算预留（见上）
          trailReserveTokens,
          // v1.24.1：窗口溢出收缩档位（overflow 恢复路径递减后由这里生效）
          contextWindowScale,
          // v1.49.0 执行诚实契约：本轮真实声明工具 → 权威能力清单注入
          // （清单内 = 立即调工具执行；清单外 = 绝不许诺绝不叙述 ——
          // «I'll search…» 说完就停的根修，与工具声明同一真源）
          capabilityNote: runtimeCapabilityNote(declaredToolsRound1, toolsEnabled && agentToolsOffered),
        })
        // ═══════════ PHASE 3/5 · حلقة الأدوات (Tool Loop) ═══════════
        // v1.57.0：拆解标识 —— 选工具 → 校验 → 权限 → 围栏执行 → 结果配对回传，
        // 直到最终回答 / 预算收尾。执行契约见 toolContract.ts，结果信封见 toolResult.ts。
        while (true) {
          // v1.24.1：每轮重置内容旗标 —— overflow 恢复只看「失败那一轮」是否
          // 已交付过正文（400 是请求级拒绝，流未开始 → 旗标仍为 false）。
          roundHadContent = false
          // v1.6.0（根修 H1）：墙钟安全线在 while(true) 内也生效 —— 旧实现只在
          // attempt 外层检查（仅 attempt>0 时），内部循环里的预算耗尽收尾轮
          // 若被网关反复回吐 tool_calls，就成了一轮轮计费的无限循环（唯一出口
          // 是用户手动停止）。现在：每轮先查墙钟，收尾轮再有 tool_calls 直接
          // 落定 stopped，绝不再 continue。
          if (Date.now() - loopStartedAt > AGENT_LOOP_DEADLINE_MS) {
            settleStage(
              emitStage('error_recovery', `wall clock limit reached (${engineSettings.loopDeadlineMinutes}min)`),
              'failed'
            )
            reply = settleReply(reply, 'stopped', Date.now())
            return
          }
          // v1.0.7 Rounds：新一轮 = 引擎轮号 +1（时间线里稳定显示为 Round N）
          engineRound += 1
          // v1.0.9 自适应声明：域核心 / 聊天轻量核心 + 本任务已用工具 + 晋升工具
          // （集合单调增长、字节序稳定 —— 服务商前缀缓存跨轮命中）。
          // v1.20.0 中心化去重防线（Phase 3）：发往服务商前统一 dedupeToolSpecs ——
          // 首见优先、顺序稳定；若发现重复名（注册层漏洞）如实计数进诊断，
          // 绝不让 "tools contains duplicate names" 再抵达服务商。
          const toolsDecl =
            toolsEnabled && agentToolsOffered
              ? buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !isAgentSession,
                  sessionKey: sessionId,
                  availability: toolAvailability,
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
          // v1.0.9 Graduated Compaction：阈值 40% → 22% 提前管理；三级阶梯（最近 4 条
          // 全文 → 次新 6 条 1000 字符 → 更早 240 字符），不再「一刀切到 220」悬崖。
          // v1.1.0：去掉人为 131072 硬顶（200K 窗口的模型被压到 128K 预算 ——
          // 能力被限，违背「动态优先于硬限」）；token 检查走增量计数器 O(1)，
          // 不再每轮全量重估 O(n)（长任务的隐藏卡顿源）。
          if (engineSettings.contextCompaction && agentTrail.length > 0) {
            // v1.6.0（M10）：压缩阈值同窗口真源（回退轮用回退模型窗口）。
            // v1.24.1：未编目回落 131072 + 溢出收缩档位（overflow 恢复后阈值随之
            // 收紧 —— 压缩提前触发，不再撞服务商窗口上限）。
            const contextLength = Math.floor(
              ((fallbackModel && fallbackProviderRecord
                ? getModelInfoIn(fallbackProviderRecord, fallbackModel)?.contextLength
                : getModelInfoIn(snapshotProviderRecord, model)?.contextLength
              ) ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) * contextWindowScale
            )
            const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
            if (trailTokens.value > budget) {
              // v1.24.0 (PHASE 5)：压缩前后钩子（观测性 —— 压缩决策本身不变）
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
              // v1.19.0 (توصيل ContextBudget — المستهلك الإنتاجي): خطة الميزانية
              // الموحّدة للطلب تُحسب فوق الضغط الفعلي (عناصر الطلب الحقيقية برُتب
              // الحماية) ويُسجّل سبب القصّ في التشخيص — لا قصّ صامت أبدًا، والقرار
              // نفسه (budget 0.22) لا يتغير (تطابق سلوك، إضافة قياس صادق).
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
          // v1.42.0：严格服务商拒绝 max_tokens 参数 → 剥离后重发（行为安全）
          if (maxTokensStripped) {
            delete (openAIRequest as { max_tokens?: number }).max_tokens
          }
          let toolCalls: AgentToolCall[] = []
          // v1.24.0 (PHASE 5)：模型请求生命周期钩子（观测性 —— 真实轮次与工具数）
          void runtimeHooks.emitHook('beforeModelRequest', {
            sessionId,
            round: engineRound,
            model: fallbackModel ?? model,
            toolCount: tools.length,
            isAgentSession,
          })
          const modelRequestStartedAt = Date.now()
          setAgentPhase(sessionId, 'streaming')
          // v1.18.3: بوابة الاستجابة — حالة الطلب (لا الإعداد الحي) تقرر مصير
          // reasoning_content ووسوم think: OFF تُحجب في المصدر (openai.ts) قبل
          // أن تتحول إلى بلوكات، فلا تصل للتخزين ولا للعرض أصلًا.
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
          // v1.24.0 (PHASE 5)：响应完成钩子（真实往返时延 —— 模型时延与应用开销分开看的第一步）
          void runtimeHooks.emitHook('afterModelResponse', {
            sessionId,
            round: engineRound,
            hasToolCalls: toolCalls.length > 0,
            ms: Date.now() - modelRequestStartedAt,
          })
          // v1.24.0 (PHASE 10)：真实往返时延进入路由器 EWMA（latency 项不再恒 0）
          if (routerLatencyTable) {
            void import('../../core/modelRouter.js')
              .then(({ recordLatency }) =>
                recordLatency(routerLatencyTable!, fallbackModel ?? model, Date.now() - modelRequestStartedAt)
              )
              .catch(() => {})
          }
          // ---------- v1.24.3（text tool-call root fix · unified）：صيغة الأدوات النصية ----------
          // بعض النماذج (MiMo v2.6 وغيرها عبر بوابات لا تنفّذ function-calling منظماً)
          // تكتب <function=...><parameter=...>... داخل نص الردّ، أو تُصدّر JSON
          // معطوبًا فتحقن البوابة خطأها ويعيد النموذج «صدى» الخطأ داخل استدعاء آخر.
          // الآن: يُستخرج من النثر ومن الأسوار العارية، يُحلّ الاسم الكنوني
          // (مرادفات)، يُنظَّف الردّ من العلامات، ويُهمل الاستدعاء المهمل
          // («function=invalid» + صدى الخطأ) بتوجيه بدل جولة تنفيذ مهدورة.
          if (toolCalls.length === 0 && !controller.signal.aborted) {
            // v1.58.0: fenceTools تتبع الأدوات المعروضة فعليًا — شات بلا أدوات
            // لا يلمس أسوار D/E/F إطلاقًا (لا تحويل، لا إزالة محتوى المستخدم).
            const scanned = scanTextToolCalls(getReplyText(reply), { fenceTools: tools.length > 0 })
            if (scanned.calls.length > 0) {
              if (tools.length > 0) {
                // v1.24.3: توحيد الأسماء + إسقاط الاستدعاءات عديمة المعنى
                const usable: AgentToolCall[] = []
                const droppedNotes: string[] = []
                let echoTarget = ''
                for (const call of scanned.calls) {
                  const canonical = resolveToolName(call.name)
                  if (AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)) {
                    usable.push({ ...call, name: canonical })
                    continue
                  }
                  // صدى خطأ البوابة؟ <function=invalid><parameter=tool>write_file
                  // <parameter=error>Invalid input… — نية واضحة بلا معاملات صالحة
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
                  // لا تنفيذ مهدور لاستدعاء سيفشل حتمًا — توجيه واحد محدد يكسر
                  // حلقة الصدى: أعد الإصدار نفسه بJSON سليم (اقتباسات داخلية مرقأة)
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
                  // v1.58.0: أسطر نثرية شاردة بعد تنظيف الأسوار — نجمة/شرطات عارية
                  // وحدها بلا أي محتوى (لقطة الإنتاج: «*» معلقة بعد صف المكتملات)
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
          // v1.24.3（tool unification · نقطة التوحيد الواحدة）：كل الاستدعاءات
          // (المنظمة من البوابة والنصية من المحلّل) تُوحَّد أسماؤها إلى الكنوني
          // هنا — فتتسق الصلاحيات والتحقق والتنفيذ ورسائل trail كلها بالاسم
          // الحقيقي الواحد (list_directory → list_project_files بلا تضارب).
          if (toolCalls.length > 0) {
            toolCalls = toolCalls.map((call) => ({ ...call, name: resolveToolName(call.name) }))
          }
          // ---------- v1.1.0 步数预算耗尽：诚实的收尾轮（替代静默丢弃） ----------
          // 旧实现：步数用尽时直接 break —— 模型刚请求的工具被无声扔掉，正文里
          // 没有「任务被掐断」的任何交代（用户只看到回答突然结束）。
          // 现在：配对完整地回执每个未执行调用 + 注入终结指令 + 收起工具声明，
          // 让模型用已有结果给出最终答案（检查点仍是 resumable，可后续继续）。
          // v1.6.0（根修 H1）：收尾轮只给一次 —— 旧实现 continue 后若模型（或网关）
          // 在收尾轮又回吐 tool_calls，同一分支会再次命中：无限计费循环。
          // 现在计数器封顶：第二次进入即回执占位结果并落定 stopped，绝不再 continue。
          // v1.25.0 (استقلالية): قبل الإنهاء تُجرّب عصور الامتداد — مهمة تتقدم
          // بفعالية (تنفيذ/تسليم جديد منذ آخر عصر + وقت مورد كافٍ) تحصل على ميزانية
          // جديدة وتكمل؛ لا تقدم = إنهاء صادق كما كان (لا دوران، لا حرق موارد).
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
            // 交付救援：智能体没调 write_file 却在正文里贴了完整文件（“代码墙”）→
            // 追加一轮强制指令，让模型把 write_file 交付，正文只留简短总结。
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
            // ---------- v1.20.0 证据化完成（用户规格 Phase 5）：完成必须有真实证据 ----------
            // 旧缺陷（生产实测链条）：模型只调了一次 tool_list_available 就回文本
            // 「我会创建页面」→ 循环把文本当最终回答收尾 → "Done — 1 tool step(s),
            // 0 file(s) delivered"，要求的工件根本不存在 —— 发现（discovery）被当成了
            // 执行（execution）。现在完成判定看证据：交付数 / 写入尝试 / 真实执行数。
            // 证据不足时注入纠偏轮（每类至多一次 —— bounded，绝不无限循环）；
            // 纠偏预算用尽仍不达标 → 完成行如实标注缺口，绝不谎报完成。
            // 澄清卡（gemo-interactive）轮是合法的等待用户输入 —— 绝不强迫。
            if (!controller.signal.aborted && isAgentSession && toolsEnabled && agentToolsOffered) {
              const replyHasClarificationCard = getReplyText(reply).includes('```gemo-interactive')
              if (!replyHasClarificationCard) {
                const progress = analyzeExecutionProgress(executedTools)
                // v1.20.1（用户规格 5 · Recovery After Tool Refusal）：模型口头拒绝
                // 写文件（「我无法创建文件」类话术）而请求是显式交付 → 先诊断拒绝
                // 原因（能力误解 / 权限声明），注入针对性恢复指令（每类至多一次）。
                // 这是发现「为什么不写」的根因层，先于通用纠偏指令。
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
                // ---------- v1.22.0 假完成防线（unexecuted claim）：叙述不是执行 ----------
                // 零写入尝试 + 零交付时，识别回复里的「已完成修改/创建」话术
                // （EN/AR/ZH）。命中即注入纠偏轮 —— 命令模型用真实 edit_file /
                // apply_patch / write_file 动手，运行时读盘核验。这是「عدّل / edit /
                // continue」请求假完成的最后防线（意图检测命不中时它兜底）。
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
                // v1.20.1（用户规格 1 · Adaptive Recovery）：有界、证据驱动的纠偏 ——
                // correctiveRoundDecision 决定是否再注入（预算 MAX_CORRECTIVE_ROUNDS
                // 轮共享 + 后续轮需真实进展：新真实执行或新交付）。绝不无限循环。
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
                // 预算/进展门用尽仍缺工件：完成行如实标注（Phase 8 —— 不伪造进度）
                if (integrity.outcome === 'missing-artifact' && filesDelivered === 0) {
                  settleStage(
                    emitStage('completion', `${agentSteps} tool step(s) · 0 file(s) delivered · requested artifact NOT delivered`),
                    'failed',
                    'execution integrity: artifact missing after correction rounds'
                  )
                }
              }
            }
          // ═══════════ PHASE 4/5 · ما بعد المعالجة (Post-processing) ═══════════
          // v1.57.0：拆解标识 —— 完成证据化 / 假完成防线 / 交付核验 / 路径核查 /
          // 质量闸（Guard+Judge）全部只读回复与 trail，产出纠偏指令或放行。
            // ---------- v9.5.1 Stage 12 Verification：真实本地自检（交付过文件才出现） ----------
            // v1.0.3：自检数据源改为本轮真实交付/修改的文件块（deliveredFileBlocks）——
            // 修改既有文件不再往聊天里贴完整代码，旧实现从聊天文本反推文件会漏检这些改动。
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
                // v1.20.1（用户规格 3/4 · Independent Verification Layer）：确定性交付
                // 验证 —— 与模型/Judge 无关（工作区读回事实 + 任务特定断言）。缺失
                // Judge 绝不意味着缺失交付验证：本层在 runJudge 之前/之外独立运行，
                // 检查失败的真实细节并入 evaluationIssues（喂给模型纠偏 + 完成行如实标注）。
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
                // v1.1.0：接通 TS/TSX 的真实编译升级校验（deepCheckTs 自 v9.7 起就是
                // 死代码 —— checkFile 一直挂着「compiler check pending」的假承诺）。
                // 后台编译校验，失败静默（结构层结论已兜底）；只有结论真实变化才更新。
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
            // ---------- v1.17.0 Path Verification（用户铁律：绝不发明路径） ----------
            // 回答里「声称已操作」（created/edited/fixed/أنشأت/عدّلت…）的文件路径
            // 必须真实存在于工作区清单或本轮交付记录 —— 否则注入一轮整改指令。
            // 只核查声称类路径（「可以新增 X」是合法建议，不拦）；每回复最多一轮。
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
                // 工作区不可用（非会话场景）：核查跳过，不阻塞回答
              }
            }
            // ---------- v9.7.3 Quality Gate（Guard/Judge 双闸 + 自动整改） ----------
            // Guard 证据（自检结果 / 交付清单 / 工具步数）全部来自引擎真实记录；
            // Judge 是一次真实的独立小模型裁决（qualityGate.ts）。fail → 问题清单注入回
            // 循环自动整改，整改后重新评审，直到 pass 或达到用户上限（默认 2 轮）。
            // Judge 任何故障都按「跳过闸门」处理 —— 绝不阻塞最终回答。
            // v1.1.0：maxAutoFixRounds = 0 的「只评审不整改」模式真正可用 ——
            // 旧条件 `qualityFixRounds < 0` 恒假，Judge 从不运行，档位形同虚设。
            const maxQualityFixRounds = Math.max(0, engineSettings.maxAutoFixRounds ?? 2)
            if (
              engineSettings.qualityGate !== false &&
              toolsEnabled &&
              !controller.signal.aborted &&
              // v1.20.0：工件意图任务即使步数很少（如只做了一次发现）也要过 Judge ——
              // 「请求要工件但 0 交付」正是 Judge 必须拦下的诚实性缺口
              (agentSteps >= 3 || (artifactIntentDetected && filesDelivered === 0))
            ) {
              const judgeEvidence: JudgeEvidence = {
                request: prepared.question.content,
                files: extractDeliveryFiles(getReplyText(reply)).map((file) => file.name),
                checks: lastSelfCheck?.checks ?? [],
                preview: null,
                toolSteps: agentSteps,
                answerExcerpt: getReplyText(reply),
                // v1.0.7 Image Router：图像诚实性证据 —— 用户要真图却只交付 SVG/没交图 → fail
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
                // v1.18.0 التوصيل الحي (3/5 · judge): حكم Judge الحقيقي لحظة صدوره
                // (null-verdict = القفزة المتسامية «gate skipped» لا تولّد حكمًا زائفًا)
                cognitiveBus.publish(judgeVerdictEvent(verdict.verdict, verdict.score, sessionId))
              }
              if (verdict && verdict.verdict === 'fail') {
                // 只评审模式（maxAutoFixRounds = 0）：如实标失败、不注整改指令。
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
                // 整改预算已用尽且仍 fail：如实标注后进入最终回答（不再注入整改轮）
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
            // ---------- v9.5.1 Stage 13 Final Response：引擎开始产出最终回答（无更多工具调用） ----------
            if (!controller.signal.aborted && toolsEnabled) {
              settleStage(emitStage('final_response'), 'done')
            }
            break
          }
          // ---------- v9.5.1 Stage 06 Tool Selection：模型真实选定了工具 ----------
          const selectionId = emitStage('tool_selection', toolCalls.map((call) => call.name).join(', '))
          settleStage(selectionId, 'done', `${toolCalls.length} tool call(s)`)
          // 执行模型请求的工具（权限 auto/allow 直接执行；ask 经通知中心审批；deny 不会出现在声明里）
          pushTrail({
            role: 'assistant',
            content: null,
            tool_calls: toolCalls.map((call) => ({
              id: call.id,
              type: 'function' as const,
              function: { name: call.name, arguments: call.arguments || '{}' },
            })),
          })
          // v9.6 Loop Detection 升级：同一工具 + 全量参数的规范化哈希（FNV-1a over canonical JSON）
          // —— 旧实现只取 arguments 前 200 字符，长参数尾部差异会被误判（漏检/误检）。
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
              // v1.17.0 Reflexion：循环卡死信号提升到 finally 可见的作用域（复盘候选规则）
              loopGuardTool = call.name
              loopGuardRepeats = repeats
              // v1.0.2：恢复动作落地即落定（旧实现永不收尾 → 时间线里永远亮着一条
              // “Error Recovery 运行中”，历史消息也定格在假活跃态 —— 实测截图的元凶）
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
          // 单个调用的完整执行（校验 → 权限 → 步骤卡 → 执行 → 观察 → 评估 → 落检查点）。
          // 设计为可并行安全：reply 追加式更新，trail 按 call.id 配对，UI 卡片独立。
          // ---------- v1.2.5（用户规格 · 故障隔离收口）：执行信封整体不外抛 ----------
          // v1.2.4 已把「工具执行调用本身」围进超时围栏与 try/catch；本层把整个信封
          //（校验 → 权限 → 审批 → 执行 → 观察 → 评估 → 交付 → 检查点）收进同一保证：
          // 信封内任何一层意外抛错，都恰好回执一条配对的 tool 结果（pairResult 幂等
          // —— 绝不重复配对），绝不外抛。旧风险：并行 / 机组批的 allSettled 会把
          // 异常静默吞掉 → assistant(tool_calls) 悬空 → 下一轮请求被严格服务商 400
          // 拒绝；顺序批则直接拖垮整轮回复。现在两个方向都封死（v1.2.4 配对修复的
          // 完整收口），与子智能体执行点（subagent.ts runOne）同一契约。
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
              // v1.2.4（用户规格 · 配对完整性）：取消同样回执配对结果 ——
              // assistant(tool_calls) 已进 trail，被取消的调用不留悬空
              //（检查点恢复 / 后续请求不被严格服务商 400 拒绝）。
              pairResult('Cancelled: the run was stopped before this tool could execute.')
              return
            }
            let execStageId: string | undefined
            let stopStageHeartbeat: (() => void) | undefined
            try {
              const name = call.name as AgentToolName
            // v9.7.3：代理主动学习标记（memory_save / skill_save 执行过 → 完成时引擎不再补档案）
            if (name === 'memory_save' || name === 'skill_save') {
              learnedThisTask = true
            }
            // v9.6：循环拒绝名单（第 4 次重复）已在上方回传拒绝消息，这里不再执行
            if (blockedRepeatCalls.has(call.id)) {
              return
            }
            // ---------- v9.6 Tool Schema Validation：执行前真实校验入参 ----------
            const validation = validateToolInput(call.name, call.arguments)
            if (!validation.ok) {
              bumpEngineCounter('schema_rejected')
              const detail = validation.issues.join('; ')
              settleStage(emitStage('permission_check', `${name} · input rejected`), 'failed', detail.slice(0, 120))
              // v1.24.2：اختراع اسم أداة (مثال حي: list_directory بدل list_project_files)
              // لا يُترك بلا توجيه — رسالة الرفض تعدّد الأدوات المتاحة فعلًا ليصحّح
              // النموذج اسمه في الجولة التالية بدل التكرار على الاسم المخترع.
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
            // ---------- v1.20.0 发现预算（用户规格 Phase 3：防无效发现循环）----------
            // 连续只发现不执行达到上限后，再到的发现调用诚实拒绝（不执行、不算步骤）。
            // 目录检索反复执行无法推进任务 —— 这是「反复列工具而不进展」的结构性防呆；
            // 已声明的工具（域核心/已晋升）无需发现即可直接调用。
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
              // v1.25.0 (تصنيف لا سماح): الاسم المجهول لا يُنفَّذ إطلاقًا — يُصنَّف:
              // أقرب الأسماء الحقيقية المعلنة تُدرج في الرسالة (≤12) ليصحح النموذج
              // اسمه في الجولة التالية، مع توجيه tool_search للاكتشاف الكامل.
              const nearest = [...new Set(tools.map((spec) => spec.function.name))].slice(0, 12).join(', ')
              pairResult(
                `Unknown tool "${call.name}". It is not part of this workspace's tool registry, so it was classified as unknown and NOT executed. Closest declared tools: ${nearest}. Use tool_search with keywords (or tool_list_available) to discover the real callable tools.`
              )
              return
            }
            // v1.24.0（PHASE 4 根修）：插件工具走 pluginTools 的逐动作能力分级
            // （read → allow；external_write/messaging/destructive/admin → ask），
            // 断开 / 停用的连接在权限层如实阻断 —— 不再硬编码一律 allow。
            // 内置工具走集成中心的权限策略；
            // v1.18.2（Phase 3）：动态（MCP）工具走注册表登记的策略（默认 ask —— 外部工具需显式批准）
            // v9.7.1：agent_delegate 别名共用 delegate_task 的逐工具策略（同一工具不两张面孔）
            // v1.25.0 (توحيد الأصل): origin يمرر للقرار الوحيد — أدوات MCP (أصل
            // خارجي) تبقى موافقةً حتى في Full Access، والإضافات الحساسة عبر hardAsk.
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
            // ---------- v9.7.1 Unified Permission（单一决策点 permissions.ts） ----------
            // 原 agentMode 执行模式 + permissionLevel 权限级别两把手已合并为统一权限阶梯，
            // 与逐工具策略（deny/ask）取更严者胜 —— 决策只在这里做一次。
            // v1.22.0（生产实测摩擦点）：api_request 的 GET/HEAD 是纯读（无 body、
            // 无鉴权头 —— 工具规格本身不支持），在 Standard / Read-Only 模式下
            // 不再弹审批墙。POST 保持 ask。
            // v1.24.0（P0 安全根修）：旧实现用 `method !== 'POST'` 判「只读」，
            // 把 PUT/PATCH/DELETE 等有副作用的动词也放进了免审批通道 —— 现在只认
            // GET/HEAD 为读，其余动词一律走逐工具策略（api_request 默认 ask）。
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
            // v1.24.0 (PHASE 5)：beforeToolCall 决策钩子 —— 唯一有执行力的钩子点，
            // 且方向只能更严：可以把「已放行」的调用改为拒绝（声明式策略），但
            // 绝不可能把被权限层拒绝的调用放行（payload 里只有 run/approve，
            // block 分支早已返回）。拒绝与权限拒绝同一诚实口径：占位结果 + 计数。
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
            // ---------- v9.5.1 Stage 07 Permission Check：真实权限校验（ask → 通知中心审批） ----------
            if (decision.action === 'approve') {
              const permissionStageId = emitStage('permission_check', name)
              setAgentPhase(sessionId, 'waiting', { tool: name })
              // v1.24.0 (PHASE 5)：审批请求钩子（观测性 —— 不代替也不越过审批）
              void runtimeHooks.emitHook('onApprovalRequired', { sessionId, tool: name }, { signal: controller.signal })
              // v1.22.0（生产实测 #1 摩擦点修复）：审批不再只活在铃铛通知里 ——
              // (1) body 用与时间线同一的人类动作标签（旧实现所有审批都写死
              //     「declares the web search tool」，批 api_request 也这么写 —— 张冠李戴）；
              // (2) 携带 sessionId 上下文 → 时间线行内直接出现 Approve / Deny 按钮。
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
              // v1.6.0（根修 M2）：停止即真实取消 —— 迟到的「批准」不再把已停止
              // 的运行复活到执行门内；中止的调用按取消路径回执配对结果。
              if (controller.signal.aborted) {
                settleStage(permissionStageId, 'failed', 'cancelled')
                pairResult('Cancelled: the run was stopped before this tool could execute.')
                return
              }
              // v1.24.0（P0 根修：批准后、执行前的权限重校验）—— 审批等待窗口内
              // 权限模式或逐工具策略可能变化（用户切到 Read Only / 在集成中心禁用
              // 了该工具）。批准只授权「当时被要求的这一次调用」，绝不能让窗口内
              // 变为 block 的操作复活；approve/run 维持已获的批准继续执行（同一次
              // 调用不重复弹审批）。
              // v1.49.0（P2）：批准后重校验与执行门同一签名（origin 显式传入）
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
            // ---------- v9.5.1 Stage 08 Tool Execution：真实工具执行 ----------
            // v9.6.2 事件顺序修正：阶段事件先于步骤卡写入 —— 时间线里 Tool Execution
            // 阶段行在前、工具卡作为其执行细节紧随其后（工具不再是阶段的父容器）。
            execStageId = emitStage('tool_execution', name)
            stopStageHeartbeat = startStageHeartbeat(execStageId, name)
            // v1.20.0 执行登记（发现 vs 执行分析的单一真源）：只有真正获得执行权的
            // 调用才入列 —— 被拒/未执行的调用绝不计入（「可用 ≠ 成功」同一诚实口径）
            executedTools.push(name)
            if (isArtifactTool(name)) {
              fileWriteAttempts += 1
            }
            // v1.0.7：工具步骤卡带上引擎轮号（与所属 tool_execution 阶段同轮）
            reply = { ...reply, blocks: [...reply.blocks, { ...step, round: engineRound }] }
            flush()
            bumpAgentSteps(sessionId, name)
            const toolContext: ToolContext = {
              provider: providerContext,
              signal: controller.signal,
              projectFiles: () => collectProjectFiles(sessionId),
              workspaceSessionId: sessionId,
              model: requestModel,
              // v9.7.0：compact_context 工具的真实压缩入口（引擎把 trail 操作权交给工具）
              compactTrail: () => {
                // v1.24.1：未编目回落 131072 + 溢出收缩档位（与引擎阈值同源同档）
                const contextLength = Math.floor(
                  (getModelInfoIn(snapshotProviderRecord, model)?.contextLength ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) *
                    contextWindowScale
                )
                // v1.1.0：compact_context 工具与引擎阈值同源（0.22，去 131072 硬顶）
                const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
                const compacted = compactAgentTrail(agentTrail, budget)
                if (compacted.compacted) {
                  resetTrail(compacted.trail)
                }
                return { compacted: compacted.compacted, summary: compacted.summary }
              },
            }
            // v1.18.0: زمن تنفيذ الأداة يبدأ هنا — بعد المزلّمات والصلاحيات والموافقة،
            // لا يشمل انتظار المستخدم (قياس صادق لمدة التنفيذ فقط)
            const execStartedAt = Date.now()
            let result: import('../../agent/tools.js').ToolExecuteResult & {
              fileBlocks?: { name: string; language: string; content: string }[]
            }
            // v1.49.0：image_generate 的占位画布回填键（预置画布时写入；声明在
            // 执行器作用域顶端 —— 成功回填与失败撤下都在同一个工具调用作用域里）
            let imageToolRef: string | null = null
            if (name === 'delegate_task' || name === 'agent_delegate') {
              // ---------- v9.6 Multi-Agent：派出子智能体（独立上下文 + 受限工具 + 步数预算） ----------
              // v9.7.0：delegation 阶段事件同步时间线（真实委派才出现）
              const delegationStageId = emitStage('delegation', `${String(input.role ?? '').slice(0, 24)}: ${String(input.goal ?? '').slice(0, 50)}`)
              const delegation = parseDelegateInput(input)
              // v1.23.0 (hierarchy.ts · سجل التفويض الحقيقي — لا رسم مُصطنع):
              // القرار من الشجرة الفعلية للجلسة (عمق القائد 0) والميزانية من
              // الخطوات المتبقية الفعلية للقائد (nصف المتبقي — نفس سياسة taskGraph).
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
                // v1.23.0: الرفض من السياسة الموحدة (عمق/أوراق/ميزانية) — صادق ومحدد
                settleStage(delegationStageId, 'failed', `delegation policy: ${hierarchyVerdict.reason}`)
                result = {
                  ok: false,
                  summary: 'Delegation rejected by hierarchy policy',
                  output: `Delegation denied by the session hierarchy policy (${hierarchyVerdict.reason}). Do not retry the same delegation; complete the work yourself or split it differently within the allowed depth (2) and leaf budget.`,
                  reason: 'aborted',
                }
              } else {
                // v9.7.1：子智能体拿「全量可用工具集」而不是本轮窄声明 ——
                // 此前继承父级按步声明的窄集（如仅元工具），子智能体无 write_file 可调，
                // 只能口头「描述」交付（E2E 实测缺陷）。全量集仍按子智能体白名单收窄，
                // 且统一权限在声明层同步生效（Read Only 下子智能体同样拿不到写入工具）。
                // v1.23.0（深度2变成真的）：深度 1 的代理保留 delegate_task
                //（其循环内部经 beginDelegation 政策拦截执行），只剥掉本轮别名。
                const subagentTools = buildAgentTools((tool) => {
                  const policy = getToolPolicy(tool)
                  // v1.49.0（P2）：与执行门同一签名（origin 显式传入）
                  const unified = resolvePermission(tool, policy, 'builtin')
                  return unified.action === 'block'
                    ? { enabled: false, permission: policy.permission }
                    : { enabled: policy.enabled, permission: policy.permission }
                }, toolAvailability).filter((spec) => {
                  const specName = (spec as { function?: { name?: string } }).function?.name
                  // v1.23.0：深度 1 的代理声明 delegate_task 本尊（能力=声明一致）；
                  // 只剥掉相反的别名（delegate_task 调用轮剥 agent_delegate，反之亦然）
                  if (
                    (specName === 'delegate_task' || specName === 'agent_delegate') &&
                    specName !== name
                  ) {
                    return false
                  }
                  return true
                })
                // ---------- v9.7.2 子智能体实时进度 + 单独取消 + 失败自动重试 ----------
                // 步骤卡的 subSteps 由 onProgress 直播写入；用户可通过注册表
                // 单独取消该子智能体（不动整个会话）；非用户取消的失败自动重试一次。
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
                      // 从末尾找最近的同名 running 项落定；找不到就追加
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
                // v1.2.5（用户规格 · 资源回收保证）：运行与重试围进 try/finally ——
                // 旧实现只在正常路径清理（removeEventListener + releaseSubagentRun），
                // runSubagent 或进度回写一旦意外抛错，注册表就留下「幽灵子智能体」
                //（委派步骤卡的取消按钮永远挂着）+ 会话信号上的监听器泄漏。
                // 现在无论成功 / 失败 / 意外抛错，两份资源都保证归还。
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
                  // 失败自动重试（一次）：仅限非用户取消的失败（网络/服务商错误）
                  if (
                    !subagentResult.ok &&
                    subagentResult.reason !== 'user_cancelled' &&
                    !controller.signal.aborted &&
                    !runController.signal.aborted
                  ) {
                    emitSubagentProgress({ type: 'step_start', tool: 'retry', label: 'auto-retry after failure' })
                    // v1.1.0 修复：重试调用漏传 runSignal —— 重试期间的单独取消按钮
                    // 归返失效（只有整会话停止有效）。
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
                // v1.23.0：真实的结算 — 深度/状态/实际写入的文件进入会话账本
                //（冲突检测与 Agent Evolution 都从这个账本读）
                settleStage(
                  delegationStageId,
                  subagentResult.ok ? 'done' : 'failed',
                  `depth 1 · ${subagentResult.steps} steps · ${subagentResult.toolsUsed.length} tools`
                )
                {
                  // v1.24.0：单一导入 —— 旧代码把 detectFileConflicts 导入两次并
                  // 用 `void detectFileConflicts` 压制未用告警（死味道）；现统一
                  // 一次导入、同一绑定直接使用。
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
                  // v1.23.0（Agent Evolution · دليل حقيقي من مسار التنفيذ الفعلي）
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
                    // توثيق التطور لا يعطل التنفيذ
                  }
                }
                result = subagentResult
                // 子智能体交付的文件 → 文件追踪 + 交付面板（仅新文件落 isDelivery 块；
                // v1.0.3：已有文件的改写不再贴完整代码墙 —— 面板/Files 里看，步骤卡有 diff）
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
              // ---------- v1.2.4 故障隔离 + 插件同围栏（用户规格） ----------
              // 1) 插件工具与内置工具走同一个超时围栏（executeHardenedPlugin）——
              //    旧实现插件路径无围栏，挂死的外部调用能无限卡住循环；
              // 2) 执行崩溃（含取消引发的 AbortError）按诚实失败结果落定 ——
              //    旧实现：并行批被 allSettled 静默吞掉 → trail 悬空 → 下一轮请求被
              //    严格服务商 400 拒绝；顺序批直接拖垮整轮。现在单个工具的任何崩溃
              //    都不会击穿其余工具或循环，配对回执永远完整。
              // v1.49.0（用户命令 «ضيف انميشين خلايه في تبع و هوا يعمل في صوره حسنها»）：
              // image_generate 执行前先落「生成中」占位画布 —— 微光动画立即上屏
              //（ChatGPT Images 同感）；完成/失败按 toolRef 原位定位，并行批
              //（GIF 帧 4-8 张并发）每张画布有自己的键，绝不串位。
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
              // v1.49.0：失败/取消 → 占位画布如实撤下（活动行有真实的失败态），
              // 绝不留下一个永远转圈的画布。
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
            // v1.18.0 التوصيل الحي (2/5 · tool): نتيجة الأداة الحقيقية (ok + زمن التنفيذ الفعلي)
            // — الرفض قبل التنفيذ (صلاحيات/تحقق/إلغاء) لا يمر من هنا أبدًا
            cognitiveBus.publish(toolDoneEvent(name, result.ok, Date.now() - execStartedAt, sessionId))
            // v1.18.1：连续失败护栏更新（真实执行的结果才算；并发批按到达顺序近似计数）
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
                      // v1.21.0（Part 9 状态语义根修）：工具业务失败 ≠ 用户中止 ——
                      // 旧 fail() 默认 reason='aborted'，把「File not found」这类
                      // 普通失败写成 aborted → 时间线把失败渲染成「已取消」。
                      // 现在：真·中止（controller 已 abort）保留 aborted；
                      // user_cancelled 保留；其余（含 aborted 默认值）一律落
                      // 诚实的 'failed' —— 失败就是失败，绝不再冒充取消。
                      status: result.ok
                        ? 'done'
                        : result.reason && result.reason !== 'aborted'
                          ? result.reason
                          : controller.signal.aborted
                            ? ('aborted' as const)
                            : ('failed' as const),
                      endedAt: Date.now(),
                      // v1.0.3：edit_file / apply_patch 的结果详情放宽到 2400 字符 ——
                      // 步骤卡里的真实 Diff（增删行 + 上下文）需要比普通工具更多的展示空间
                      result: {
                        summary: result.summary,
                        detail: result.output.slice(
                          0,
                          name === 'edit_file' || name === 'apply_patch' ? 2400 : 500
                        ),
                        // v1.14.0（用户命令：工作时间线里要有全部代码）：write_file /
                        // web_download 交付文件的真实内容预览进步骤卡（截断如实标注；
                        // 完整内容在交付卡 / Files 面板不缩水）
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
            // ---------- v9.5.1 Stage 09 Observation：读取工具的真实结果 ----------
            if (result.ok) {
              settleStage(emitStage('observation', result.summary.slice(0, 80)), 'done')
            }
            // ---------- v9.5.1 Stage 10 Evaluation：结果有效性校验（有响应 ≠ 成功） ----------
            let evaluationIssues: string[] | null = null
            if (result.ok && !result.authRequest) {
              const evaluation = validateToolResult(name, input, result)
              settleStage(
                emitStage('evaluation', evaluation.ok ? 'output valid' : evaluation.issues[0]),
                evaluation.ok ? 'done' : 'failed',
                evaluation.ok ? undefined : evaluation.issues.join('; ')
              )
              if (!evaluation.ok) {
                // 校验问题回传模型（自我纠正），而不是当成功吞掉
                evaluationIssues = evaluation.issues
              }
            }
            // 插件未连接：如实在聊天里展示「连接 {App}」授权请求卡片（绝不假装成功）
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
            // write_file / edit_file / web_download 交付：v1.0.3 文件追踪 + 新文件交付块。
            // isDelivery 块（交付卡数据源 / 验证 / 去重）只给「新建」文件 —— 修改既有文件的
            // 内容不再整段进聊天（用户实测反馈的代码墙）；改动的真实面貌在步骤卡 diff 里，
            // 最新内容在 Files 面板 / 交付卡里点击即看。
            if (result.ok && result.fileBlock) {
              filesDelivered += 1
              deliveredFileBlocks.push(result.fileBlock)
              // ---------- v1.20.0 工件核验（用户规格 Phase 4）：写入成功 ≠ 已核验 ----------
              // 状态机区分：intended → attempted → written → VERIFIED → delivered。
              // 工作区可用时读回真实内容；空/缺失 = 核验失败，如实注入验证问题
              // （回传模型 + 真实 verification 阶段行），绝不把未核验的写入报成已交付。
              // 工作区不可用（仅交付面板）：核验通道诚实未知（执行器已如实注明），
              // 不注入假问题也不谎称已核验；核验通道自身故障同样保持未知。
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
              // ---------- v1.22.0（用户投诉 #6 根修）：Live Project 预览实时同步 ----------
              // 旧缺陷：预览面板持有「交付时刻」的文件快照 —— 智能体随后写入/修改
              // 工作区文件时，已打开的预览永远不更新（用户投诉「生成的文件不出现/不
              // 完整」）。现在：每次真实落盘核验成功，把该文件（真实盘上内容）同步进
              // 打开的 Live Project 并刷新 iframe —— 预览与磁盘实时一致。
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
                  // (1) Live Project 多文件预览：实时替换该文件 + 刷新 iframe
                  const { syncLiveProjectFile } = await import('../../preview/webProjectState.js')
                  syncLiveProjectFile(sessionId, {
                    name: result.fileBlock!.name,
                    language: result.fileBlock!.language,
                    content: liveContent,
                  })
                  // (2) v1.22.0 Canvas 画布（FilesPanel 眼睛打开的 tracker 画布）：
                  // 真实落盘内容追加为新版本并自动切换 —— 画布不再冻结在打开时刻
                  // （用户投诉 #2/#6：「改了但预览/代码没变」的直接来源）。
                  // v1.57.0（用户命令 «preview يعني هو مش ريال تايم بيور» — 实时预览根修）：
                  // 智能体真实落盘的网页文件（html/svg）→ 画布自动打开，用户从第一笔
                  // 写入就实时看着页面生长 —— 不再等到 preview_run（18s+ 静默）才见
                  // 「Preview ready」。语义与 Live Canvas 一致：用户手动打开的其它画布
                  // 不被打扰；同一画布后续写入继续走 syncArtifactFileVersion（尊重草稿）。
                  const artifactsState = await import('../../../components/artifacts/artifactsPanelState.js')
                  const lowerName = result.fileBlock!.name.toLowerCase()
                  // v1.58.0（用户命令 «اعمل ملف md … يفتح preview»）：markdown 交付
                  // 与 html/svg 同一实时预览待遇 —— 画布直接渲染成品文档（应用内
                  // Markdown 渲染器），不再只给 code 视图。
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
            // v9.7.0：内联图片结果（image_* / gif_* 工具）→ 真实图片卡（可打开/下载，GIF 内联播放）
            if (result.ok && result.imageBlocks && result.imageBlocks.length > 0) {
              imagesGenerated += result.imageBlocks.length
              const now = Date.now()
              for (const block of result.imageBlocks.slice(0, 12)) {
                // v1.49.0：第一张优先原位回填 image_generate 的占位画布（按 toolRef）
                // —— 生成动画无缝收尾成图；其余（GIF 帧）照旧追加。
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
              // v1.49.0：成功但没有回填到占位（结果缺 imageBlocks 的守门）—— 占位不残留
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
            // v9.6 统一结果契约：结构化头部 + 原文回传（模型可解析 status/metadata）
            const unified = toUnifiedResult(result, {
              tool: name,
              callId: call.id,
              // v1.55.0（عقد v2）：زمن التنفيذ الحقيقي يدخل المظروف الموحّد
              durationMs: Date.now() - execStartedAt,
              origin: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
              issues: evaluationIssues ?? undefined,
            })
            let trailContent = capToolOutput(name, serializeForModel(unified))
            if (!result.ok) {
              // v1.25.0 (استقلالية — بديل عند الفشل): أداة فاشلة لا تترك النموذج
              // يدور على نفس الباب — تلميح بدائل حقيقية من خريطة TOOL_FALLBACKS.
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
            // v1.0.9：上报使用（本会话下一轮声明集保持该工具 —— 单调增长，模型不会「失手」）
            noteToolUsage(name, sessionId)
            // v1.18.2（Phase 13）：真实执行结果进入观测窗口（toolMetrics 此前零消费方）
            toolMetrics.record({
              tool: name,
              ok: result.ok,
              ms: Date.now() - execStartedAt,
              cancelled: !result.ok && (result.reason === 'user_cancelled' || controller.signal.aborted),
              at: Date.now(),
            })
            // v1.24.0 (PHASE 5)：afterToolCall 观测钩子 —— 真实结果（ok/时延/来源），
            // 只观察，无法把失败改成成功（载荷不可变，结果已配对落定）
            void runtimeHooks.emitHook('afterToolCall', {
              sessionId,
              tool: name,
              ok: result.ok,
              ms: Date.now() - execStartedAt,
              source: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
            })
            // ---------- v9.5.1 Execution Checkpoint：每个工具结果落定即存现场（可恢复） ----------
            // v1.0.9：running 中间落点防抖（≤每 2.5s 一次；终态仍即时落盘）——
            // 旧实现每步同步全量序列化 localStorage，长任务主线程肉眼可见地卡顿。
            toolHistory.push({
              tool: name,
              argsSummary: summarizeArgs(input),
              ok: result.ok,
              summary: result.summary.slice(0, 120),
              at: Date.now(),
            })
            saveLoopCheckpoint('running', undefined, agentTrail)
            } catch (error) {
              // ---------- v1.2.5（用户规格 · 故障隔离收口）：信封级兑底 ----------
              // 能走到这里说明信封内某层（执行后处理 / 交付登记 / 检查点 / 评估）
              // 意外抛错且尚未回执配对结果 —— 按真实错误文本落定为诚实失败结果，
              // 并把已开启的 Tool Execution 阶段如实落定。绝不外抛击穿批次。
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
          // ---------- v9.6 并行调度：安全（只读）工具同批并行；写入/审批/子智能体按序 ----------
          const remainingBudget = AGENT_MAX_STEPS - agentSteps
          // v1.6.0：剩余预算恒 ≥ 1（agentSteps < AGENT_MAX_STEPS 已在上方分支保证），旧写的 else「[]」分支不可达
          const batch = toolCalls.slice(0, Math.max(1, remainingBudget))
          // v1.1.0 根因修复（协议配对完整性）：超出步数预算的调用此前被直接丢弃 ——
          // assistant(tool_calls) 已进 trail 而配对的 tool 结果缺失 → 下一轮请求
          // 被严格服务商 400 拒绝（整轮重试）。现在为每个被裁掉的调用回执
          // 「not executed: budget exhausted」占位结果，配对完整、模型知情。
          const droppedCalls = toolCalls.slice(batch.length)
          if (droppedCalls.length > 0) {
            // v1.6.0（根修 M1）：已被循环守卫回执过的调用（blockedRepeatCalls）跳过 ——
            // 旧实现对「第 4 次重复 ∩ 超出预算」的调用回执两条同 id 的 tool 结果，
            // 严格服务商对重复 tool_call_id 直接 400。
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
          // v1.18.4.1 (PHASE C تكامل): زمن تسليم الأدوات (طلب الموديل → اكتمال الدفعة) يُقاس حقيقةً
          streamTracker.noteToolCallStart()
          const parallelBatch: AgentToolCall[] = []
          // v1.0.7 机组并行批：同轮的 delegate_task 调用（并发上限 MAX_PARALLEL_SUBAGENTS）
          const delegationBatch: AgentToolCall[] = []
          const sequentialBatch: AgentToolCall[] = []
          for (const call of batch) {
            const name = call.name as AgentToolName
            // v1.24.0（PHASE 4）：批次分类与执行门同源 —— 插件走能力分级策略，
            // 非 run 决策（ask/unknown）一律进串行批，绝不并行旁路审批。
            // v1.49.0（P2）：与执行门同一签名 —— origin 显式传入（v1.49.0 起
            // origin 决定 MCP/硬地板审批，分类决策必须与门完全一致）。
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
            // v9.7.1：统一权限决策点（替代原 agentMode + permissionLevel 双读）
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
              // v1.0.7：同轮多个 delegate_task 真正并行（工具说明与队长提示词都承诺
              // 「同轮多派 = 并行机组」；旧实现把它们全部按进串行批 —— 承诺与行为不一致）。
              // 注册表 / 步骤卡 / subSteps 均按 step.id 隔离，并行互不干扰；超上限的排回串行。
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
          // 并行批（allSettled：单个异常不拖垮整批）；写入批保持声明顺序
          await Promise.allSettled(parallelBatch.map((call) => executeToolCall(call)))
          // v1.0.7：机组并行批（多个子智能体同时开跑；失败重试在各自路径内已有）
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
              // v1.23.0（协调）：该代理实际写过的文件 — 从真实账本读取（settleDelegation
              // 已在 executeToolCall 路径内记录 fileBlocks；这里读 ledger 最近一次）
              const { inspectDelegationLedger } = await import('../../agent/hierarchy.js')
              const written = inspectDelegationLedger(sessionId)
                .filter((node) => node.role === role && node.filesWritten.length > 0)
                .flatMap((node) => node.filesWritten)
              delegationBatchFiles.push({ role, files: [...new Set(written)] })
            })
          )
          // v1.23.0（协调 · 冲突检测）：同轮两个代理写了同一文件 → 队长被如实告知，
          // 必须核对最终内容（最后的写入在交付面板胜出 — 但判断是队长的责任）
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
            // v1.23.0（验证）：代理交付了文件 → 强制队长核实，不把声称当证明
            const delegatedFilesNow = deliveredFileBlocks.length
            if (delegatedFilesNow > 0 && isAgentSession) {
              pushTrail({
                role: 'user',
                content: `VERIFICATION NOTE (engine): subagents delivered ${delegatedFilesNow} file(s) this session. Before presenting the result: (1) verify the key files actually exist and contain what was claimed (read_project_file / list_project_files); (2) run the strongest available check (preview_run for web projects, run_tests for code); (3) never present a subagent's claim as verified without your own tool result.`,
              })
            }
          }
          for (const call of sequentialBatch) {
            // v1.2.5（用户规格 · 配对完整性收口）：取消不再跳过 ——
            // executeToolCall 的取消路径本身就会回执配对的「已取消」结果
            //（v1.2.4 加在函数入口的那条配对回执）。旧实现的 break 让剩余
            // 顺序调用连 cancel 回执都拿不到 —— trail 悬空到检查点才被
            // sanitize 补占位（恢复语义降级为「无结果的被打断」）。现在每个
            // 调用都拿到真实配对回执；已取消时 executeToolCall 立即返回，开销为零。
            await executeToolCall(call)
          }
          // v1.7.0 状态诚实性：工具批已结束 —— 立即清除相位机里残留的
          // 「正在执行 · {tool}」（bumpAgentSteps 只增不清）。不清的话，
          // 在「工具完成 → 下一轮请求发出」的间隙里，实时状态行会谎称
          // 上一把工具还在执行；现在如实回到 working（无工具名），
          // 状态行显示「Continuing after the last step」。
          setAgentPhase(sessionId, 'working')
          streamTracker.noteToolCallEnd()
        }
        // 智能体交付去重：已通过 write_file / edit_file / web_download 交付的文件，正文渲染器
        // 会自动展示完整代码块；模型正文里粘贴的同一份内容（空白归一后一致）是纯重复 → 移除
        // 这一份。模型主动展示的其他代码块（节选/片段）一律保留 —— 代码在聊天里永远可见。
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
        // v9.5.1 修复：循环内因 abort 退出（流被中止但读取器优雅结束、不抛异常）时，
        // 必须按 stopped 落定 —— 否则用户停止的任务被标成 done，检查点与 Resume 都不会出现。
        // v9.7.0 Completion 阶段：任务真实落定（done / stopped）时出现 —— 有过工具执行的
        // 智能体轮次才发（普通单轮对话不伪造执行时间线）
        if (toolsEnabled && agentSteps > 0 && !controller.signal.aborted) {
          // v1.20.1（用户规格 3/4）：完成行如实并入独立验证结论 —— 验证未通过的
          // 交付绝不显示为干净的「Done」（真相：N 项验证问题）。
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
          // v9.7.3 Memory Evolution：非平凡任务且代理本轮没有主动沉淀（memory_save /
          // skill_save）→ 引擎存一条诚实任务档案（做过什么、交付了什么、自检结论），
          // 未来会话可回忆「上次怎么做成的」；绝不伪造教训，只记事实。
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
        // ---------- v1.20.1（用户规格 Phase 5B · 空响应如实呈现）----------
        // 旧缺陷（生产实测截图：发送 "هلا" 后只剩孤零零的加载行 + 大片空白）：
        // 服务商在零正文的情况下「正常收尾」—— 仅 usage 帧 / 空 content 增量 /
        // Thinking OFF 时 reasoning-only 的混合推理模型 —— 回复落成 done 且零内容块，
        // describeReply 返回 null、view.answer 为 null → 界面什么都不画（不可见的失败）。
        // 现在：done 且无任何可渲染内容 → 如实落成 error（empty_response · 可重试），
        // 用户看到诚实的失败说明与重试入口，绝不渲染无解释的空白回复。
        // 合法空正文保留：refusal（协议要求丢弃正文，模板照常展示）、用户主动停止
        // （stopped）、图像/交付/工具时间线等实质内容（hasRenderableContent 判定）。
        if (
          !controller.signal.aborted &&
          reply.stopReason !== 'refusal' &&
          !hasRenderableContent(reply)
        ) {
          // v1.48.4：空响应透明重试（一次）—— 首次空收尾自动重发，不打扰用户；
          // 仅在未收到任何可渲染内容时安全（与断网重发同一安全门），已停止则不重试。
          if (emptyResponseRetries < 1) {
            emptyResponseRetries += 1
            settleStage(
              emitStage('error_recovery', 'provider returned an empty answer → retrying once'),
              'done'
            )
            // 丢弃上一轮失败尝试的思考/正文块（时间线块保留），回复回到干净流前态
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
        // v1.57.0：看门狗中止 ≠ 用户停止 —— 真僵死落「可重试的超时错误」而非 stopped，
        // 用户拿到诚实说明与一键重试，而不是无声的“已停止”。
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
        // ---------- v1.22.0：聊天能力回执（正面）——真实成功也是证据 ----------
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
        // v1.57.0：看门狗中止 ≠ 用户停止 —— 同一诚实口径（可重试的超时错误）。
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
        // ---------- v1.22.1：服务商内容风控拒绝（生产实测「高风险墙」根修） ----------
        // MiMo 等服务商的内容风控对无害请求也会回「请求因被视为高风险而被拒绝」。
        // 旧行为：原文（中文）原样摔给用户、无解释、无出路，用户反复重试撞同一堵墙。
        // 现在：优先于一切重试分支 —— (1) 时间线落一条诚实阶段行（不是 Gemo/网络的错）；
        // (2) 绝不自动重试（同内容重发只会再撞一次）；(3) 绝不记录 chat.completion
        // 负面回执（内容判定 ≠ 模型能力，无无害请求被拦就禁用模型七天）；
        // (4) 回复落 error 并携带本地化提示 + 原始报文（describe 层呈现）。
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
        // ---------- v1.48.4 Session Token Recovery（401 根修 · 透明自愈） ----------
        // v1.48.5（用户命令 «خطأ مفتاح Mimo لا يعني أن جلسة المستخدم انتهت»）：
        // 触发条件收紧为唯一真源 —— error.serverType === 'auth_session'（Worker
        // 自己的 Firebase 鉴权拒绝）。v1.48.4 的旧条件把「Gemo Cloud 上的任何 401」
        // 都当会话问题：上游 MiMo Key 失效时 Worker 透传的 401（provider_auth）
        // 也触发了本分支 —— 用户被推进「刷新身份 → 重发 → 再 401」的死循环，最后
        // 落下「会话无法验证」的假话。现在：provider_* 类 401 属于上游服务商问题，
        // 永远不走会话恢复，直接按服务商错误如实呈现（describe 层同帧修复）。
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
          // 重建 Gemo Cloud 上下文注入新 token（fallbackContext 覆盖 requestContext）
          if ((fallbackContext ?? requestContext).id === GEMO_CLOUD_PROVIDER_ID) {
            fallbackContext = getProviderContext(snapshotProviderRecord)
          }
          settleStage(recoveryId, 'done', 'identity refreshed — resending')
          // 会话恢复重发不消耗常规重试预算（for 的 continue 会 +1，先 -1 抵消）
          attempt -= 1
          continue
        }
        // ---------- v9.5.1 Rate Limit Recovery（Stage 11 Error Recovery） ----------
        // 429 / 限流 / 服务繁忙：读 Retry-After → 指数退避+抖动 → 有限重试；
        // 可选备用 provider（用户明确允许才切换，绝不静默）；配额耗尽不重试。
        if (
          engineSettings.autoRetryRateLimit &&
          !receivedContent &&
          isRecoverableRateLimit(error) &&
          error instanceof ApiError
        ) {
          // 备用 provider 优先：仅当用户允许、尚未切换过、且存在已配置的候选
          // v1.1.0：候选选取走 recovery.ts 的单一实现（旧代码在 store 里内联复制
          // 了一份，两处口径已经开始漂移）；allowProviderFallback 门在其内部统一判定。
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
            const info = readRateLimitInfo(error)
            const delay = computeBackoff(rateLimitRetries, error.retryAfterMs ?? info.retryAfterMs)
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
            // 限流重试不消耗常规重试预算（for 的 continue 会 +1，先 -1 抵消）
            attempt -= 1
            continue
          }
          settleStage(
            emitStage('error_recovery', 'rate limit retries exhausted'),
            'failed'
          )
        }
        // ---------- v9.7.5 Network Reconnect（断网重连 · 未收到内容才重发） ----------
        // Network Error / 流中断：先等浏览器恢复在线（离线感知），再指数退避重发；
        // 已收到正文（receivedContent）时绝不自动重发 —— 避免内容重复，交回手动重试。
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
            // 离线时先等网络恢复（封顶 15s），再走退避等待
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
            // 断网重连不消耗常规重试预算（for 的 continue 会 +1，先 -1 抵消）
            attempt -= 1
            continue
          }
          settleStage(
            emitStage('error_recovery', `reconnect retries exhausted (${engineSettings.networkMaxRetries})`),
            'failed'
          )
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        // v9.6.1：动态重试 —— 30 秒窗口内持续退避重试（不再固定 2 次）。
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
        // v1.24.1（根修：窗口溢出 ≠ 任务死亡）—— 必须先于 tools-strip 分支判定：
        // 溢出报文里偶有 "tool/function" 字样，宽匹配的工具分支会把它误判成
        // 「服务商不支持工具」→ 无谓剥掉全部工具声明。溢出语义更具体，先判。
        // 服务商回 context-length 类 400（历史 + trail 超出真实窗口）—— 旧实现
        // 直接落错，长会话 / 长任务在这里断头。现在按半折收缩窗口假设
        // （1 → 0.5 → 0.25，有界两档），重建请求（历史裁剪 + trail 压缩阈值同步
        // 收紧）后重发 —— 已完成的步骤（trail / 检查点）原样保留，任务从当前
        // 进度继续，绝不从头再来。门控：本轮尚未收到任何流内容（400 是请求级
        // 拒绝，流还没开始）。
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
          // attempt -= 1：重发不消耗常规重试预算（for 的 continue 会 +1，先 -1 抵消）
          attempt -= 1
          continue
        }
        // 服务端拒绝 tools 参数（模型 / 服务不支持函数调用）：去掉工具声明后重发一次，
        // 永不因为 Agent 声明断流；后续请求保持无工具。
        // v1.20.0（执行完整性）：收窄触发条件 —— duplicate-name 类 400 是声明层的
        // 已修复缺陷（v1.20.0 去重防线），绝不是「服务商不支持工具」；把它误判成
        // 后者会剥掉全部工具声明（旧生产链条：模型失去 write_file → 只能口头回答
        // → 假完成）。duplicate 类错误如实落错收尾（声明已去重，正常不再发生），
        // 绝不触发无工具重发。
        if (
          !receivedContent &&
          agentToolsOffered &&
          error instanceof ApiError &&
          error.status === 400 &&
          /tool|function/i.test(error.message) &&
          !/duplicate/i.test(error.message)
        ) {
          agentToolsOffered = false
          // v1.24.1（根修：拒绝工具 ≠ 抹掉工作）：旧实现 resetTrail([]) 一刀切清空
          // 整个 trail —— 模型失去本任务全部已完成步骤的结果，只能从零重做或口头
          // 假完成。trail 的 tool 消息在无工具请求里协议非法必须移除，但「已完成的
          // 工作」压缩成一份诚实的进度摘要（每轮一行、有界）重新注入 —— 模型从
          // 已完成处继续，绝不重头再来。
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
        // 服务端拒绝 reasoning_effort（模型不支持力度）：记录能力回执、
        // 去掉参数后自动重发一次，绝不因为档位选择断流。
        // v1.18.0: الشرط من القوة المُرسَلة فعليًا وحدها (agentEffort) — لا قراءة
        // خام للإعداد تعيد إرسال ما رفضه الخادم.
        if (!receivedContent && !effortRetried && (agentEffort !== undefined || sendReasoningOff) && isEffortRejected(error)) {
          effortRetried = true
          // 被拒的力度在重发前清掉，重试请求不再携带 reasoning_effort
          agentEffort = undefined
          // v1.22.0：显式 'none' 同样剥离（严格服务商不接受该值 → 退回服务端默认）
          sendReasoningOff = false
          markEffortUnsupported(requestContext.id, requestModel)
          notifySystem({ key: 'notificationEffortDisabled' }, null)
          settleStage(emitStage('error_recovery', 'reasoning_effort rejected → resending without it'), 'done')
          continue
        }
        // v1.42.0：严格服务商拒绝 max_tokens 参数（400 + 参数名）→
        // 剥离后自动重发一次 —— 上限缺失只是回到服务端默认，绝不因为参数断流。
        if (!receivedContent && !maxTokensRetried && isMaxTokensRejected(error)) {
          maxTokensRetried = true
          maxTokensStripped = true
          settleStage(emitStage('error_recovery', 'max_tokens rejected → resending without it'), 'done')
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          // v9.5.1：配额耗尽（quota_exceeded，重试无意义）给出明确本地化文案
          const quotaExceeded = /quota[_ ]?exceeded/i.test(error.message ?? '')
          // ---------- v1.22.0：聊天能力回执（生产实测根修） ----------
          // 模型级拒绝（400 + "Unsupported model" 等真实报文）→ 负面回执落注册表：
          // 选择器随后把该模型标为「服务商拒绝」，用户不再反复撞同一堵墙。
          // 限流 / 网络 / 配额 / 鉴权失败不是模型能力证据，绝不落。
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
            // v1.48.5（用户命令 «افصل أخطاء Mimo API عن أخطاء Firebase»）：
            // 只有 serverType === 'auth_session'（Worker 的 Firebase 鉴权拒绝）才落
            // 「会话过期」；上游服务商错误（provider_auth 等）如实保留服务商原文，
            // 绝不再把「MiMo Key 失效」包装成「会话无法验证」。v1.48.4 旧条件
            // （Gemo Cloud 上的任何 401）正是截图里假报错的根因。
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
  // ═══════════ PHASE 5/5 · الحفظ (Saving / Finalize) ═══════════
  // v1.57.0：拆解标识 —— 阶段收尾安全网 / 检查点 / 落盘 / 记忆提取 / 通知，全部
  // 在单一 finally 出口（每条退出路径只结算一次）。
  } finally {
    // v1.57.0：看门狗必须随回合结束停止 —— 挂着的 interval 会持有整个闭包
    //（reply / controller）直到 GC，且回合外的静默检查没有意义。
    globalThis.clearInterval(turnWatchdog)
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    // v1.46.0（用户命令 «لما يكتب كود … يظهر skeleton وبعد ما يكمل تظهر الصفحة»）：
    // 回合结束 → 立即结束 Live Project 构建态 —— 面板提交最终文档并揭幕，
    // 不等 1400ms 静默窗（正常完成路径零等待；中途停止也保证骨架不挂死）。
    finishLiveProjectBuild(sessionId)
    // v1.18.4.1 (PHASE C تكامل): إقفال قياس دورة البث في النافذة الصحية — النتيجة
    // الفعلية (done/error/cancelled) + الاستخدام النهائي إن وصل (أزمنة وعدّادات فقط).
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
    // v1.0.2 阶段收尾安全网：循环无论以何种路径退出（停止 / 报错 / break），
    // 仍处 active 的阶段一律按「被打断」落定 —— 绝不让时间线在历史消息里
    // 永远亮着“进行中”（实测截图里卡死的 Error Recovery 就是这类漏网）。
    // v1.57.0（用户命令 «يعلق ثم يقول Done» — 假完成根修）：active 阶段在收尾时
    // 的唯一真实语义 = 工作被打断，与回复终态无关 —— 旧实现 reply=done 时把
    // 没做完的阶段批量刷成 done（挂起后界面谎报「已完成」的直接根源）。正常
    // 完成路径的所有阶段都在循环内就地落定；能活到这里的 active 阶段就是
    // 没做完 —— 一律 failed + 如实标注（cancelled by user / interrupted）。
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
    // Agent Runtime 收尾：Deep Research 进度块按结果落定；phase/reason 写入状态机（化身与状态条消费）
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
    // ---------- v9.5.1 Task State Persistence：停止 / 出错保存可恢复现场；完成则清除 ----------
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
        // 完成即清除（含 Resume 后完成的运行 —— 现场已不再需要）
        clearCheckpoint(sessionId)
      }
    }
    // ---------- v9.5.1 Memory：成功回答后提取长期记忆（启发式，只取明确信号） ----------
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
      // ---------- v9.7.1 模型提取层（Mem0 模式）：小请求后台提取 0–3 条持久事实 ----------
      // 仅 OpenAI 兼容服务商；失败静默（启发式层已兜底），绝不阻塞会话。
      // v1.0.9 提取节奏（根因修复）：旧实现每条回复后必发一次提取请求 —— 闲聊会话
      // 为「记住用户叫什么」这类低价值事实自付双倍请求。现在：逢双数轮才提取，
      // 或用户消息明显长（≥240 字符，值得一次性抽取）时立即提取。
      const extractionContext = getProviderContext()
      const extractionModel = requestModel
      extractionTurnCounter += 1
      const extractionDue =
        extractionTurnCounter % 2 === 0 || userText.trim().length >= 240
      if (extractionDue && userText.trim().length >= 12) {
        void extractAndStoreMemories(extractionContext, extractionModel, userText, assistantText)
      }
    }
    // ---------- v1.17.0 Post-task Reflexion（Bounded Autonomy 唯一通道） ----------
    // 非平凡任务真实落定后，把「真实发生过的卡点」静默转成候选规则，进入
    // Memory Studio 供所有者采纳 —— 采纳前零行为改变；对话里绝不提及。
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
    // Plan Mode 执行器等待本回复结束
    const waiter = replyWaiters.get(reply.id)
    if (waiter) {
      replyWaiters.delete(reply.id)
      waiter(reply.status)
    }
    updateReply(sessionId, reply)
    // Feedback Studio：回答完成或出错时的轻提示音
    if (reply.status === 'done' || reply.status === 'stopped') {
      playSound('reply')
    } else if (reply.status === 'error') {
      playSound('error')
    }
    // 自动朗读（后台常读）：回复成功完成后自动播报正文（同一 API Key 的 TTS）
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
    // 用量洞察与通知中心：成功/停止记任务完成，出错记服务商错误
    if (reply.usage && (reply.status === 'done' || reply.status === 'stopped')) {
      // v1.18.4 (PHASE A): التسجيل يتبع لقطة الطلب — الإحصاءات تنسب لمزوّد/موديل
      // الطلب الحقيقيين (لا المزوّد النشط الحي).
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
    // v1.20.0 执行完整性：streaming 表项的所有权检查 —— 只摘除本控制器自己的条目。
    // 旧实现无条件按 sessionId 过滤：并行/接管的两个运行里，先结束的一方会把
    // 后跑一方的 Stop 按钮一起摘掉（Stop 与真实运行脱钩）。现在：表项仍属于
    // 本控制器才移除 —— 属于接管的运行则保持（它自己收尾时再摘）。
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
    // v1.56.0：回合结束 —— 脉搏归零（不在下一回合伪造上一次的时间）。
    if (get().streaming[sessionId] === undefined) {
      clearStreamPulse(sessionId)
    }
    // v1.22.0 Queued Sends：回合收尾（本控制器条目已摘除）时 flush 排队发送 ——
    // 只在本控制器仍拥有该会话时 flush（被接管的旧运行不触发，避免双发）。
    if (get().streaming[sessionId] === undefined) {
      dequeueQueuedSend(sessionId)
    }
    persist(sessionId)
    // v1.18.0 التوصيل الحي (5/5 · task): حالة التسوية النهائية الحقيقية للجولة
    // (done / stopped / error — نقطة خروج واحدة تغطي كل مسارات التسوية)
    if (reply.status === 'done' || reply.status === 'stopped' || reply.status === 'error') {
      cognitiveBus.publish(taskSettleEvent(sessionId, reply.status))
      // v1.24.0 (PHASE 5)：会话轮结束钩子（真实终态 —— done/stopped/error + 会话模式）
      void runtimeHooks.emitHook('onSessionEnd', {
        sessionId,
        mode: isAgentSession ? 'agent' : 'chat',
        status: reply.status === 'done' || reply.status === 'stopped' ? reply.status : 'error',
      })
    }
    // 项目上下文文件：本轮走了智能体引擎（agent 会话或 auto 会话的智能体轮次）自动重建
    // （目标 / 交付文件 / 决策 / 任务数 —— My Gemo 的 Project Familiarity 数据源）
    const settledSession = getSession(sessionId)
    if (
      settledSession &&
      isAgentSession &&
      (reply.status === 'done' || reply.status === 'stopped')
    ) {
      updateProjectContext(sessionId, settledSession)
    }
    // ---------- v1.48.1 Auto-Continue（用户命令 «إذا وصل الرد للحد الأقصى يستمر
    // النظام تلقائياً دون إعادة الكود من الصفر، ويُدمج الردان في الواجهة كأنهما رد واحد»）：
    // 输出触顶（stop_reason = max_tokens）→ 不再让用户手动点 Continue —— 延迟片刻后
    // 复用既有的前缀续写管线（streamReply + prefix：同一条回复、块追加、UI 无缝合并）
    // 自动接续。护栏（每一层都必要，缺一不发）：
    // - 只续 done + max_tokens + 有真实内容 + 允许作前缀（reply.prefix）的回复
    //   （canContinueReply 同时排除 refusal / 工具块 / 时间线块等不可续写形态）；
    // - 链深有界（MAX_AUTO_CONTINUE_ROUNDS）—— 防止长文档无限连环烧 token；
    // - 图像 / GIF / 3D / 计划 / 恢复等专用管线一律不自动续写；
    // - 用户已点停止（aborted）、会话已删除、已有新流接管 → 静默放弃。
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
        // 延迟窗口内用户发新消息 / 停止 / 删会话 → 让位，绝不与用户操作竞争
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
