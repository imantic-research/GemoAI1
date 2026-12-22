const RTL_STRONG =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
const LTR_STRONG = /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF]/

/**
 * Resolves explicit bidi direction ('rtl' | 'ltr' | 'auto') consistently across
 * Chrome, Safari/iOS, and Firefox even when text starts with digits or
 * punctuation (e.g. "1. مرحبا") or when an empty composer sits inside an RTL
 * document.
 */
export function resolveComposerDir(
  text: string,
  fallbackText?: string,
  docDir?: string
): 'rtl' | 'ltr' | 'auto' {
  const sample = text || ''
  for (let i = 0; i < sample.length; i += 1) {
    const ch = sample[i]
    if (RTL_STRONG.test(ch)) {
      return 'rtl'
    }
    if (LTR_STRONG.test(ch)) {
      return 'ltr'
    }
  }
  if (docDir === 'rtl') {
    return 'rtl'
  }
  if (fallbackText) {
    for (let i = 0; i < fallbackText.length; i += 1) {
      const ch = fallbackText[i]
      if (RTL_STRONG.test(ch)) {
        return 'rtl'
      }
      if (LTR_STRONG.test(ch)) {
        return 'auto'
      }
    }
  }
  return 'auto'
}
