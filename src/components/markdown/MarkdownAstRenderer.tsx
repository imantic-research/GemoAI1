import { createElement, Fragment, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import type {
  BlockContent,
  DefinitionContent,
  List as ListNode,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { CitationLink } from '../search/CitationLink.js'
import { CodeBlock } from './CodeBlock.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { INTERACTIVE_FENCE, parseInteractiveSpec, type InteractiveSpec } from '../../services/chat/interactive.js'
import { InteractiveCards } from '../messages/InteractiveCards.js'
import { generateWordClass } from '../ui/text-generate-effect.js'

const interactiveSpecCache = new Map<string, InteractiveSpec | null>()
const parseInteractiveSpecCached = (raw: string): InteractiveSpec | null => {
  const cached = interactiveSpecCache.get(raw)
  if (cached !== undefined) {
    return cached
  }
  const spec = parseInteractiveSpec(raw)
  if (interactiveSpecCache.size >= 64) {
    const oldest = interactiveSpecCache.keys().next().value
    if (oldest !== undefined) {
      interactiveSpecCache.delete(oldest)
    }
  }
  interactiveSpecCache.set(raw, spec)
  return spec
}

const isInteractiveFenceLang = (lang: string | null | undefined): boolean =>
  lang === INTERACTIVE_FENCE ||
  lang?.replace(/_/g, '-') === INTERACTIVE_FENCE ||
  lang?.startsWith('gemo-interactive') === true
const INTERACTIVE_FALLBACK_LANGS = new Set(['json', 'text', 'tool', ''])

const Html = memo(function Html({ value }: { value: string }) {
  if (/^<br\s*\/?>$/i.test(value)) {
    return <br />
  }
  return <span className="ds-markdown-html">{value}</span>
})

const List = memo(function List({ node, loading }: { node: ListNode; loading: boolean }) {
  const ListTag = node.ordered ? 'ol' : 'ul'
  return (
    <ListTag start={node.ordered ? node.start || undefined : undefined}>
      {node.children.map((child, index) => {
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              <span
                className="ds-markdown-task-checkbox"
                data-checked={checked ? 'true' : 'false'}
                aria-checked={checked}
                role="checkbox"
              />
            ) : null}
            <MarkdownBlockContentOrDefinitionContent nodes={child.children} loading={loading} />
          </li>
        )
      })}
    </ListTag>
  )
})

const Table = memo(function Table({ node }: { node: TableNode }) {
  const columnCount = node.children[0]?.children.length
  return (
    <div className="markdown-table-wrapper">
      <table>
        {node.children[0] ? (
          <thead>
            <tr>
              {node.children[0].children.map((cell, cellIndex) => {
                return (
                  <th key={cellIndex}>
                    <MarkdownPhrasingContent nodes={cell.children} />
                  </th>
                )
              })}
            </tr>
          </thead>
        ) : null}
        {node.children[1] ? (
          <tbody>
            {node.children.slice(1).map((row, rowIndex) => {
              const curColumnCount = row.children.length || 0
              return (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    return (
                      <td key={cellIndex}>
                        <MarkdownPhrasingContent nodes={cell.children} />
                      </td>
                    )
                  })}
                  {}
                  {Array.from({ length: columnCount - curColumnCount }).map((_, idx) => (
                    <td key={`ptd_${idx}`} />
                  ))}
                </tr>
              )
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  )
})

const MarkdownPhrasingContent = memo(function MarkdownPhrasingContent({
  nodes,
  loading,
}: {
  nodes: PhrasingContent[]
  loading?: boolean
}) {
  return (
    <>
      {nodes.map((node, index) => {
        return <MarkdownPhrasingContentItem key={index} node={node} loading={loading} />
      })}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
  loading,
}: {
  node: PhrasingContent
  loading?: boolean
}) {
  useIntegrations((state) => state.plugins)
  const mathEnabled = isPluginEnabled('plugin-math')
  switch (node.type) {
    case 'inlineMath':
      return mathEnabled ? <InlineMath value={node.value} /> : <code>{`$${node.value}$`}</code>
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} loading={loading} />
        </em>
      )
    case 'image':
      return <ImageAsLink node={node} />
    case 'html':
      return <Html value={node.value} />
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'link':
      return (
        <Link node={node}>
          <MarkdownPhrasingContent nodes={node.children} loading={loading} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} loading={loading} />
        </strong>
      )
    case 'text':
      return <TextContent loading={loading}>{node.value}</TextContent>
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      return null
  }
})

/* TextContent — v0.7.4 من الجذور (TextGenerateEffect):
 * أثناء البث يُغلَّف كل كلمة بوسم مستقل بصنف الحركة (شفافية→1، ضبابية
 * 3px→0، صعود 3px→0، مدة 0.4s، تتابع 0 — الكلمة الجديدة تتحرك لحظة
 * ظهورها فلا يزاحم البث ولا يعاد تشغيل ما ظهر). بعد البث يُعرض النص
 * كسطر متصل كما كان — نفس المسافات ونفس سلوك الأسطر تماماً. */
const TextContent = memo(function TextContent({
  children,
  loading = false,
}: {
  children: string
  loading?: boolean
}) {
  if (!loading) {
    const result: ReactNode[] = []
    children.split(/\r?\n/).forEach((line, index) => {
      result.push(<span key={index + 's'}>{line}</span>, <br key={index + 'br'} />)
    })
    result.pop()
    return result
  }
  const lines = children.split(/\r?\n/)
  return lines.flatMap((line, lineIndex) => {
    const words = line.split(' ')
    const spans: ReactNode[] = words.map((word, wordIndex) => (
      <Fragment key={wordIndex}>
        <span className={generateWordClass}>{word}</span>
        {wordIndex < words.length - 1 ? ' ' : null}
      </Fragment>
    ))
    return lineIndex < lines.length - 1 ? [...spans, <br key={`br-${lineIndex}`} />] : spans
  })
})

const MarkdownBlockContentOrDefinitionContent = memo(
  function MarkdownBlockContentOrDefinitionContent({
    nodes,
    loading,
  }: {
    nodes: Array<BlockContent | DefinitionContent>
    loading: boolean
  }) {
    useIntegrations((state) => state.plugins)
    const mathEnabled = isPluginEnabled('plugin-math')
    return nodes.map((node, index) => {
      switch (node.type) {
        case 'math':
          return mathEnabled ? (
            <MathBlock key={index} value={node.value} />
          ) : (
            <pre key={index}>{node.value}</pre>
          )
        case 'thematicBreak':
          return <hr key={index} />
        case 'blockquote':
          return (
            <blockquote key={index}>
              <MarkdownBlockContentOrDefinitionContent nodes={node.children} loading={loading} />
            </blockquote>
          )
        case 'html':
          return <Html key={index} value={node.value} />
        case 'heading':
          return node.children.length === 0
            ? null
            : createElement(
                `h${node.depth}`,
                { key: index },
                <MarkdownPhrasingContent nodes={node.children} loading={loading} />
              )
        case 'paragraph':
          return (
            <p key={index} className="ds-markdown-paragraph">
              <MarkdownPhrasingContent nodes={node.children} loading={loading} />
            </p>
          )
        case 'code':
          {
            const lang = node.lang ?? ''
            const interactiveEligible = isInteractiveFenceLang(lang) || INTERACTIVE_FALLBACK_LANGS.has(lang)
            const spec = interactiveEligible && node.value.trim().startsWith('{') ? parseInteractiveSpecCached(node.value) : null
            if (spec) {
              return <InteractiveCards key={index} spec={spec} loading={loading} />
            }
            if (isInteractiveFenceLang(lang)) {
              if (loading) {
                return (
                  <div key={index} className="ds-markdown-interactive-pending">
                    {node.value.trim().length > 0 ? '…' : ''}
                  </div>
                )
              }
            }
          }
          return (
            <CodeBlock
              key={index}
              code={node.value}
              infostring={node.lang || 'text'}
              loading={loading}
            />
          )
        case 'table':
          return <Table node={node} key={index} />
        case 'list':
          return <List key={index} node={node} loading={loading} />
        default:
          return null
      }
    })
  }
)

export const MarkdownAstRenderer = memo(function MarkdownAstRenderer({
  ast,
  onUpdate,
  className,
  loading = false,
}: {
  ast: Root
  className?: string
  loading?: boolean
  onUpdate: () => void
}) {
  const onUpdateRef = useRef<() => void>(() => 0)
  onUpdateRef.current = onUpdate
  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast.children])

  return useMemo(
    () => (
      <div className={clsx('ds-markdown', className)} dir="auto">
        {}
        <MarkdownBlockContentOrDefinitionContent
          nodes={ast.children as Array<BlockContent | DefinitionContent>}
          loading={loading}
        />
      </div>
    ),
    [className, ast.children, loading]
  )
})
