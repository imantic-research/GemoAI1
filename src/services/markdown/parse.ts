import type { Node as MdAstNode, Nodes, Parent, RootContent, Root, Text } from 'mdast'
import { findAndReplace } from 'mdast-util-find-and-replace'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-llm-math'
import type { Source } from '../chat/view.js'

/** 正文里的 [citation:N]，已换成对应来源 */
export interface CitationNode extends MdAstNode {
  type: 'citation'
  source: Source
}

declare module 'mdast' {
  interface RootContentMap {
    citation: CitationNode
  }

  interface PhrasingContentMap {
    citation: CitationNode
  }
}

const text = (value: string): Text => ({ type: 'text', value })

// ---------- v1.48.1：未闭合代码围栏自动补全（根修用户截图的界面损坏） ----------
// 生产实测：模型写 ```html 后忘了闭合（或流式截断在围栏中间）——旧实现把
// 之后的所有正文都吞进一张巨型代码卡，标题/列表/表格全部消失（«إغلاق الكود
// تلقائياً إذا نسي النموذج إغلاقها، لمنع خراب الواجهة»）。契约：
// - 逐行扫描围栏定界符（``` 或 ~~~，≤3 空格缩进），状态翻转计数；
// - 结束时仍处于打开态 → 按开栏字符补一行同款闭合围栏（``` 对 ```，~~~ 对 ~~~）；
// - 已闭合的文本零变化（幂等 —— 补全只发生在真正未闭合时）；
// - 围栏内的围栏字符串行（如 ```` 内含 ```）由缩进/长度判定保持安全。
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
    // 闭合围栏 = 与开栏同字符且长度 ≥ 开栏长度；不同字符/长度不足 = 内容行
    if (opener !== null && marker[0] === opener[0] && marker.length >= opener.length) {
      opener = null
    } else if (opener === null) {
      opener = marker
    }
  }
  if (opener === null) {
    return input
  }
  // 闭合围栏 = 与开栏同字符同长度（4 反引号开栏必须 ≥4 反引号才能闭合 —— CommonMark 规则）
  const closing = opener
  return `${input.replace(/\s+$/, '')}\n${closing}`
}

// ---------- v1.42.0：散文围栏展开（根修用户截图问题） ----------
// 生产实测：模型把 Markdown 回答整段包进 ```text（或不带语言标注）围栏时，
// 旧实现渲染成「text 生代码卡」，## / ** / --- 全部原样露出 —— 用户看到的
// 就是「聊天区 Markdown 没渲染」。契约：
// - 显式散文语言（text / txt / plain / markdown / md）→ 内容按 Markdown 重新
//   解析并展开为正文块（标题、列表、表格全部正常渲染）；
// - 无语言标注的围栏 → 仅当内容「像散文」才展开（真代码默认无标注，不冒险）；
//   判定：≥2 行非空、过半行命中 Markdown 块记号、零行命中代码信号。
// - 嵌套散文围栏最多展开两层（防递归），更深的按字面文本保留。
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

const markdownExtensions = () => [
  // codeIndented 语法导致有前导空格的列表无法正常渲染
  { ...gfm(), disable: { null: ['codeIndented'] } },
  math({ singleDollarTextMath: true }),
]

const unwrapProseFence = (value: string, depth: number): RootContent[] => {
  if (value.trim().length === 0) {
    return []
  }
  if (depth >= 2) {
    return [text(value)]
  }
  const inner = fromMarkdown(value, {
    extensions: markdownExtensions(),
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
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
 * 解析正文，并把渲染器不单独处理的节点提前换掉，渲染时无需再读原文：
 * - 传入 sources 时，[citation:N] 换成角标节点，找不到来源的直接去掉
 * - disableLink 时链接只保留文字
 * - 删除线保留原样的 ~ 定界符，脚注、引用式链接与定义显示原文
 */
export function toMdAst(
  rawInput: string,
  { sources, disableLink }: { sources: Source[] | undefined; disableLink: boolean }
): Root {
  // v1.48.1：解析前自动补全未闭合围栏 —— 流式中途与最终渲染同一保险，
  // 模型漏关 ``` 时正文不再被吞进代码卡（已闭合文本零变化）。
  const input = ensureClosedFences(rawInput)
  const ast = fromMarkdown(input, {
    extensions: markdownExtensions(),
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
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
  const raw = (node: Nodes) => input.slice(node.position?.start.offset, node.position?.end.offset)
  // 先处理子节点，再按需把当前节点换成若干节点
  const simplify = (node: Nodes): Nodes[] => {
    if ('children' in node) {
      ;(node as Parent).children = node.children.flatMap(simplify) as RootContent[]
    }
    switch (node.type) {
      case 'link':
        return disableLink ? node.children : [node]
      case 'delete': {
        // 解析器保证首尾定界符等长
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
        // v1.42.0：散文围栏展开 —— text/plain/markdown 围栏（及无标注但内容像
        // 散文的围栏）按 Markdown 正文渲染，不再露出 ## / ** 记号（真代码围栏零变化）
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
