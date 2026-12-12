import styles from './DottedBackground.module.css'

/**
 * v2.3 — خلفية منقطة (Halftone) تعمل دائماً (أمر المستخدم: «مارح تحتاج تفعلها
 * عشان تضهر… رح تصير دائماً تضهر في صفحه»): كانت تُرسم فقط في وضع Beta mood
 * UI، والمفتاح أُزيل من الجذور — الآن طبقة النقاط جزء ثابت من شاشة الترحيب.
 *
 * • متكاملة مع كل الثيمات: لون النقاط من رمز الثيم `--dsw-alias-label-primary`
 *   بشفافية، فيصير رمادياً باهتاً على الداكن ورمادياً هادئاً على الفاتح.
 * • التلاشي للأعلى→الأسفل عبر mask-image كما في الكود الأصلي، والنقاط
 *   زخرفية فقط: aria-hidden وبلا التقاط مؤشر.
 */
export const DottedBackground = () => (
  <div className={styles.dots} data-slot="dotted-background" aria-hidden />
)
