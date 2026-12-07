/**
 * autoResume — v1.9.0 (user order: work must survive leaving the page).
 *
 * أمر المستخدم: «حتى إذا خرجت تبقى تشتغل، ولما أرجع ألاقيها شغالة» — لا
 * «Network Error. Please check your network status. Retry» كطريق مسدود.
 *
 * القيد الهندسي الصادق: حلقة المحرك تعيش داخل التبويب — إغلاق التبويب يقتل
 * الحلقة (لا يمكن لأي كود عميل أن يمنع ذلك). ما يمكن ضمانه فعلاً هو:
 *   1. لا يُفقد شيء: كل الأجزاء المتلقاة تُحفظ فوراً (streamFlushes +
 *      pagehide/visibilitychange flush في core.ts).
 *   2. الرجوع يعيد التشغيل تلقائياً: عند فتح جلسة قُطعت أثناء العمل، تُشاحن
 *      بـ autoResume=true (settleInterrupted — يضرب فقط للحالات المُحفوظة
 *      وقد كانت pending/streaming لحظة إغلاق الصفحة؛ زر Stop يدوياً يحفظ
 *      stopped قبل الإغلاق فلا يضرب أبداً)، وهنا نستأنف:
 *      - مهمة وكيل فيها خطوات → من نقطة التحقق (resumeAgentTask، v9.5.1:
 *        sanitizeTrailForResume — الخطوات المكتملة لا تتكرر).
 *      - إجابة عادية قُطعت منتصف النص → متابعة من البادئة المحفوظة
 *        (continueReply — النص المُتلقى جزءاً من الإجابة لا يضيع).
 *   3. الشبكة المقطوعة أثناء فتح التبويب تعالجها طبقة الاسترداد v9.7.5
 *      (انتظار العودة + تراجع أُسّي) — لا تدخل هنا.
 *
 * مرة واحدة لكل جلسة في حياة الصفحة (autoResumed) — لا حلقات استئناف متتالية.
 */
import { showToast } from '../../../components/base/toastState.js'
import { getVisibleMessages } from '../branches.js'
import { canContinueReply } from '../reply.js'
import type { AssistantMessage, Session } from '../types.js'
// مباشرة من send.ts لا من البرميل index.ts: autoResume يُستدعى من sessions.ts
// داخل نفس البرميل — دورة استيراد لا داعي لها.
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

/**
 * استئناف تلقائي بعد فتح جلسة قُطعت أثناء العمل. يُستدعى من ensureSessionLoaded
 * بعد دخول الجلسة الذاكرة. ترتيب الأولويات: نقطة تحقق الوكيل أولى (أدقّ من
 * متابعة النص: تحفظ trail الأدوات)، وإلا متابعة البادئة للإجابات العادية.
 */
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
  // وسّم فوراً قبل التأخير: النقرات السريعة/الاستدعاءات المتكررة لا تضاعف التشغيل
  autoResumed.add(sessionId)
  // مهلة قصيرة تترك واجهة الجلسة ترسم أولاً؛ مخفي = يُؤجَّل للعودة الظاهرة
  // (مستمع visibilitychange أعلاه يُعيد المحاولة — لا استئناف يضيع بصمت).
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
