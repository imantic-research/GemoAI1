/**
 * Composer mention contract — one place that parses mention tokens and turns
 * them into a durable turn intent.
 *
 * v2.13 — unified search entry points (one parser, three triggers):
 *  1. Mention tokens: `@web` / `@research` → quick search, `@deepresearch`
 *     (or the Deep Research composer chip) → full deep research.
 *  2. Natural language: an explicit search request in the message itself —
 *     «ابحث عن…», «بحث لي عن…», «search for…», «google it» — always triggers
 *     a quick web search, even with the Settings → General → Web search
 *     toggle off (explicit user intent wins, same as Claude).
 *  3. The Settings → General → Web search toggle: when on, every turn runs
 *     with the web toolset declared so the model can search on its own
 *     (wired in stream/context.ts, not here).
 *
 * Unknown tokens (`@3d`, `@plugin`, `@plan`, …) are plain text: they are never
 * stripped from the message and activate nothing. Natural-language search
 * phrases are never stripped either — the model still sees the full question,
 * and the search layer extracts the query itself.
 */

export type SearchMode = 'quick' | 'deep'

export type ParsedTurnMentions = {
  /** Message text with recognised mention tokens removed. */
  messageText: string
  toolsRequested: boolean
  searchMode: SearchMode | null
}

const TURN_MENTION_RE = /@(?:deepresearch|research|web|tools?)\b\s*/gi

const TOOLS_RE = /@tools?\b/i
const DEEP_RE = /@deepresearch\b/i
const QUICK_RE = /@(?:web|research)\b/i

/**
 * توحيد خفيف للعربية قبل مطابقة نوايا البحث: همزات، تاء مربوطة، شدّة —
 * حتى يُلتقط «ابحث» و«ابحَث» و«بحث عميق» بالصيغ كلها.
 */
const normalizeArabicIntent = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')

// ملاحظة جوهرية: \\b في JavaScript يعتبر الحروف العربية حروفاً غير كلمية
// فلا يعمل كحد كلمة معها — كل الحدود العربية تُبنى عبر ARABIC_BOUNDARY
// (أي حرف غير أبجدي رقمي، أو بداية النص) أو مطابقة جزئية صريحة.
const ARABIC_BOUNDARY = String.raw`(?:^|[^\p{L}\p{N}])`

/** طلب بحث عميق صريح بالعربية: «اعمل لي بحث عميق»، «بحث عميق عن…» */
const DEEP_ARABIC_RE = new RegExp(
  `${ARABIC_BOUNDARY}(?:اعمل|اعملي|سوي|سووي|ابدا)\\s+(?:لي\\s+)?بحث\\s+عميق|${ARABIC_BOUNDARY}بحث\\s+عميق\\s+(?:عن|حول|لل|ل|في)|^بحث\\s+عميق`,
  'iu'
)

/** طلب بحث عميق صريح بالإنجليزية: «do a deep research on…»، «deep research X» في البداية */
const DEEP_ENGLISH_RE =
  /\b(?:do|run|perform|conduct)\s+(?:a\s+|an\s+)?deep\s+research\b|^\s*deep\s+research\s+\S/i

/**
 * أمر بحث سريع بالعربية: «ابحث» (مطابقة جزئية — لا تظهر داخل كلمة عربية
 * أخرى)، و«بحث/دور/سيرش» متبوعة بملحق طلب مع حدود عربية صحيحة.
 * «البحث عن…» (اسم مفهوم بأداة التعريف) لا يُشغّل شيئاً — الأسئلة
 * المفاهيمية تبقى محادثة عادية بلا بحث مفروض.
 */
const QUICK_ARABIC_RE = new RegExp(
  `ابحث|${ARABIC_BOUNDARY}(?:بحث|دور|سيرش)\\s+(?:لي|عن|علي|حول|في)\\s`,
  'iu'
)

/** أمر بحث سريع بالإنجليزية: «search for/about», «search the web», «google it», «look up» */
const QUICK_ENGLISH_RE =
  /\bsearch\s+(?:the\s+)?(?:web|internet|net)\b|\bsearch\s+(?:for|about|on)\b|\bsearch\s*:\s*\S|\bgoogle\s+(?:it|this|that|these|those|for|about)\b|\blook\s+up\b|\bdo\s+(?:a\s+)?web\s?search\b/i

/**
 * v2.13 — كشف نية البحث من نص الرسالة نفسها (لا من أوسمة).
 * يعيد 'deep' للأمر العميق الصريح فقط، و'quick' لأمر البحث الواضح؛
 * الأسئلة المفاهيمية («ما هو البحث العميق؟») لا تُشغّل شيئاً.
 */
export const detectSearchIntent = (raw: string): SearchMode | null => {
  const text = normalizeArabicIntent(raw)
  if (DEEP_ARABIC_RE.test(text) || DEEP_ENGLISH_RE.test(text)) {
    return 'deep'
  }
  if (QUICK_ARABIC_RE.test(text) || QUICK_ENGLISH_RE.test(text)) {
    return 'quick'
  }
  return null
}

export const parseTurnMentions = (
  raw: string,
  toolChip?: 'deepresearch' | null,
): ParsedTurnMentions => {
  const text = `${toolChip === 'deepresearch' ? '@deepresearch ' : ''}${raw}`
  const toolsRequested = TOOLS_RE.test(text)
  const tokenMode: SearchMode | null = DEEP_RE.test(text) ? 'deep' : QUICK_RE.test(text) ? 'quick' : null
  const stripped = text.replace(TURN_MENTION_RE, ' ').replace(/\s{2,}/g, ' ').trim()
  // أوسمة @ لها الأولوية؛ بدونها، طلب البحث الصريح بنص الرسالة يُشغّل البحث.
  // العبارات الطبيعية لا تُحذف من النص — النموذج يرى السؤال كاملاً.
  const searchMode: SearchMode | null = tokenMode ?? detectSearchIntent(raw)
  return {
    messageText: stripped || raw.trim(),
    toolsRequested,
    searchMode,
  }
}

export type TurnIntentFlags = {
  tools: boolean
  searchMode: SearchMode | null
}

/** Intent for a brand-new turn. */
export const intentFromMentions = (parsed: ParsedTurnMentions): TurnIntentFlags => ({
  tools: parsed.toolsRequested,
  searchMode: parsed.searchMode,
})

/** Search mode of an existing reply (legacy replies without a mode were quick). */
export const searchModeOfReply = (reply?: {
  search?: boolean
  searchMode?: SearchMode
} | null): SearchMode | null => {
  if (!reply || reply.search !== true) {
    return null
  }
  return reply.searchMode ?? 'quick'
}

/**
 * Intent after an edit / regenerate / retry.
 *
 * Explicit mention tokens or a natural-language search request in the edited
 * text win. When the text carries neither, the previous turn's intent is kept
 * so editing a message never silently drops tools or search.
 */
export const inheritTurnIntent = (input: {
  parsed: ParsedTurnMentions
  previousTools: boolean
  previousSearchMode: SearchMode | null
}): TurnIntentFlags => {
  const explicit = input.parsed.toolsRequested || input.parsed.searchMode !== null
  if (explicit) {
    return intentFromMentions(input.parsed)
  }
  return {
    tools: input.previousTools,
    searchMode: input.previousSearchMode,
  }
}
