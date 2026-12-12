import { getVisibleMessages } from '../../branches.js'
import type { Session, UserMessage } from '../../types.js'
import type { Request } from '../engine.js'

/**
 * E-fix — سباق جولة الاستمرار (autoContinue race).
 *
 * جولة الاستمرار المجدولة بـ setTimeout كانت تعيد إرسال question/history من
 * لقطة بداية الطلب الأصلي (ctx.request). خلال نافذة الجدولة قد يعدّل
 * المستخدم رسالة، يحذف واحدة، أو يبدّل الفرع — فتكتب الجولة التالية على
 * حالة قديمة. هذه الدالة تقرأ الحالة الحية لحظة إطلاق الجولة: التاريخ
 * والسؤال من مسار الفرع المرئي الفعلي الآن.
 *
 * تعيد null حين اختفى السؤال الأصلي من الفرع الحي (حذف أو تبديل فرع):
 * الاستمرار حينها يُلغى بدل الكتابة على خيط لم يعد مرئيًا.
 */
export const resolveLiveRoundRequest = (
  session: Session | undefined | null,
  request: Request
): { history: Session['messages']; question: UserMessage } | null => {
  if (!session) {
    return null
  }
  const visible = getVisibleMessages(session)
  const question = visible.find(
    (message): message is UserMessage => message.role === 'user' && message.id === request.question.id
  )
  if (!question) {
    return null
  }
  return {
    history: visible.slice(0, visible.indexOf(question)),
    question,
  }
}
