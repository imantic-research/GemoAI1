/**
 * Contradictions（v1.18.0 · كشف التناقض — طبقة الذاكرة فوقية）:
 * يتجاوز newer-wins القائم (تقاطع نصي 0.85) بكشف دلالي خفيف حتمي: موضوع واحد +
 * مسند متضارب (نفي مباشر، قيمة رقمية مختلفة، تفضيل معكوس) — ثم سلسلة supersedes:
 * القديم لا يُحذف، يوسم بمُعوِّض وتبقى سلسلة التاريخ للعرض في Memory Studio v2.
 */

export type ContradictionKind = 'negation' | 'value_conflict' | 'preference_flip'

export type Contradiction = {
  kind: ContradictionKind
  /** ذكرى جديدة (تُقبل) وذكرى قديمة (توسم supersededBy) */
  newerId: string
  olderId: string
  /** سبب كاشف لعرضه في الاستوديو */
  detail: string
}

export type ContradictionEntryLike = {
  id: string
  content: string
  category: string
  createdAt: number
  pinned?: boolean
  /** وسوم التاريخ من دورات سابقة */
  supersededBy?: string
}

/**
 * أزواج نفي: إيجاب/نفي متقابلة بالعربية والإنجليزية والصينية.
 * حذر مهم: \b في JS لا يعمل مع الحروف العربية (ليست \w) — لذلك الإيجاب العربي
 * يستخدم نظرة سلبية خلفية (?<!لا\s) كي لا يطابق «يستخدم» داخل «لا يستخدم»،
 * والإيجاب الإنجليزي يبقى مقيّدًا بـ\b (حروف لاتينية = \w).
 */
const NEGATION_PAIRS: [RegExp, RegExp][] = [
  [
    /(?<!لا\s)(?:يستخدم|نستخدم)|\buses?\b|\bis using\b|使用/u,
    /لا\s*(?:يستخدم|نستخدم)|(?:doesn'?t|does not)\s+use|\bdislikes?\b|不使用/u,
  ],
  [
    /(?<!لا\s)يفضل|\bprefers?\b|喜欢/u,
    /لا\s*يفضل|يكره|(?:doesn'?t|does not)\s+prefer|\bdislikes?\b|不喜欢/u,
  ],
  [
    /مفعلة?|\benabled\b|已启用/u,
    /معطل|مقفل|\bdisabled\b|已禁用/u,
  ],
]

/** الرقم الأول في النص (لصراع القيم: نسختان مختلفتان لنفس الحقيقة) */
const firstNumber = (text: string): number | null => {
  const m = text.match(/(?:^|[^\p{L}\d])(\d+(?:[.,]\d+)?)/u)
  return m ? Number(m[1].replace(',', '.')) : null
}

/** مفاتيح الموضوع: رموز ملتقطة (كيانات/أسماء/ما بعد قرار:) للمطابقة التقريبية */
const subjectKeys = (text: string): Set<string> => {
  const keys = new Set<string>()
  for (const m of text.matchAll(/[«"]([^«»"]{2,40})[»"]/gu)) keys.add(m[1].trim().toLowerCase())
  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9._-]{2,20}\b/g)) keys.add(m[0].toLowerCase())
  for (const m of text.matchAll(/[\u0600-\u06ff]{3,12}/g)) keys.add(m[0])
  return keys
}

const overlap = (a: Set<string>, b: Set<string>): number => {
  let hit = 0
  for (const k of a) if (b.has(k)) hit += 1
  return hit
}

/**
 * كشف تناقض ذكرى جديدة مقابل البنك القديم (بدون pinned — المراسي محصنة كما في
 * v1.17، ودون الموسومة مسبقًا). يعيد أول تناقض لكل قديمة (الأقوى) — حتمي بالترتيب.
 */
export const detectContradictions = (
  newer: ContradictionEntryLike,
  bank: readonly ContradictionEntryLike[]
): Contradiction[] => {
  const out: Contradiction[] = []
  const newKeys = subjectKeys(newer.content)
  if (newKeys.size === 0) {
    return out
  }
  for (const old of bank) {
    if (old.id === newer.id || old.pinned || old.supersededBy) {
      continue
    }
    if (old.category !== newer.category) {
      continue
    }
    const oldKeys = subjectKeys(old.content)
    // موضوع مشترك مطلوب (مفتاحان أو 40% تقاطع) — لا تناقض بين موضوعين مختلفين
    if (overlap(newKeys, oldKeys) < 2 && overlap(newKeys, oldKeys) / Math.max(1, oldKeys.size) < 0.4) {
      continue
    }
    // 1) نفي مباشر
    for (const [pos, neg] of NEGATION_PAIRS) {
      if ((pos.test(newer.content) && neg.test(old.content)) || (neg.test(newer.content) && pos.test(old.content))) {
        out.push({
          kind: 'negation',
          newerId: newer.id,
          olderId: old.id,
          detail: `direct negation: "${old.content.slice(0, 60)}" ↔ "${newer.content.slice(0, 60)}"`,
        })
        break
      }
    }
    if (out.some((c) => c.olderId === old.id)) {
      continue
    }
    // 2) صراع قيمة رقمية على نفس الموضوع
    const nNew = firstNumber(newer.content)
    const nOld = firstNumber(old.content)
    if (nNew !== null && nOld !== null && Math.abs(nNew - nOld) > 1e-9) {
      out.push({
        kind: 'value_conflict',
        newerId: newer.id,
        olderId: old.id,
        detail: `value ${nOld} → ${nNew}`,
      })
      continue
    }
    // 3) انقلاب تفضيل (قديم يفضل A / جديد يرفض A أو العكس) — يغطيه النفي غالبًا
    for (const [pos, neg] of NEGATION_PAIRS) {
      if (pos.test(old.content) && neg.test(newer.content) && overlap(newKeys, oldKeys) >= 2) {
        out.push({
          kind: 'preference_flip',
          newerId: newer.id,
          olderId: old.id,
          detail: `preference flip on shared subject`,
        })
        break
      }
    }
  }
  return out
}

/**
 * سلسلة supersedes: يوسم القديم (لا حذف) ويربط الرسم المعرفي لاحقًا بحافة
 * supersedes — التاريخ يبقى للعرض والتراجع.
 */
export const applySupersede = <T extends ContradictionEntryLike>(
  bank: T[],
  contradiction: Contradiction
): T[] =>
  bank.map((entry) =>
    entry.id === contradiction.olderId ? { ...entry, supersededBy: contradiction.newerId } : entry
  )
