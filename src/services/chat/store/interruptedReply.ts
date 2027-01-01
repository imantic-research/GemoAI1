import { showToast } from '../../../components/base/toastState.js'
import { getVisibleMessages } from '../branches.js'
import { canContinueReply } from '../reply.js'
import type { AssistantMessage, Session } from '../types.js'
import { continueReply } from './send.js'
import { deletingSessions, get, getStreamController } from './core.js'

/**
 * C2 (v3 — إزالة نظام الوكيل) — استكمال الرد المقاطع بعد إعادة فتح الجلسة.
 *
 * نطاقها الشات الصريح فقط: إذا انقطع تدفق رد نصي بفعل إغلاق الصفحة أو
 * انقطاع شبكة (حالة pending/streaming عند التحميل)، تُستكمل الرسالة نفسها
 * (continueReply بنفس id — لا يُضاف نص مرتين) مرة واحدة لكل جلسة في حياة
 * الصفحة، وللجلسة النشطة فقط. لا مسار Checkpoint ولا استئناف مهام وكيل
 * بعد الآن: خطوات الأدوات المنجزة تعيش في سجل الجولة الحية لا في تخزين
 * مستمر، والقرار بعد الانقطاع يعود للمستخدم (Retry/Continue).
 */

/** جلسات استُكملت تلقائياً في حياة هذه الصفحة — الاستكمال لا يتكرر أبداً */
const autoResumed = new Set<string>()
/** جلسات عُلّقت لأن الصفحة كانت مخفية لحظة الاستكمال — تُستكمل عند العودة الظاهرة */
const pendingWhenHidden = new Set<string>()

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || pendingWhenHidden.size === 0) {
      return
    }
    const ids = [...pendingWhenHidden]
    pendingWhenHidden.clear()
    for (const id of ids) {
      maybeContinueInterruptedReply(id, 0)
    }
  })
}

/** آخر إجابة في المسار المرئي إذا كانت مرشّحة للاستكمال (رد نصي مقاطع فقط) */
const lastInterruptedReply = (session: Session): AssistantMessage | null => {
  const last = getVisibleMessages(session).at(-1)
  return last?.role === 'assistant' && last.autoResume === true ? last : null
}

/** شروط الاستكمال المضمرة في الواجهة (للعرض): الجلسة محمّلة ومرشّحة فعلاً */
export const isInterruptedReplyCandidate = (session: Session): boolean =>
  getStreamController(session.id) === undefined &&
  !deletingSessions.has(session.id) &&
  !autoResumed.has(session.id) &&
  lastInterruptedReply(session) !== null

export const maybeContinueInterruptedReply = (sessionId: string, delayMs = 350): void => {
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
  // C2 — الجلسة النشطة فقط: الاستكمال قرار مرتبط بما يشاهد المستخدم،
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
  /* v3.8.1 — كانت الجلسة تُعلَّم «autoResumed» قبل المؤقّت؛ فإذا كان التبويب
     مخفياً لحظة انتهاء المؤقّت يُؤجَّل الاستكمال إلى عودة الظهور، لكن معالج
     الظهور يُعيد استدعاء هذه الدالة التي تتراجع فوراً بسبب العلم نفسه — فلم
     يكن الاستكمال يعمل أبداً عند التحميل في تبويب خلفي. العلم يُرفع الآن عند
     الاستكمال الفعلي فقط. */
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
    // مسار الشات النصي فقط: الرد المقاطع يُستكمل لو كان قابلاً للمتابعة.
    // لا حاجة لفحص نقاط استئناف — لم تعد موجودة.
    if (canContinueReply(reply)) {
      autoResumed.add(sessionId)
      continueReply(sessionId, reply.id)
      showToast({ key: 'autoResumeToast' })
    } else {
      autoResumed.add(sessionId)
    }
  }, delayMs)
}
