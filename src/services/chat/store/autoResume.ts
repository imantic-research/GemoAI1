import { showToast } from '../../../components/base/toastState.js'
import { getVisibleMessages } from '../branches.js'
import { canContinueReply } from '../reply.js'
import type { AssistantMessage, Session } from '../types.js'
import { continueReply, hasResumableTask, resumeAgentTask } from './send.js'
import { deletingSessions, get, getStreamController } from './core.js'

/** جلسات استُأنفت تلقائياً في حياة هذه الصفحة — الاستئناف لا يتكرر أبداً */
const autoResumed = new Set<string>()
/** جلسات عُلّقت لأن الصفحة كانت مخفية لحظة الاستئناف — تُستأنف عند العودة الظاهرة */
const pendingWhenHidden = new Set<string>()

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || pendingWhenHidden.size === 0) {
      return
    }
    const ids = [...pendingWhenHidden]
    pendingWhenHidden.clear()
    for (const id of ids) {
      maybeAutoResume(id, 0)
    }
  })
}

/** آخر إجابة في المسار المرئي إذا كانت مرشّحة للاستئناف */
const lastInterruptedReply = (session: Session): AssistantMessage | null => {
  const last = getVisibleMessages(session).at(-1)
  return last?.role === 'assistant' && last.autoResume === true ? last : null
}

/** شروط الاستئناف المضمرة في الواجهة (للعرض): الجلسة محمّلة ومرشّحة فعلاً */
export const isAutoResumeCandidate = (session: Session): boolean =>
  getStreamController(session.id) === undefined &&
  !deletingSessions.has(session.id) &&
  !autoResumed.has(session.id) &&
  lastInterruptedReply(session) !== null

export const maybeAutoResume = (sessionId: string, delayMs = 350): void => {
  const state = get()
  if (
    !state.ready ||
    state.importingHistory ||
    deletingSessions.has(sessionId) ||
    getStreamController(sessionId) !== undefined ||
    autoResumed.has(sessionId)
  ) {
    return
  }
  const session = state.sessionCache[sessionId]
  if (!session) {
    return
  }
  const interrupted = lastInterruptedReply(session)
  if (!interrupted) {
    return
  }
  autoResumed.add(sessionId)
  window.setTimeout(() => {
    if (document.visibilityState !== 'visible') {
      pendingWhenHidden.add(sessionId)
      return
    }
    const resumed = hasResumableTask(sessionId)
      ? resumeAgentTask(sessionId)
      : (() => {
          const current = get().sessionCache[sessionId]
          const reply = current ? lastInterruptedReply(current) : null
          return reply !== null && canContinueReply(reply)
            ? (continueReply(sessionId, reply.id), true)
            : false
        })()
    if (resumed) {
      showToast({ key: 'autoResumeToast' })
    }
  }, delayMs)
}
