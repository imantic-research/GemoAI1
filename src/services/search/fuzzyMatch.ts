/**
 * fuzzyMatch — the one in-app search kernel (v3.8.0).
 *
 * Used by the command palette (⌘K), the model picker and the chat-history
 * search. It is a small, dependency-free matcher in the spirit of fzf:
 *
 *  - normalisation: case folding, Latin diacritics (é → e) and the Arabic
 *    forms that users type interchangeably (أ إ آ → ا, ة → ه, ى → ي, ک → ك,
 *    ی → ي, tashkeel and tatweel removed). Every normalised character keeps
 *    the index of the original one, so a match can be highlighted in the text
 *    the user actually sees;
 *  - ranking: exact > prefix > word start (incl. camelCase and `-`, `_`, `/`)
 *    > inner substring > ordered subsequence, with bonuses for consecutive
 *    characters and compact matches and a small preference for shorter targets;
 *  - contract: `fuzzyMatch` returns `null` when the query is not an ordered
 *    subsequence of the target, so callers never render "matches" that are not.
 *
 * Pure string functions only — no DOM, no React — so the unit tests load the
 * module directly.
 */

export type MatchRange = { start: number; end: number }

export type FuzzyMatch = { score: number; ranges: MatchRange[] }

export type FuzzyHit<T> = { item: T; score: number; ranges: MatchRange[] }

type Normalized = {
  text: string
  /** For each normalised character: where its original character starts (UTF-16). */
  origin: number[]
  /** For each normalised character: the UTF-16 length of its original character. */
  length: number[]
  /** For each normalised character: whether it began a camelCase word in the original. */
  camel: boolean[]
  /** The original string, so skipped marks between two matched letters can be bridged. */
  raw: string
}

const SKIPPED_MARK = /[\u0300-\u036F\u064B-\u0652\u0670\u0640]/

const COMBINING_MARK = /[\u0300-\u036F]/
const TASHKEEL = /[\u064B-\u0652\u0670\u0640]/

/** Arabic letters that are spelled several ways but meant the same. */
const ARABIC_FOLDS: Record<string, string> = {
  '\u0623': '\u0627', // أ → ا
  '\u0625': '\u0627', // إ → ا
  '\u0622': '\u0627', // آ → ا
  '\u0671': '\u0627', // ٱ → ا
  '\u0629': '\u0647', // ة → ه
  '\u0649': '\u064A', // ى → ي
  '\u06A9': '\u0643', // ک → ك
  '\u06CC': '\u064A', // ی → ي
  '\u06C0': '\u0647', // ۀ → ه
  '\u06C2': '\u0647', // ۂ → ه
}

const BOUNDARY = new Set([
  ' ', '\t', '\n', '-', '_', '/', '\\', '.', ',', ':', ';', '(', ')', '[', ']', '{', '}',
  "'", '"', '“', '”', '‘', '’', '«', '»', '|', '+', '&', '@', '#', '→', '>', '<', '~', '*', '=',
  '،', '؛', '؟', 'ـ', '‌',
])

const isUpper = (char: string) => char !== char.toLowerCase()
const isLower = (char: string) => char !== char.toUpperCase()

/** Normalises one original character to zero or more normalised characters. */
const foldChar = (char: string): string => {
  const arabic = ARABIC_FOLDS[char]
  if (arabic) return arabic
  if (TASHKEEL.test(char)) return ''
  const decomposed = char.normalize('NFD')
  if (decomposed === char) return char.toLowerCase()
  let out = ''
  for (const piece of decomposed) {
    if (!COMBINING_MARK.test(piece)) out += piece
  }
  return out.toLowerCase()
}

export const normalizeForSearch = (input: string): Normalized => {
  let text = ''
  const origin: number[] = []
  const length: number[] = []
  const camel: boolean[] = []
  let index = 0
  while (index < input.length) {
    const code = input.charCodeAt(index)
    const charLength = code >= 0xd800 && code <= 0xdbff && index + 1 < input.length ? 2 : 1
    const raw = input.slice(index, index + charLength)
    // Case boundaries are read from the original text, before folding hides them.
    const opensWord = index > 0 && isLower(input[index - 1] ?? '') && isUpper(raw)
    const folded = foldChar(raw)
    for (const piece of folded) {
      text += piece
      origin.push(index)
      length.push(charLength)
      camel.push(opensWord)
    }
    index += charLength
  }
  return { text, origin, length, camel, raw: input }
}

/** A match that starts here begins a word: after a separator or at a case change. */
const startsWord = (target: Normalized, position: number): boolean => {
  if (position === 0) return true
  const previous = target.text[position - 1] ?? ''
  const current = target.text[position] ?? ''
  if (BOUNDARY.has(previous)) return true
  if (target.camel[position]) return true
  // letter → digit: a1, v2
  return isLower(previous) && /\d/.test(current)
}

const toRanges = (target: Normalized, positions: number[]): MatchRange[] => {
  const ranges: MatchRange[] = []
  for (const position of positions) {
    const start = target.origin[position] ?? 0
    const end = start + (target.length[position] ?? 1)
    const last = ranges[ranges.length - 1]
    // Bridge letters that only have diacritics between them, so "كِتَاب"
    // highlights as one word instead of four fragments.
    const gap = last ? target.raw.slice(last.end, start) : ''
    const bridged = last !== undefined && gap.length > 0 && [...gap].every((char) => SKIPPED_MARK.test(char))
    if (last && (last.end === start || bridged)) {
      last.end = end
    } else {
      ranges.push({ start, end })
    }
  }
  return ranges
}

/**
 * Scores `query` against `target`. Returns `null` when the characters of the
 * query do not appear in order inside the target.
 */
export const fuzzyMatch = (query: string, target: string): FuzzyMatch | null => {
  const needle = normalizeForSearch(query).text.trim()
  const hay = normalizeForSearch(target)
  const text = hay.text
  if (!needle) return { score: 0, ranges: [] }
  if (!text) return null

  // Contiguous occurrences: exact, prefix, word start, inner substring.
  const contiguous = (position: number): FuzzyMatch => {
    const positions: number[] = []
    for (let i = 0; i < needle.length; i += 1) positions.push(position + i)
    const wordStart = startsWord(hay, position)
    const ratio = needle.length / Math.max(text.length, needle.length)
    let score: number
    if (text === needle) score = 100
    else if (position === 0) score = 86 + ratio * 6
    else if (wordStart) score = 74 + ratio * 6
    else score = 52 + ratio * 6
    if (position + needle.length === text.length) score += 2
    return { score, ranges: toRanges(hay, positions) }
  }

  let best: FuzzyMatch | null = null
  let from = text.indexOf(needle)
  while (from !== -1) {
    const candidate = contiguous(from)
    if (!best || candidate.score > best.score) best = candidate
    from = text.indexOf(needle, from + 1)
    if (!best || best.score >= 90) break
  }
  if (best) return best

  // Ordered subsequence with gaps: every query character must be found in order.
  const positions: number[] = []
  let cursor = 0
  for (const char of needle) {
    const found = text.indexOf(char, cursor)
    if (found === -1) return null
    positions.push(found)
    cursor = found + 1
  }
  let score = 18 + (needle.length / Math.max(text.length, needle.length)) * 8
  let consecutive = 0
  for (let i = 0; i < positions.length; i += 1) {
    const position = positions[i]!
    if (i > 0) {
      if (position === positions[i - 1]! + 1) {
        consecutive += 1
        score += 3
      } else {
        score -= Math.min(4, position - positions[i - 1]! - 1) * 0.5
      }
    }
    if (startsWord(hay, position)) score += 4
  }
  score += Math.min(12, consecutive * 1.5)
  return { score, ranges: toRanges(hay, positions) }
}

/**
 * Ranks `items` by `fuzzyMatch` on the text returned by `getText`. Results come
 * back best first; equal scores keep their original order (a stable sort), so
 * an empty query simply returns the items unchanged.
 */
export const fuzzySearch = <T>(
  query: string,
  items: ReadonlyArray<T>,
  getText: (item: T) => string,
  limit = Infinity
): FuzzyHit<T>[] => {
  const ranked: Array<FuzzyHit<T> & { index: number }> = []
  items.forEach((item, index) => {
    const match = fuzzyMatch(query, getText(item))
    if (match) ranked.push({ item, score: match.score, ranges: match.ranges, index })
  })
  const needle = normalizeForSearch(query).text.trim()
  if (needle) {
    ranked.sort((a, b) => b.score - a.score || a.index - b.index)
  }
  return ranked.slice(0, limit).map(({ item, score, ranges }) => ({ item, score, ranges }))
}

/** Splits `text` into plain and matched parts so a caller can highlight ranges. */
export const highlightParts = (text: string, ranges: MatchRange[]): Array<{ text: string; match: boolean }> => {
  const parts: Array<{ text: string; match: boolean }> = []
  let cursor = 0
  for (const range of ranges) {
    const start = Math.max(cursor, Math.min(range.start, text.length))
    const end = Math.max(start, Math.min(range.end, text.length))
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false })
    if (end > start) parts.push({ text: text.slice(start, end), match: true })
    cursor = end
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false })
  return parts
}

/**
 * Finds every contiguous occurrence of `query` in `text` after normalisation
 * and reports each one in original string indices. Used for long documents
 * where only a whole phrase counts as a hit.
 */
export const findNormalizedAll = (text: string, query: string, maxHits = 50): MatchRange[] => {
  const needle = normalizeForSearch(query).text.trim()
  if (!needle) return []
  const hay = normalizeForSearch(text)
  const ranges: MatchRange[] = []
  let from = hay.text.indexOf(needle)
  while (from !== -1 && ranges.length < maxHits) {
    const positions: number[] = []
    for (let i = 0; i < needle.length; i += 1) positions.push(from + i)
    ranges.push(toRanges(hay, positions)[0]!)
    from = hay.text.indexOf(needle, from + 1)
  }
  return ranges
}
