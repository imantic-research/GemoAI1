import { showToast } from '../../../components/base/toastState.js'
import { getVisibleMessages } from '../branches.js'
import { canContinueReply } from '../reply.js'
import type { AssistantMessage, Session } from '../types.js'
import { continueReply, hasResumableTask, resumeAgentTask } from './send.js'
import { deletingSessions, get, getStreamController } from './core.js'

/**
 * C2 — سياسة الاستئناف بعد إعادة فتح الجلسة (v2.1).
 *
 * القاعدة الصريحة: الاستئناف التلقائي مسموح فقط لآخر رد انقطع بفعل
 * إغلاق الصفحة (حالة pending/streaming عند التحميل — لا قرار خطأ من
 * المزود) أو خطأ شبكة مع نقطة استئناف محفوظة، وللجلسة النشطة فقط
 * (الجلسة التي ينظر إليها المستخدم)، ومرة واحدة لكل جلسة في حياة
 * الصفحة. الأخطاء الأخرى تحتاج قرار المستخدم (أزرار Retry/Resume).
 *
 * ضمانات عدم التكرار:
 *   • مسار الاستئناف بالنص (continueReply) يعيد استخدام نفس الرسالة
 *     (نفس id) — لا يُضاف النص مرتين.
 *   • مسار نقطة الاستئناف (resumeAgentTask) يعيد الأدوات المنجزة داخل
 *     agentTrail كرسائل tool مكتملة مع تعليمة صريحة بعدم تكرارها —
 *     لا تُعاد أداة ناجحة.
 *   • الرد المستأنف يوسم (autoResume/resumedAfterInterruption) فتظهر
 *     حالة دائمة واضحة بدل تدفق يبدو جديدًا غير مرتبط.
 */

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
  // C2 — الجلسة النشطة فقط: الاستئناف قرار مرتبط بما يشاهد المستخدم،
  // لا أثر جانبي لتحميل جلسات أخرى إلى الكاش.
  if (state.activeId !== sessionId) {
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
    const current = get().sessionCache[sessionId]
    const reply = current ? lastInterruptedReply(current) : null
    if (!reply || getStreamController(sessionId) !== undefined) {
      return
    }
    const resumed = hasResumableTask(sessionId)
      ? resumeAgentTask(sessionId, { source: 'auto-resume' })
      : canContinueReply(reply)
        ? (continueReply(sessionId, reply.id), true)
        : false
    if (resumed) {
      showToast({ key: 'autoResumeToast' })
    }
  }, delayMs)
}
