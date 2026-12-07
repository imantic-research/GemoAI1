import { createId } from '../../../utils/id.js'
import { appendBranch, getVisibleMessages } from '../branches.js'
import { carryDraftFlags, clearSentDraft, getDraft, prepareDraftMessage, readStoredNewChatEngine } from '../drafts.js'
// v1.22.0：流式运行中的发送 → 排队（回合并入后自动发出）
import { enqueueQueuedSend, setQueuedSendFlusher } from './sendQueue.js'
import { pruneSentUploads, useUploads } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { playSound } from '../../sounds.js'
import { getCheckpoint, hasResumableCheckpoint } from '../../agent/checkpoints.js'
import { canContinueReply } from '../reply.js'
// v1.18.4 Resume Integrity: استعادة المزوّد/الموديل/التفكير الأصليين من Checkpoint
import {
  deriveSnapshotFromMessage,
  isCheckpointResumableWithSnapshot,
  snapshotFromCheckpoint,
} from '../requestSnapshot.js'
import { toSessionSummary, type AssistantMessage, type Session, type UserMessage } from '../types.js'
import {
  createReply,
  deletingSessions,
  get,
  getModel,
  getSession,
  getStreamController,
  pendingFiles,
  persist,
  set,
  touchSession,
  updateReply,
  updateSession,
} from './core.js'
import { streamReply } from './stream.js'
import { THREE_D_TOKEN } from '../threeD.js'
// v1.19.0 (توصيل background.ts): @background يمرر المهمة لطابور المهام الخلفية
import { getEngineSettings } from '../../agent/engineSettings.js'
import { startBackgroundTask } from '../../agent/backgroundRunner.js'
import { showToast } from '../../../components/base/toastState.js'
import { ensureSignedIn } from '../../auth/store.js'
import { cloudChannelActive } from '../../providers/store.js'
/**
 * 注入一条用户消息并生成回答（Plan Mode 执行步骤用；不经草稿）。
 * 返回新建回复的 id；无法发送时返回 null。skipPlan：计划执行步骤 —— 不再重复规划。
 */
export const sendPlainMessage = (
  sessionId: string,
  content: string,
  options?: { skipPlan?: boolean }
): string | null => {
  if (get().importingHistory || !get().ready) {
    return null
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId) || deletingSessions.has(sessionId)) {
    return null
  }
  const text = content.trim()
  if (!text) {
    return null
  }
  const history = getVisibleMessages(session)
  const now = Date.now()
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: [],
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (current) => ({
    ...appendBranch(current, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question, skipPlan: options?.skipPlan === true })
  return reply.id
}

/**
 * v1.6.0：显式新建会话并发送一条不经草稿的消息（任务队列等自动化路径专用）。
 * 与 sendMessage 的建会话逻辑同构，但绝不读写用户草稿 —— 排队任务在后台
 * 开新会话时不得覆盖用户正在输入的内容。返回 sessionId + replyId 供等待。
 */
export const sendPlainMessageToNewSession = (
  content: string,
  options?: { skipPlan?: boolean }
): { sessionId: string; replyId: string } | null => {
  if (get().importingHistory || !get().ready) {
    return null
  }
  const text = content.trim()
  if (!text) {
    return null
  }
  const now = Date.now()
  const session: Session = {
    id: createId(),
    title: '',
    createdAt: now,
    updatedAt: now,
    mode: 'chat',
    messages: [],
    rootMessageId: null,
  }
  touchSession(session.id)
  set((state) => ({
    sessions: [toSessionSummary(session), ...state.sessions],
    sessionCache: { ...state.sessionCache, [session.id]: session },
    activeId: session.id,
  }))
  const replyId = sendPlainMessage(session.id, text, options)
  if (!replyId) {
    return null
  }
  return { sessionId: session.id, replyId }
}

/**
 * v9.5.1 Session Resume：从最近检查点恢复被中断的智能体任务。
 * 不新建用户消息 —— 恢复的现场（agent trail）原样接续，已完成步骤不重复执行。
 */
export const resumeAgentTask = (sessionId: string): boolean => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId) || deletingSessions.has(sessionId)) {
    return false
  }
  const checkpoint = getCheckpoint(sessionId)
  if (!checkpoint || checkpoint.agentTrail.length === 0) {
    return false
  }
  // v1.18.4 Resume Integrity (PHASE A):
  // 1) صلاحية Checkpoint تُفحص صراحة (منع استئناف حالة منتهية/منتهي صلاحيتها)؛
  // 2) المزوّد/الموديل/التفكير/الجهد الأصليون يُستعادون من Checkpoint نفسه —
  //    لا من الإعدادات الحية (createReply هنا كان يقرأ الحي، بينما الحقول موجودة
  //    في Checkpoint ولم تكن مستهلكة — جذر mismatch الاستئناف)؛
  // 3) الرسالة الجديدة تحمل requestSnapshot من Checkpoint (ف stream.ts يرسل
  //    لمزوّد/موديل المهمة الأصلية مهما بدّل المستخدم المزوّد النشط بعدها).
  const validity = isCheckpointResumableWithSnapshot(checkpoint)
  if (!validity.ok) {
    return false
  }
  const resumeTarget = snapshotFromCheckpoint(checkpoint)
  const history = getVisibleMessages(session)
  const now = Date.now()
  // 恢复指令作为内部问题（不渲染为用户气泡的路径：沿用上一条用户消息作为 question）
  const lastQuestion = [...history].reverse().find((message) => message.role === 'user')
  const question: UserMessage =
    lastQuestion && lastQuestion.role === 'user'
      ? { ...lastQuestion, id: createId(), createdAt: now }
      : {
          id: createId(),
          role: 'user',
          content: checkpoint.goal,
          files: [],
          createdAt: now,
        }
  // الرد يحمل لقطة Checkpoint (المزوّد/الموديل/التفكير/الجهد الأصليون) —
  // لا createReply (إعدادات حية). model/thinking كذلك من اللقطة لا من الحي.
  const reply: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: now,
    model: resumeTarget.snapshot.modelId,
    thinking: resumeTarget.snapshot.thinking,
    requestSnapshot: resumeTarget.snapshot,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
  // 只追加回答（不追加用户消息 —— Resume 是引擎动作，不是新对话轮）
  updateSession(sessionId, (current) => ({
    ...appendBranch(current, history.at(-1)?.id ?? null, [reply]),
    updatedAt: now,
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history,
    question,
    skipPlan: true,
    resume: {
      taskId: checkpoint.taskId,
      agentTrail: checkpoint.agentTrail,
      completedSteps: checkpoint.completedSteps,
      filesDelivered: checkpoint.filesDelivered,
      resumeNote: checkpoint.resumeNote,
    },
  })
  return true
}

/** v9.5.1：会话是否存在可恢复的检查点（UI 的 Resume 按钮据此显示） */
export const hasResumableTask = (sessionId: string): boolean => hasResumableCheckpoint(sessionId)

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 * v1.0.3 模式硬锁（用户指令：模式只随按钮变）：
 * - options.forceMode：新建会话的初始模式（3D Work / My Gemo 等显式入口专用）；
 * - options.engine：本条消息的一次性智能体强制（显式入口 / 手打 @agent）——
 *   随请求对象走，绝不落 localStorage，绝不影响下一条消息；
 * - 发送路径绝不改写既有会话的 mode / plan —— 只有模式按钮（ChatInput）能写。
 */
export const sendMessage = (
  targetSessionId: string | null,
  options?: { forceMode?: 'auto' | 'chat' | 'agent'; engine?: 'agent'; agentId?: string }
) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  // v9.6.4 Tools Palette：面板选择的工具不写进正文 —— 发送时从草稿读取，
  // 把对应令牌虚拟前缀到文本上再做指令判定（判定后即剥离，用户永远看不到）。
  // Plugins 是「打开选择体验」型工具：浮层已在选中时打开，不注入消息令牌。
  const draftState = getDraft(targetSessionId)
  const toolToken =
    draftState.tool === 'image'
      ? '@image '
      : draftState.tool === 'gif'
        ? '@gif '
        : draftState.tool === 'deepresearch'
          ? '@deepresearch '
          : draftState.tool === '3d'
            ? `${THREE_D_TOKEN} `
            : // v1.58.0（用户命令 «plan ليش اختفت من @»）：面板里的 Plan 注入 @plan 令牌
              draftState.tool === 'plan'
              ? '@plan '
              : ''
  const activeText = `${draftState.plan ? '@plan ' : ''}${draftState.agent ? '@agent ' : ''}${toolToken}${text}`
  // @ 指令（v9.2 · Inline Mentions，手动输入路径）：发送前剥离（原文位置仅留彩色标记）：
  // @plan 计划模式 / @deepresearch @research @web 联网研究 / @tools 浏览器工具 /
  // @image @img 生图 / @gif 动图（图像管线优先动画模型）/ @agent 本轮强制智能体 / @plugin 仅开浮层
  // v1.0.2：会话持久化的 Plan 开关也参与判定（按钮状态随会话存续，刷新不丢）。
  // v1.0.3 模式硬锁：既有会话只读会话记录（按钮写入的唯一真实源）；
  // 新对话（null）读草稿 —— 那是欢迎页上用户看得见的按钮状态。
  const sessionPlanOn =
    targetSessionId !== null ? getSession(targetSessionId)?.plan === true : draftState.plan === true
  const planRequested = /@plan\b/i.test(activeText) || sessionPlanOn === true
  const searchRequested = /@(?:deepresearch|research|web)\b/i.test(activeText)
  const toolsRequested = /@tools?\b/i.test(activeText)
  const imageRequested = /@(?:image|img)\b/i.test(activeText)
  const gifRequested = /@gif\b/i.test(activeText)
  // v1.6.0：@3d 三维构建 —— 本轮强制智能体 + 构建契约注入（threeD.ts 单一真源）
  const threeDRequested = /@3d\b/i.test(activeText)
  // v9.7.3：区分「手打 @agent」（单轮覆盖）与「Agent Mode 按钮点亮」（会话锁定）。
  // 旧实现把两者混为一谈（draftState.agent 被虚拟前缀进 activeText 再正则命中），
  // 按钮效果只活一条消息 —— 用户反馈“发送后自动熄灭”。现在按钮直接写会话 mode。
  const agentTyped = /@agent\b/i.test(activeText)
  // v1.19.0 (توصيل background.ts): @background أمر صريح مثل @agent — يمرّر
  // المهمة لطابور المهام الخلفية الحقيقي (سقف تزامن 2 + جدار زمني + إلغاء
  // بروتوكولي) وتُنفّذ عبر نفس مسار الإرسال الحي في جلسة جديدة. يتطلب تفعيل
  // إعداد backgroundTasks (افتراضيًا معطل — بلا سلوك مفروض). معطل → الرمز
  // يُstrip كالمعتاد والرسالة ترسل عاديًا (لا مفاجآت).
  if (/@background\b/i.test(activeText) && getEngineSettings().backgroundTasks) {
    const cleanGoal = activeText
      .replace(/@background\b\s*/i, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
    const started = startBackgroundTask(cleanGoal || text)
    clearSentDraft(targetSessionId)
    showToast({ key: started.ok ? 'backgroundTaskStarted' : 'backgroundTaskRefused' })
    return true
  }
  const messageText = activeText
    .replace(/@(?:plan|deepresearch|research|web|tools?|image|img|gif|agent|3d|plugin|background)\b\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim() || text
  // v1.45.0 Text Chips：本轮显式工具快照 —— 落到 UserMessage.tools，
  // 气泡里以半透明彩色徽章复现（用户一眼认出已发送）；API 正文仍不含令牌。
  const sentTools: import('../mentionTypes.js').ComposerToolId[] = [
    ...(imageRequested ? (['image'] as const) : []),
    ...(gifRequested ? (['gif'] as const) : []),
    ...(searchRequested ? (['deepresearch'] as const) : []),
    ...(threeDRequested ? (['3d'] as const) : []),
    // v1.58.0：@plan 气泡徽章 —— 计划轮意图在重新生成时不再丢失
    ...(planRequested ? (['plan'] as const) : []),
  ]
  // @agent（手打）：本轮强制智能体（只对这一条消息生效，随请求传递，无隐藏状态）
  // v1.6.0：@3d 同属显式强制 —— 用户点了 3D 工具就是要求真实交付
  const forceAgentThisTurn = agentTyped || threeDRequested || options?.engine === 'agent'
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  // v1.22.0 Queued Sends：会话正在流式运行时的发送请求不再被静默吞掉 ——
  // 进入排队（草稿保持原样，用户仍可继续编辑），回合并入时自动按最新草稿发送。
  // 旧行为：return false 且无任何反馈 → 用户以为已发出，实际根本没发（生产实测）。
  if (sessionId !== null && getStreamController(sessionId)) {
    enqueueQueuedSend(sessionId)
    return true
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      // v1.0.2：新会话默认 chat —— 模式只随按钮变（Smart Routing 已移除）；
      // 3D Work 等入口可强制 agent（options.forceMode）；欢迎页点亮的新对话按钮
      // （null 草稿里的 agent / plan）是用户看得见的手动状态，首条消息如实移植。
      // v1.53.0 محرك واحد: الجلسات الجديدة 'auto' — القرار لكل طلب من نصّه
      // (engineRouting.classifyEngineIntent). لا يوجد زر وضع في الواجهة.
      // v1.57.3（جذر المشكلة الأولى — أمر المستخدم «بالرغم أني اخترت وضع الشات،
      // استخدم حركة متاع الأجينت»): الاختيار الصريح للكبسولة ينتقل إلى الجلسة
      // الجديدة بكامل قيمته. storeNewChatAgent يخزّن 'agent'|'chat' عند كل لمسة
      // — readStoredNewChatAgent كان يطوي 'chat' إلى false فتُنشأ الجلسة 'auto'
      // ويُترك المصنّف يفتح خطّ الوكيل لأي طلب فيه فعل. الآن: agent=true → 'agent'،
      // لمسة Chat صريحة → 'chat'، لم يلمس المستخدم شيئًا (null) → 'auto' بتصنيفه
      // الموحّد كما هو. المسار واحد: قرار الجولة الوحيد يبقى resolveEngineForTurn،
      // وهذه القيمة تدخل إليه كوضع جلسة مُحترَم لا كتجاهل.
      mode:
        options?.forceMode ??
        (draftState.agent ? 'agent' : readStoredNewChatEngine() === 'chat' ? 'chat' : 'auto'),
      plan: draftState.plan || undefined,
      // v1.0.7：显式 agentId（专家机组启动）优先；Agent 开关的新会话一律记名队长 gemo ——
      // 旧实现 forceMode 下硬写 'gemo'，任何专家启动后跑的都是队长（机组选择形同虚设）
      agentId:
        options?.agentId ??
        (options?.forceMode === 'agent' || (!options?.forceMode && draftState.agent) ? 'gemo' : undefined),
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: messageText,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
    ...(sentTools.length > 0 ? { tools: [...sentTools] } : {}),
  }
  // @deepresearch 指令：本轮强制联网研究（引擎芯片的智能判断也读取该标记）
  // v1.6.0：intent 快照随回答持久化 —— regenerate / retry 不再静默丢失
  // @plan / @tools / @image / @gif / @3d 的本轮意图（此前唯一记录在草稿令牌里，
  // 发送后即消失：重新生成 @deepresearch 轮会掉回普通对话）。
  const intent: AssistantMessage['intent'] =
    planRequested || toolsRequested || imageRequested || gifRequested || threeDRequested
      ? {
          plan: planRequested,
          tools: toolsRequested,
          image: imageRequested,
          gif: gifRequested,
          threeD: threeDRequested,
        }
      : undefined
  const reply: AssistantMessage = {
    ...(searchRequested ? { ...createReply(), search: true } : createReply()),
    ...(intent ? { intent } : {}),
  }
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  // v1.0.3 模式硬锁：发送路径绝不改写既有会话的 mode —— 此前的
  // 「草稿 agent 标志同步进会话」是自动切 Agent 的泄漏源之一（旧内存草稿残留
  // 会把用户明确处于 Chat 的会话静默锁进 Agent）。会话 mode 只由按钮（setSessionEngineMode）
  // 与显式入口（forceMode）写入。
  // 新建会话：把 Plan/Agent 模式从「新对话草稿」(null) 移植到新会话草稿 ——
  // 否则首条消息后按钮熄灭（草稿键从 null 变成 sessionId，旧实现读到的是空草稿）
  if (targetSessionId === null) {
    carryDraftFlags(null, sessionId)
  }
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  // v1.1.0：已发送附件的本地占位任务随即清理（非 DeepSeek 服务商的 done 任务
  // 此前永不回收 —— tasks 记录随会话生命周期单调膨胀）。
  pruneSentUploads(files.map((file) => file.id))
  playSound('sent')
  void streamReply(sessionId, reply, {
    history,
    question,
    plan: planRequested,
    tools: toolsRequested,
    image: imageRequested,
    gif: gifRequested,
    threeD: threeDRequested,
    forceAgent: forceAgentThisTurn === true,
  })
  return true
}
/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const previous = path[index]
  // v1.6.0：重新生成沿用原回答记录的本轮意图（@plan/@tools/@image/@gif/@3d）——
  // 旧实现静默降级为普通对话（意图只活在草稿令牌里，发送后即失传）。
  const intent = previous.role === 'assistant' ? previous.intent : undefined
  // v1.18.4 (PHASE A · Retry Integrity): Retry/Regenerate يحافظ على إعدادات
  // الرسالة السابقة نفسها — المزوّد/الموديل/التفكير/الجهد من snapshot الرسالة
  // الأصلية (أو مشتقة توافق الرسائل القديمة بلا snapshot)؛ لا createReply
  // بالإعدادات الحية (خلط سلوك New Message مع Retry كان يجعل إعادة توليد
  // رسالة قديمة تذهب لمزوّد/جهد مختلفين).
  const previousAssistant = previous.role === 'assistant' ? previous : null
  const retryTarget = previousAssistant?.requestSnapshot
    ? { snapshot: previousAssistant.requestSnapshot, legacy: false }
    : deriveSnapshotFromMessage({
        model: previousAssistant?.model ?? null,
        thinking: previousAssistant?.thinking,
        createdAt: previous.createdAt,
      })
  const reply: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: retryTarget.snapshot.modelId,
    thinking: retryTarget.snapshot.thinking,
    requestSnapshot: retryTarget.snapshot,
    prefix: true,
    status: 'pending',
    blocks: [],
    ...(intent ? { intent } : {}),
  }
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history,
    question,
    plan: intent?.plan === true,
    tools: intent?.tools === true,
    image: intent?.image === true,
    gif: intent?.gif === true,
    threeD: intent?.threeD === true,
  })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}
/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  // v1.2.1：续写不再回落到全局 search 设置（该设置已随 zombie 键删除）——
  // 只继承原消息自身的显式请求（@deepresearch 等真实指令）。
  // v1.18.4 (PHASE A · Continue Integrity): Continue يحافظ على Request Snapshot
  // الأصلي للرسالة — snapshot الجهد/المزوّد/الموديل يُستعاد من الرسالة نفسها
  // (بلا snapshot → مشتقة توافق legacy)، والإعداد الحي يُستعمل فقط لقيمة
  // thinking الضمنية للرسائل القديمة جدًا (undefined) كما كان سلوك 1.18.3.
  const { thinking } = useSettings.getState()
  const continueSnapshot =
    previous.requestSnapshot ??
    deriveSnapshotFromMessage({
      model: previous.model,
      thinking: previous.thinking ?? thinking,
      createdAt: previous.createdAt,
    }).snapshot
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型。
    model: previous.model ?? getModel(),
    thinking: previous.thinking ?? thinking,
    requestSnapshot: continueSnapshot,
    search: previous.search === true,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, index - 1),
    question,
    // v1.6.0：补传重试沿用原回答的本轮意图
    plan: previous.intent?.plan === true,
    tools: previous.intent?.tools === true,
    image: previous.intent?.image === true,
    gif: previous.intent?.gif === true,
    threeD: previous.intent?.threeD === true,
  })
}

// ---------- v1.22.0 Queued Sends：flush 实现注入 ----------
// sendQueue 模块不反向依赖 send.ts（避免循环导入）：真正的发送管线在此注入 ——
// flush 走完整 sendMessage（意图判定 / 快照 / 附件 / 持久化按届时状态重算，
// 与用户在回合并入后手动按 Enter 完全同语义）。
// v1.40.0 Auth Gate（与 Composer 发送同闸）：排队期间登出 → flush 不再带着
// 空 ID token 撞 401 —— 打开登录窗，草稿原样保留（enqueue 从不消费草稿），
// 登录后用户手动重发；静默吞发是「看起来发了其实没发」的同类信任 bug。
setQueuedSendFlusher((sessionId) => {
  // v1.57.3：与 Composer 同闸收窄 —— 仅 Gemo Cloud 通道需要登录（BYOK 免登）
  if (cloudChannelActive() && !ensureSignedIn()) {
    showToast({ key: 'authNeedToSignIn', type: 'error' })
    return
  }
  sendMessage(sessionId)
})
