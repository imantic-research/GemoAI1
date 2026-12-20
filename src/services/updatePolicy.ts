/**
 * updatePolicy.ts — قرار إعادة التحميل النقي (بدون DOM ولا تأثيرات جانبية).
 *
 * الجذر المقيس لمشكلة «الهاتف يبقى على التصميم القديم»: حارس sessionStorage
 * القديم كان يخزّن نسخة واحدة كنص خام ويمنع أي إعادة تحميل أخرى لتلك النسخة
 * **إلى الأبد داخل الجلسة**. إذا كانت أول إعادة تحميل وصلتها قشرة قديمة من
 * الكاش، يبقى الجهاز عالقاً على التصميم القديم حتى يغلق المستخدم التطبيق
 * يدوياً. الآن الحارس يحمل {version, at} وقرار الإعادة نقي ومفحوص:
 * إعادة تحميل مرة لكل نسخة، ومع إعادة محاولة مقيدة بعد نافذة انتظار — فلا
 * حلقة لا نهائية ولا عالق دائم.
 */

export interface ReloadGuard {
  version: string
  at: number
}

/** يقرأ الحارس المحفوظ؛ النص الخام القديم (إصدار سابق) أو التالف يُعامل كغياب حارس. */
export const parseReloadGuard = (raw: string | null): ReloadGuard | null => {
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ReloadGuard>
    if (typeof parsed.version === 'string' && typeof parsed.at === 'number') {
      return { version: parsed.version, at: parsed.at }
    }
  } catch {
    /* legacy plain-string guard or corrupt value */
  }
  return null
}

export const serializeReloadGuard = (guard: ReloadGuard): string => JSON.stringify(guard)

/**
 * هل يُسمح بإعادة تحميل من أجل النسخة `remote` الآن؟
 *  - لا حارس أو حارس لنسخة مختلفة → نعم (نسخة جديدة لم تُجرَّب بعد).
 *  - الحارس للنسخة نفسها ومرّ على آخر محاولة ≥ retryWindowMs → نعم
 *    (إعادة محاولة مقيدة تنقذ جهازاً بقي على قشرة قديمة).
 *  - الحارس للنسخة نفسها داخل النافذة → لا (حارس حلقة إعادة التحميل).
 */
export const shouldReloadForVersion = (
  guard: ReloadGuard | null,
  remote: string,
  now: number,
  retryWindowMs: number,
): boolean => {
  if (!guard || guard.version !== remote) {
    return true
  }
  return now - guard.at >= retryWindowMs
}
