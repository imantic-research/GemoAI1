import type { BlockContent, Blockquote, DefinitionContent, Paragraph, PhrasingContent, Table } from 'mdast'

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export type ParsedCallout = {
  kind: CalloutKind
  title: string
  bodyNodes: Array<BlockContent | DefinitionContent>
}

const CALLOUT_TITLES: Record<CalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\r?\n|$)/i

/** Extract plain readable text recursively from mdast phrasing nodes. */
export const extractAstText = (nodes: PhrasingContent[] | undefined): string => {
  if (!nodes || nodes.length === 0) {
    return ''
  }
  const parts: string[] = []
  for (const node of nodes) {
    if ('value' in node && typeof node.value === 'string') {
      parts.push(node.value)
    } else if (node.type === 'break') {
      parts.push(' ')
    } else if ('children' in node && Array.isArray(node.children)) {
      parts.push(extractAstText(node.children as PhrasingContent[]))
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** Extract a normalized header+rows string matrix from an mdast table node. */
export const extractTableMatrix = (table: Table): string[][] => {
  const rows = table.children ?? []
  if (rows.length === 0) {
    return []
  }
  const colCount = rows.reduce((max, row) => Math.max(max, row.children?.length ?? 0), 0)
  return rows.map((row) =>
    Array.from({ length: colCount }, (_, index) => {
      const cell = row.children?.[index]
      return cell ? extractAstText(cell.children) : ''
    })
  )
}

/** Serialize a string matrix back into clean GFM Markdown table syntax. */
export const tableToMarkdown = (matrix: string[][]): string => {
  if (matrix.length === 0) {
    return ''
  }
  const escapeCell = (cell: string) => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
  const header = matrix[0].map(escapeCell)
  const sep = header.map(() => '---')
  const body = matrix.slice(1).map((row) => `| ${row.map(escapeCell).join(' | ')} |`)
  return [`| ${header.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...body].join('\n')
}

/** Serialize a string matrix into RFC-4180 CSV with proper quote escaping. */
export const tableToCsv = (matrix: string[][]): string => {
  if (matrix.length === 0) {
    return ''
  }
  const escapeCsvCell = (cell: string) => {
    const normalized = cell.replace(/\r?\n/g, ' ')
    if (/[",]/.test(normalized)) {
      return `"${normalized.replace(/"/g, '""')}"`
    }
    return normalized
  }
  return matrix.map((row) => row.map(escapeCsvCell).join(',')).join('\n')
}

/**
 * Parse GitHub-style admonition syntax inside a blockquote:
 * > [!NOTE]
 * > Helpful detail...
 * Returns null for ordinary blockquotes so they stay clean and unboxed.
 */
export const parseCalloutBlockquote = (node: Blockquote): ParsedCallout | null => {
  const first = node.children?.[0]
  if (!first || first.type !== 'paragraph') {
    return null
  }
  const firstChild = first.children?.[0]
  if (!firstChild || firstChild.type !== 'text') {
    return null
  }
  const match = firstChild.value.match(CALLOUT_RE)
  if (!match) {
    return null
  }
  const kind = match[1].toLowerCase() as CalloutKind
  const remainder = firstChild.value.slice(match[0].length)
  const restFirstChildren = remainder
    ? [{ ...firstChild, value: remainder }, ...first.children.slice(1)]
    : first.children.slice(1)
  const cleanedFirst: Paragraph | null =
    restFirstChildren.length > 0 ? { ...first, children: restFirstChildren } : null
  const bodyNodes: Array<BlockContent | DefinitionContent> = cleanedFirst
    ? [cleanedFirst, ...node.children.slice(1)]
    : node.children.slice(1)
  return {
    kind,
    title: CALLOUT_TITLES[kind],
    bodyNodes,
  }
}
