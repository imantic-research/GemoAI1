/**
 * R5 — لحام وصل الاستمرار (continuation seam).
 *
 * المشكلة الجذرية: عند استئناف رد مقطوع (زر «تابع» أو autoContinue بعد
 * حد التوكنات) كان النموذج يعيد أحياناً إطلاق نهاية الجزء السابق قبل
 * المواصلة، فيظهر آخر سطر/شطر جملة مكرراً في ملتقى الجولتين — «قطع» مرئي
 * في رد يفترض أنه متواصل.
 *
 * الجذر: دالة صرفة تقص التطابق المكرر عند الملتقى — أطول لاحقة من نص
 * الجزء السابق تتطابق مع بادئة نص الجولة الجديدة تُشطب من الجديدة،
 * فيلتئم الرد بلا تكرار ولا فقد. النموذج قد يقطع في منتصف كلمة،
 * والاستئناف الشرعي لكلمة نصفها يعمل بلا شطب (انظر الاختبارات).
 */

export const MAX_SEAM_OVERLAP_CHARS = 240
export const MIN_SEAM_OVERLAP_CHARS = 3

export type SeamStrip = {
  /** النص بعد شطب التكرار */
  text: string
  /** عدد الأحرف المشطوبة من بداية النص الجديد (0 = لا تطابق) */
  overlap: number
}

/**
 * أطول لاحقة من prefixText تتطابق حرفياً مع بداية newText تُشطب من newText.
 * - الأطول مفضل: «النتيجة هي» تُشطب كاملة لا كلمة واحدة منها.
 * - الشطب يشترط ≥3 أحرف: تطابقات الحرف/الحرفين أغلبها مصادفة لفظية
 *   (نقطة، فاصلة) وخطر شطبها أكبر من فائدتها.
 * - لا تطابق = إرجاع النص كما هو (استئناف شرعي لمنتصف كلمة).
 */
export const stripContinuationOverlap = (prefixText: string, newText: string): SeamStrip => {
  if (newText.length < MIN_SEAM_OVERLAP_CHARS) {
    return { text: newText, overlap: 0 }
  }
  const tail = prefixText.slice(-MAX_SEAM_OVERLAP_CHARS)
  const maxCandidate = Math.min(tail.length, newText.length, MAX_SEAM_OVERLAP_CHARS)
  for (let length = maxCandidate; length >= MIN_SEAM_OVERLAP_CHARS; length -= 1) {
    const candidate = tail.slice(tail.length - length)
    if (newText.startsWith(candidate)) {
      return { text: newText.slice(length), overlap: length }
    }
  }
  return { text: newText, overlap: 0 }
}

export type ContinuationSeam = {
  /** ذيل نص الرسالة قبل جولة الاستئناف — مرجع الشطب */
  readonly prefixTail: string
  /** النص الخام المتراكم لهذه الجولة (قبل الشطب) */
  raw: string
}

export const createContinuationSeam = (prefixText: string): ContinuationSeam => ({
  prefixTail: prefixText.slice(-(MAX_SEAM_OVERLAP_CHARS + 64)),
  raw: '',
})

/**
 * هل النص الجزئي لا يزال «معلقاً» داخل لاحقة قابلة للشطب؟ raw يقع كبادئة
 * للاحقةٍ من الذيل (طولها ≥ الحد الأدنى): الشطب لم ينضج بعد لكنه مرجَّح،
 * فيُمسَك العرض لحظةً (منع وميض التكرار الجزئي) حتى ينكشف الاتجاه:
 * - إما يكتمل التطابق فيُشطب (stripContinuationOverlap)،
 * - أو يتباعد عن كل لاحقة فيُعرض كاملاً.
 * لا يمكن أن يعلق نص إلى الأبد: أي نص أطول من الذيل أو غير واقع فيه يُعرض.
 */
const isPendingOverlap = (tail: string, raw: string): boolean => {
  if (raw.length === 0) {
    return false
  }
  for (let start = 0; start + MIN_SEAM_OVERLAP_CHARS <= tail.length; start += 1) {
    if (tail.startsWith(raw, start)) {
      return true
    }
  }
  return false
}

/**
 * تغذية دلتا نصية إلى اللحام: تُرجع النص المعروض الكامل لهذه الجولة بعد
 * شطب أي تكرار عند الملتقى (دلالة استبدال لا إلحاق — المتصل يعيّن نص
 * البلوك بالناتج مباشرة، فيصحّح التقدير حتى لو نما التطابق لاحقاً).
 */
export const continuationSeamDisplay = (seam: ContinuationSeam, delta: string): string => {
  seam.raw += delta
  const strip = stripContinuationOverlap(seam.prefixTail, seam.raw)
  if (strip.overlap > 0) {
    return strip.text
  }
  if (isPendingOverlap(seam.prefixTail, seam.raw)) {
    return ''
  }
  return seam.raw
}
