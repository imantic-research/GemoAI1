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

const markdownExtensions = () => [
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
