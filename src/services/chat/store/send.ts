import { createId } from '../../../utils/id.js'
import { appendBranch, getVisibleMessages } from '../branches.js'
import { carryDraftFlags, clearSentDraft, getDraft, prepareDraftMessage } from '../drafts.js'
import { enqueueQueuedSend, setQueuedSendFlusher } from './sendQueue.js'
import { pruneSentUploads, useUploads } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { playSound } from '../../sounds.js'
import { getCheckpoint, hasResumableCheckpoint } from '../../tools/checkpoints.js'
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
import { streamReply } from './stream/index.js'
import { THREE_D_TOKEN } from '../threeD.js'
import { showToast } from '../../../components/base/toastState.js'
import { ensureSignedIn, useAuth } from '../../auth/store.js'
import { cloudChannelActive } from '../../providers/store.js'
import { translate } from '../../../i18n/index.js'
import { beginTurn, releaseTurn } from '../../tokens/requestGuard.js'
import { evaluatePoliteness } from '../../policy/politeness.js'

/** R8 — هوية المستخدم لحجز الاستهلاك: الحساب إن وُجد، وإلا جلسة محلية. */
const turnOwner = (): string => useAuth.getState().user?.uid ?? 'local'

/**
 * R8 — رد محلي: لا يذهب إلى المزود، ويظهر في المحادثة كرسالة مكتملة.
 * يُستخدم لبوابة الأدب ولحجز الطلب المكرر. يعيد معرّف الرد.
 */
const answerLocally = (sessionId: string, text: string, toast: string): string => {
  const reply: AssistantMessage = {
    ...createReply(),
    status: 'done',
    blocks: [{ type: 'text', text }],
  }
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, getVisibleMessages(session).at(-1)?.id ?? null, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  showToast(toast)
  return reply.id
}

/**
 * R8 — بوابة الأدب: الشتيمة لا تُرسل إلى النموذج. بعد ثلاثة تجاوزات يتوقف
 * الإرسال خمس دقائق للمستخدم نفسه. تعيد معرّف الرد المحلي، أو null عند السماح.
 */
const politenessBlock = (sessionId: string, text: string): string | null => {
  const decision = evaluatePoliteness(turnOwner(), text)
  if (decision.action === 'allow') {
    return null
  }
  return answerLocally(sessionId, decision.message, decision.toast)
}

/** R8 — حجز الجولة قبل الإرسال. يعيد معرّف الرد عندما يُرفض الطلب. */
const gateTurn = (sessionId: string, text: string): string | null => {
  const gate = beginTurn({ sessionId, userId: turnOwner(), text })
  if (gate.ok) {
    return null
  }
  const message = translate('requestAlreadyRunning')
  return answerLocally(sessionId, message, message)
}
export const sendPlainMessage = (
  sessionId: string,
  content: string,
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
  const blocked = politenessBlock(sessionId, text)
  if (blocked) {
    return blocked
  }
  const gated = gateTurn(sessionId, text)
  if (gated) {
    return gated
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
  void streamReply(sessionId, reply, { history, question }).catch(() => {
    // R8 — بدء البث فشل: الحجز يُحرر حتى لا يبقى الطلب معلقاً في السجل.
    releaseTurn(sessionId)
  })
  return reply.id
}

export const sendPlainMessageToNewSession = (
  content: string,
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
  const replyId = sendPlainMessage(session.id, text)
  if (!replyId) {
    return null
  }
  return { sessionId: session.id, replyId }
}

export const resumeAgentTask = (
  sessionId: string,
  opts?: { source?: 'auto-resume' | 'user' }
): boolean => {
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
    // C2 — وسم دائم: هذا الرد نتج عن استئناف مهمة مقاطعة، لا تدفق جديد
    // غير مرتبط بالرد الأصلي.
    ...(opts?.source === 'auto-resume' ? { resumedAfterInterruption: true as const } : {}),
  }
  updateSession(sessionId, (current) => ({
    ...appendBranch(current, history.at(-1)?.id ?? null, [reply]),
    updatedAt: now,
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history,
    question,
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

export const hasResumableTask = (sessionId: string): boolean => hasResumableCheckpoint(sessionId)

export const sendMessage = (
  targetSessionId: string | null,
  options?: { forceMode?: 'auto' | 'chat' | 'agent' }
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
      : draftState.tool === 'deepresearch'
        ? '@deepresearch '
        : draftState.tool === '3d'
          ? `${THREE_D_TOKEN} `
          : ''
  const activeText = `${toolToken}${text}`
  const searchRequested = /@(?:deepresearch|research|web)\b/i.test(activeText)
  const toolsRequested = /@tools?\b/i.test(activeText)
  const imageRequested = /@(?:image|img)\b/i.test(activeText)
  const threeDRequested = /@3d\b/i.test(activeText)
  const messageText = activeText
    .replace(/@(?:deepresearch|research|web|tools?|image|img|3d|plugin)\b\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim() || text
  const sentTools: import('../mentionTypes.js').ComposerToolId[] = [
    ...(imageRequested ? (['image'] as const) : []),
    ...(searchRequested ? (['deepresearch'] as const) : []),
    ...(threeDRequested ? (['3d'] as const) : []),
  ]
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
      mode: options?.forceMode ?? 'chat',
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
  if (politenessBlock(sessionId, messageText)) {
    if (targetSessionId === null) {
      carryDraftFlags(null, sessionId)
    }
    clearSentDraft(targetSessionId)
    return true
  }
  if (gateTurn(sessionId, messageText)) {
    clearSentDraft(targetSessionId)
    return true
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
    /* v0.7.4 — المهارة المثبّتة تُرسل مع الرسالة: شريحة في المحادثة + توجيه أولوية للنموذج */
    ...(draftState.skill ? { skill: draftState.skill } : {}),
  }
  const intent: AssistantMessage['intent'] =
    toolsRequested || imageRequested || threeDRequested
      ? {
          tools: toolsRequested,
          image: imageRequested,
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
    tools: toolsRequested,
    image: imageRequested,
    threeD: threeDRequested,
    ...(draftState.skill ? { skill: draftState.skill } : {}),
  }).catch(() => {
    // R8 — بدء البث فشل: الحجز يُحرر حتى لا يبقى الطلب معلقاً في السجل.
    releaseTurn(sessionId)
  })
  return true
}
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
    tools: intent?.tools === true,
    image: intent?.image === true,
    threeD: intent?.threeD === true,
  })
}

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
    tools: previous.intent?.tools === true,
    image: previous.intent?.image === true,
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
