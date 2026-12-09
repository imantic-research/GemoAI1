/** علامات الاقتباس الذكية التي تفسد JSON (تُنسخ من مدخلات المستخدم/النموذج) */
const SMART_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ['\u201c', '"'],
  ['\u201d', '"'],
  ['\u2018', "'"],
  ['\u2019', "'"],
]

export const repairModelJson = (raw: string): unknown | undefined => {
  let text = raw.trim()
  if (!text) {
    return undefined
  }
  for (const [smart, straight] of SMART_QUOTES) {
    text = text.split(smart).join(straight)
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    /* يتابع الإصلاحات البنيوية */
  }
  const deduped = text
    .replace(/,(\s*[}\]])/g, '$1')
    .replace(/([{[])\s*,/g, '$1')
  try {
    return JSON.parse(deduped) as unknown
  } catch {
    /* يتابع إلى إصلاح الاقتباسات الداخلية */
  }
  let out = ''
  let inString = false
  let escaped = false
  const isStructural = (index: number): boolean => {
    let i = index
    while (i < deduped.length && /\s/.test(deduped[i])) {
      i += 1
    }
    if (i >= deduped.length) {
      return true
    }
    return ',:]}'.includes(deduped[i])
  }
  for (let i = 0; i < deduped.length; i += 1) {
    const char = deduped[i]
    if (inString) {
      if (escaped) {
        out += char
        escaped = false
        continue
      }
      if (char === '\\') {
        out += char
        escaped = true
        continue
      }
      if (char === '"') {
        if (isStructural(i + 1)) {
          inString = false
          out += char
        } else {
          out += '\\"'
        }
        continue
      }
      out += char
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    out += char
  }
  try {
    return JSON.parse(out) as unknown
  } catch {
    return undefined
  }
}
