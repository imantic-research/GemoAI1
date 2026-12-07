const INVISIBLE_CHARS =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uFEFF\u00AD\uFFF9-\uFFFB\u180E]/g

const SPACE_LIKE = /[\u00A0\u202F\u2060\u061C]/g

export const normalizeOutgoingText = (text: string): string => {
  if (!text) {
    return text
  }
  let normalized = text.normalize('NFC')
  normalized = normalized.replace(SPACE_LIKE, ' ')
  normalized = normalized.replace(INVISIBLE_CHARS, '')
  return normalized
}

export const isMixedScript = (text: string): boolean => {
  const rtl = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)
  const ltr = /[A-Za-z\u00C0-\u024F]/.test(text)
  return rtl && ltr
}
