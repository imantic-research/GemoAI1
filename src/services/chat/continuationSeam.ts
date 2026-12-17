/**
 * R5 — لحام وصل الاستمرار (continuation seam).
 *
 * v2.12: الجذر المشترك انتقل إلى المحرك (`src/engine/continuationSeam.ts`)
 * ليستورده الواجهة والـCloudflare Worker من مصدر واحد — نفس قاعدة الشطب
 * على جانبي السلك، بلا انحراف بين نسختين. هذا الملف يحافظ على مسار
 * الاستيراد القديم كاملاً (نفس التصديرات، نفس الأسماء) فلا يتكسر أي
 * مستورد أو اختبار قائم.
 *
 * المشكلة الجذرية (للمرجع): عند استئناف رد مقطوع (زر «تابع» أو autoContinue
 * بعد حد التوكنات أو استرداد الـWorker الشفاف) كان النموذج يعيد أحياناً
 * إطلاق نهاية الجزء السابق قبل المواصلة، فيظهر آخر سطر/شطر جملة مكرراً
 * في ملتقى الجولتين — «قطع» مرئي في رد يفترض أنه متواصل. الجذر: دالة
 * صرفة تقص التطابق المكرر عند الملتقى (انظر وثائق المحرك).
 */
export {
  MAX_SEAM_OVERLAP_CHARS,
  MIN_SEAM_OVERLAP_CHARS,
  stripContinuationOverlap,
  createContinuationSeam,
  continuationSeamDisplay,
  isPendingOverlap,
  CONTINUATION_USER_INSTRUCTION,
} from '../../engine/continuationSeam.js'
export type { SeamStrip, ContinuationSeam } from '../../engine/continuationSeam.js'
