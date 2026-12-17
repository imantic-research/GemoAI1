/**
 * Continuation seam — the single shared primitive that welds a resumed stream
 * to the text the user already saw, without duplication and without loss.
 *
 * Root problem (same on both sides of the wire): when an answer is resumed
 * after a mid-stream drop (worker recovery, auto-continue after the token
 * limit, or the user's Continue button), the model sometimes re-emits the
 * tail of the previous part before continuing, which showed up as a visible
 * duplicated line at the join point.
 *
 * The pure functions here cut that repeated overlap at the join: the longest
 * suffix of the previous text that matches a prefix of the new text is
 * stripped from the new text. A legitimate resumption from the middle of a
 * word still works (no strip). Both the SPA (auto-continue) and the Cloudflare
 * Worker (seamless stream recovery) import this module — one rule, no drift.
 *
 * The continuation user instruction at the bottom is the exact wording
 * validated live against the live provider (deepseek-v4.1-flash-1017 via
 * discovery-api.intern-ai.org.cn): a bare trailing assistant message is NOT
 * continued by that provider (it restarts the answer), while this explicit
 * instruction continues the answer character-perfectly.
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
 * لاحقةٍ من الذيل (طولها ≥ الحد الأدنى): الشطب لم ينضج بعد لكنه مرجَّح،
 * فيُمسَك العرض لحظةً (منع وميض التكرار الجزئي) حتى ينكشف الاتجاه:
 * - إما يكتمل التطابق فيُشطب (stripContinuationOverlap)،
 * - أو يتباعد عن كل لاحقة فيُعرض كاملاً.
 * لا يمكن أن يعلق نص إلى الأبد: أي نص أطول من الذيل أو غير واقع فيه يُعرض.
 */
export const isPendingOverlap = (tail: string, raw: string): boolean => {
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

/**
 * The instruction appended as the last user message when an answer is resumed
 * from partial text. Validated live against the live provider: without it the
 * upstream restarts the answer; with it the continuation is character-exact.
 */
export const CONTINUATION_USER_INSTRUCTION =
  'Continue your previous answer EXACTLY from the point where it stopped. Do not repeat any part you already wrote, do not restart, do not add commentary. Output ONLY the continuation.'
