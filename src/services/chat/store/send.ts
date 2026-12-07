import { createId } from '../../../utils/id.js'
import { appendBranch, getVisibleMessages } from '../branches.js'
import { carryDraftFlags, clearSentDraft, getDraft, prepareDraftMessage, readStoredNewChatEngine } from '../drafts.js'
import { enqueueQueuedSend, setQueuedSendFlusher } from './sendQueue.js'
import { pruneSentUploads, useUploads } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { playSound } from '../../sounds.js'
import { getCheckpoint, hasResumableCheckpoint } from '../../agent/checkpoints.js'
import { canContinueReply } from '../reply.js'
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
  const validity = isCheckpointResumableWithSnapshot(checkpoint)
  if (!validity.ok) {
    return false
  }
  const resumeTarget = snapshotFromCheckpoint(checkpoint)
  const history = getVisibleMessages(session)
  const now = Date.now()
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
  const sessionPlanOn =
    targetSessionId !== null ? getSession(targetSessionId)?.plan === true : draftState.plan === true
  const planRequested = /@plan\b/i.test(activeText) || sessionPlanOn === true
  const searchRequested = /@(?:deepresearch|research|web)\b/i.test(activeText)
  const toolsRequested = /@tools?\b/i.test(activeText)
  const imageRequested = /@(?:image|img)\b/i.test(activeText)
  const gifRequested = /@gif\b/i.test(activeText)
  const threeDRequested = /@3d\b/i.test(activeText)
  const agentTyped = /@agent\b/i.test(activeText)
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
  const sentTools: import('../mentionTypes.js').ComposerToolId[] = [
    ...(imageRequested ? (['image'] as const) : []),
    ...(gifRequested ? (['gif'] as const) : []),
    ...(searchRequested ? (['deepresearch'] as const) : []),
    ...(threeDRequested ? (['3d'] as const) : []),
    ...(planRequested ? (['plan'] as const) : []),
  ]
  const forceAgentThisTurn = agentTyped || threeDRequested || options?.engine === 'agent'
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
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
      mode:
        options?.forceMode ??
        (draftState.agent ? 'agent' : readStoredNewChatEngine() === 'chat' ? 'chat' : 'auto'),
      plan: draftState.plan || undefined,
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
  const intent = previous.role === 'assistant' ? previous.intent : undefined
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
    plan: previous.intent?.plan === true,
    tools: previous.intent?.tools === true,
    image: previous.intent?.image === true,
    gif: previous.intent?.gif === true,
    threeD: previous.intent?.threeD === true,
  })
}

setQueuedSendFlusher((sessionId) => {
  if (cloudChannelActive() && !ensureSignedIn()) {
    showToast({ key: 'authNeedToSignIn', type: 'error' })
    return
  }
  sendMessage(sessionId)
})
