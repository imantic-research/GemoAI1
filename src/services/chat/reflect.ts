/**
 * Reflect（v1.18.0 · مراجعة سابقة للعرض — الشات الذكي）:
 * للإجابات متعددة المراحل فقط: تفكيك السؤال إلى أجزائه (عددي/فاصل واو-ثم)، فحص
 * تغطية كل جزء في المسودة (تقاطع رموز)، واكتشاف أرقام بلا مصدر ظاهر — ينتج قائمة
 * مشكلات للمراجعة الذاتية قبل العرض. عتبة محافظة: يشتغل على الأسئلة المركبة فقط
 * (جزأان+)، والإجابات القصيرة الصحيحة لا تلمس (سرعة الشات محفوظة).
 */

export type ReflectIssue = {
  part: string
  kind: 'uncovered_part' | 'unverified_number'
  detail: string
}

export type ReflectVerdict = {
  /** هل السؤال مركب فعلًا (يستحق مراجعة)؟ */
  multipart: boolean
  parts: string[]
  issues: ReflectIssue[]
  pass: boolean
}

const PART_SPLITTERS = /(?:\s+ثم\s+|\s+و\s+(?:كم|ما|لماذا|كيف|اين|أين|متى)|[؟?]\s*|[.]\s+|؛|;|\s+(?:and\s+(?:why|how|what|where|when))\s+)/u

/** فكك السؤال المركب إلى أجزاء دلالية (≥ جزأين = مركب) */
export const splitQuestionParts = (question: string): string[] => {
  const raw = (question ?? '')
    .split(PART_SPLITTERS)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3)
  // أجزاء بلا فعل سؤال واضح لا تحتسب (مقدمات مثل "لدي سؤال")
  const meaningful = raw.filter((s) => /[\u0600-\u06ff]{3,}|\w{3,}/u.test(s))
  return meaningful.length >= 2 ? meaningful : []
}

/** رموز جزء السؤال (مفاتيح تغطية) */
const partKeys = (part: string): Set<string> =>
  new Set(
    part
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 3 && !/^(?:ما|هل|كم|كيف|لماذا|اين|أين|متى|the|what|how|why|where|when|is|are|and)$/.test(t))
  )

const coverage = (keys: Set<string>, answerLower: string): number => {
  if (keys.size === 0) {
    return 1
  }
  let hit = 0
  for (const k of keys) {
    if (answerLower.includes(k)) hit += 1
  }
  return hit / keys.size
}

/**
 * مراجعة المسودة مقابل السؤال المركب:
 * - جزء بتغطية < 30% → uncovered_part (غالبًا أجاب جزءًا ونسى البقية)
 * - أرقام في الإجابة بلا سياق مصدر (لا "حسبنا/وفق/المصدر/≈/~") → unverified_number
 */
export const reviewDraft = (question: string, draft: string): ReflectVerdict => {
  const parts = splitQuestionParts(question)
  if (parts.length < 2) {
    return { multipart: false, parts: [], issues: [], pass: true }
  }
  const answerLower = (draft ?? '').toLowerCase()
  const issues: ReflectIssue[] = []
  for (const part of parts) {
    const keys = partKeys(part)
    if (coverage(keys, answerLower) < 0.3) {
      issues.push({
        part: part.slice(0, 80),
        kind: 'uncovered_part',
        detail: `part coverage below 30% (${Math.round(coverage(keys, answerLower) * 100)}%)`,
      })
    }
  }
  const numbers = answerLower.match(/\d+(?:[.,]\d+)?/g) ?? []
  const sourced = /(?:حسبنا|حساب|وفق|مصدر|تقريبًا|حوالي|≈|~|بالمتوسط|calculate|computed|source|approx|per\b)/iu.test(answerLower)
  if (numbers.length >= 2 && !sourced) {
    issues.push({
      part: answerLower.slice(0, 60),
      kind: 'unverified_number',
      detail: `${numbers.length} numbers without a verification signal`,
    })
  }
  return { multipart: true, parts, issues, pass: issues.length === 0 }
}
