import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { findAndReplace } from 'mdast-util-find-and-replace'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'

export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

export interface HighlightNode extends MdAstNode {
  type: 'highlight'
  value: string
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
    highlight: HighlightNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
    highlight: HighlightNode
  }
}

const text = (value: string): Text => ({ type: 'text', value })

const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})/

export const ensureClosedFences = (input: string): string => {
  if (!input.includes('```') && !input.includes('~~~')) {
    return input
  }
  let opener: string | null = null
  for (const line of input.split('\n')) {
    const match = FENCE_LINE_RE.exec(line)
    if (!match) {
      continue
    }
    const marker = match[1] ?? ''
    if (opener !== null && marker[0] === opener[0] && marker.length >= opener.length) {
      opener = null
    } else if (opener === null) {
      opener = marker
    }
  }
  if (opener === null) {
    return input
  }
  const closing = opener
  return `${input.replace(/\s+$/, '')}\n${closing}`
}

const PROSE_FENCE_LANGS = new Set(['text', 'txt', 'plain', 'markdown', 'md'])

const looksLikeProse = (value: string): boolean => {
  const lines = value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length < 2) {
    return false
  }
  const mdSignals = lines.filter(
    (line) =>
      /^(#{1,6}\s|[-*]\s|\d+[.)]\s|>\s)/.test(line) || /\*\*[^*]+\*\*/.test(line)
  )
  const codeSignals = lines.filter(
    (line) =>
      /[;{}]|\b=>\b|^import\s|^from\s|^def\s|^function\s|^class\s|^\s*(const|let|var|return|if|for|while)\b/.test(
        line
      )
  )
  return mdSignals.length >= Math.ceil(lines.length / 2) && codeSignals.length === 0
}

/**
 * v2.9.1 (R3-render) — الإضافات تُبنى مرة واحدة لا في كل تحليل. micromark
 * يبني محللاً جديداً لكل نداء أصلاً، وكان بناء كائني الإضافة (GFM + math)
 * يُكرر معه في كل إطار بث. الكائنات تعريفات صيغة بلا حالة — إعادة استخدامها
 * آمنة، والقائمة مجمّدة ضد أي تعديل عرضي.
 */
const EXTENSIONS = [{ ...gfm(), disable: { null: ['codeIndented'] } }, math({ singleDollarTextMath: true })]
const MDAST_EXTENSIONS = [gfmFromMarkdown(), mathFromMarkdown()]

const markdownExtensions = () => EXTENSIONS

const unwrapProseFence = (value: string, depth: number): RootContent[] => {
  if (value.trim().length === 0) {
    return []
  }
  if (depth >= 2) {
    return [text(value)]
  }
  const inner = fromMarkdown(value, {
    extensions: markdownExtensions(),
    mdastExtensions: MDAST_EXTENSIONS,
  })
  return inner.children.flatMap((child): RootContent[] => {
    if (child.type === 'code') {
      const lang = (child.lang ?? '').toLowerCase().trim()
      if (PROSE_FENCE_LANGS.has(lang) || (!lang && looksLikeProse(child.value))) {
        return unwrapProseFence(child.value, depth + 1)
      }
      return [child]
    }
    return [child]
  })
}

/**
 * v2.9.1 (R3-render) — تحليل تزايدي آمن للبث.
 *
 * القياس أولاً: تحليل مستند 2KB = 21ms و10KB = 44ms و40KB = 180ms على آلة
 * التطوير هذه. إعادة تحليل النص كاملاً لكل توكن تعني مئات المللي ثانية
 * لكل رد طويل — وهذا هو جذر «ثقل Markdown» المُبلَّغ عنه.
 *
 * الطريقة: تُحفظ شجرة «رأس مستقر» ينتهي عند سطر فارغ خارج أي كتلة كود،
 * ثم يُحلَّل الذيل المتغيّر فقط ويُضمّ إلى أطفال الرأس. الأمان مشروط، وأي
 * شرط لا يتحقق يعود إلى التحليل الكامل:
 *   1. لا تعريفات مراجع ([x]: url) في المستند — التعريف اللاحق يغيّر معنى
 *      الروابط السابقة، فلا يمكن فصل الرأس.
 *   2. الرأس ينتهي عند سطر فارغ خارج أي سياج كود مغلق/مفتوح.
 *   3. آخر كتلة في الرأس ليست قائمة/اقتباس/تعريف (يمكن أن تبتلع ما بعدها
 *      عبر فاصل سطر فارغ فتُدمج في كتلة واحدة).
 *   4. أول سطر ذي معنى في الذيل لا يبدأ بقائمة، اقتباس، جدول، مسافة بادئة،
 *      أو علامة عنوان setext (= أو -) — كلها تغيّر معنى ما قبلها.
 *   5. طول الذيل محدود؛ عند تجاوزه يُعاد بناء الرأس من التحليل الكامل.
 *
 * الإثبات: tests/markdown-stream.test.mjs يقارن ناتج هذا المسار بناتج
 * toMdAst الكامل على *كل بادئة* من مجموعة نصوص (قوائم فضفاضة، اقتباسات،
 * جداول، سياجات، HTML، setext، مراجع، رياضيات) مع تطبيع المواضع.
 */
export type IncrementalParseCache = {
  /** نص الرأس المستقر — يجب أن يبقى بادئة حرفية للنص التالي */
  head: string
  /** بصمة الخيارات: تغيّرها يُبطل الشجرة المحفوظة */
  variant: string
  ast: Root
}

/** تعريف مرجع في أي مكان يجعل الرأس غير قابل للفصل. */
const REF_DEFINITION_RE = /^[ \t]{0,3}\[[^\]\n]+\]:/m
/** كتل يمكن أن تبتلع ما بعدها عبر سطر فارغ. */
const UNSAFE_HEAD_BLOCKS = new Set(['list', 'blockquote', 'listItem', 'footnoteDefinition', 'definition'])
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/

const variantOf = (options: { sources: Source[] | undefined; disableLink: boolean }): string =>
  `${options.disableLink ? 'nolink' : 'link'}|${JSON.stringify(
    options.sources?.map((source) => [
      source.index,
      source.url,
      source.title,
      source.siteName,
      source.publishedAt,
      source.snippet,
      source.siteIcon,
    ]) ?? null
  )}`

/** أول سطر ذي معنى في الذيل — يجب ألا يغيّر معنى الكتلة السابقة. */
const isSafeTailStart = (tail: string): boolean => {
  const firstLine = tail.split('\n').find((line) => line.trim() !== '')
  if (firstLine === undefined) {
    return false
  }
  if (/^[ \t]/.test(firstLine)) {
    return false
  }
  return !/^(?:[-*+][ \t]|\d{1,9}[.)][ \t]|>|\||=+[ \t]*$|-+[ \t]*$)/.test(firstLine)
}

/** كل مواضع نهايات الأسطر الفارغة خارج أي سياج كود. */
const blankLineBoundaries = (input: string): number[] => {
  const boundaries: number[] = []
  let fence: string | null = null
  let offset = 0
  for (const line of input.split('\n')) {
    const fenceMatch = FENCE_LINE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? ''
      if (fence === null) {
        fence = marker
      } else if (marker[0] === fence[0] && marker.length >= fence.length) {
        fence = null
      }
    } else if (fence === null && line.trim() === '') {
      boundaries.push(offset + line.length + 1)
    }
    offset += line.length + 1
  }
  return boundaries
}

/** يبني ذاكرة رأس صالحة من شجرة كاملة، أو null إن لم توجد نقطة فصل آمنة. */
const buildIncrementalCache = (
  input: string,
  ast: Root,
  variant: string
): IncrementalParseCache | null => {
  const children = ast.children
  for (const boundary of [...blankLineBoundaries(input)].reverse()) {
    if (boundary <= 0 || boundary >= input.length) {
      continue
    }
    const head = input.slice(0, boundary)
    if (!isSafeTailStart(input.slice(boundary))) {
      continue
    }
    let headEnd = 0
    let straddles = false
    for (const child of children) {
      const start = child.position?.start.offset ?? Number.NaN
      const end = child.position?.end.offset ?? Number.NaN
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        straddles = true
        break
      }
      if (start >= boundary) {
        break
      }
      if (end > boundary) {
        straddles = true
        break
      }
      headEnd = end
    }
    if (straddles || headEnd === 0) {
      continue
    }
    const headChildren = children.filter(
      (child) => (child.position?.end.offset ?? Number.POSITIVE_INFINITY) <= boundary
    )
    const last = headChildren.at(-1)
    if (!last || UNSAFE_HEAD_BLOCKS.has(last.type)) {
      continue
    }
    return { head, variant, ast: { ...ast, children: headChildren } }
  }
  return null
}

/**
 * المسار الذي تستخدمه الواجهة: يعيد الشجرة وذاكرة الرأس للنداء التالي.
 * أي شك في الأمان = تحليل كامل (النتيجة صحيحة دائماً، الكلفة فقط).
 */
export const toMdAstIncremental = (
  rawInput: string,
  options: { sources: Source[] | undefined; disableLink: boolean },
  previous: IncrementalParseCache | null,
  maxTailChars = 4000
): { ast: Root; cache: IncrementalParseCache | null } => {
  const refsUnsafe = REF_DEFINITION_RE.test(rawInput)
  if (
    previous &&
    previous.variant === variantOf(options) &&
    !refsUnsafe &&
    previous.head.length > 0 &&
    rawInput.startsWith(previous.head) &&
    rawInput.length - previous.head.length <= maxTailChars
  ) {
    const tail = rawInput.slice(previous.head.length)
    if (isSafeTailStart(tail)) {
      const tailAst = toMdAst(tail, options)
      return {
        ast: { ...previous.ast, children: [...previous.ast.children, ...tailAst.children] },
        cache: previous,
      }
    }
  }
  const ast = toMdAst(rawInput, options)
  return {
    ast,
    cache: refsUnsafe ? null : buildIncrementalCache(rawInput, ast, variantOf(options)),
  }
}

export function toMdAst(
  rawInput: string,
  { sources, disableLink }: { sources: Source[] | undefined; disableLink: boolean }
): Root {
  const input = ensureClosedFences(rawInput)
  const ast = fromMarkdown(input, {
    extensions: markdownExtensions(),
    mdastExtensions: MDAST_EXTENSIONS,
  })
  if (sources) {
    const sourcesByIndex = new Map(sources.map((source) => [source.index, source]))
    findAndReplace(
      ast,
      [
        /\[citation:(\d+)\]/g,
        (_: string, index: string): CitationNode | '' => {
          const source = sourcesByIndex.get(Number(index))
          return source ? { type: 'citation', source } : ''
        },
      ],
      { ignore: ['linkReference'] }
    )
  }
  if (rawInput.includes('==')) {
    findAndReplace(
      ast,
      [
        /==(?=\S)([^=\n]{1,160}?\S)==/g,
        (_: string, value: string): HighlightNode | '' => {
          const trimmed = value.trim()
          return trimmed ? { type: 'highlight', value: trimmed } : ''
        },
      ],
      { ignore: ['code', 'inlineCode', 'link', 'linkReference', 'definition'] }
    )
  }
  const raw = (node: Nodes) => input.slice(node.position?.start.offset, node.position?.end.offset)
  const simplify = (node: Nodes): Nodes[] => {
    if ('children' in node) {
      ;(node as Parent).children = node.children.flatMap(simplify) as RootContent[]
    }
    switch (node.type) {
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete': {
        const delimiter = raw(node).match(/^~+/)?.[0] ?? ''
        return [text(delimiter), ...node.children, text(delimiter)]
      }
      case 'footnoteReference':
      case 'imageReference':
      case 'linkReference':
        return [text(raw(node))]
      case 'footnoteDefinition':
      case 'definition':
        return [{ type: 'paragraph', children: [text(raw(node))] }]
      case 'code': {
        const lang = (node.lang ?? '').toLowerCase().trim()
        if (PROSE_FENCE_LANGS.has(lang) || (!lang && looksLikeProse(node.value))) {
          return unwrapProseFence(node.value, 0)
        }
        return [node]
      }
      default:
        return [node]
    }
  }
  simplify(ast)
  return ast
}
