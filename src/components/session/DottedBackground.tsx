import { useIconMood } from '../base/iconMood.js'
import styles from './DottedBackground.module.css'

/**
 * v0.8.0 — خلفية منقطة (Halftone) من كود التصميم الذي أرسله المستخدم،
 * محوّلة إلى لغة المشروع (TSX + CSS Module) لا HTML/CSS خام.
 *
 * • تعمل فقط في وضع Beta mood UI (أمر المستخدم: «فقط تشتغل لما أفعل وضع
 *   beta mood ui») — في الوضع المستقر لا تُرسم إطلاقاً (null، بلا طبقة فارغة).
 * • متكاملة مع كل الثيمات: لون النقاط من رمز الثيم `--dsw-alias-label-primary`
 *   بشفافية، فيصير رمادياً باهتاً (#333/#444) على الداكن ورمادياً هادئاً على
 *   الفاتح — لا لون ثابت يكسر ثيماً.
 * • التلاشي للأعلى→الأسفل عبر mask-image كما في الكود الأصلي، والنقاط
 *   زخرفية فقط: aria-hidden وبلا التقاط مؤشر.
 */
export const DottedBackground = () => {
  const mood = useIconMood()
  if (mood !== 'beta') {
    return null
  }
  return <div className={styles.dots} data-slot="dotted-background" aria-hidden />
}
