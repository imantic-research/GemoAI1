import {
  createElement,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import clsx from 'clsx'
import { AlertCircle, AlertTriangle, Check, Copy, Info, Lightbulb, ShieldAlert } from 'lucide-react'
import type {
  BlockContent,
  Blockquote as BlockquoteNode,
  DefinitionContent,
  List as ListNode,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { Citation } from '../search/Citations.js'
import { CodeBlock } from './CodeBlock.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'
import { TextHighlighter, detectHighlightDirection } from '../base/TextHighlighter.js'
import {
  extractTableMatrix,
  parseCalloutBlockquote,
  tableToCsv,
  tableToMarkdown,
  type CalloutKind,
} from './markdownHelpers.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { INTERACTIVE_FENCE, parseInteractiveSpec, type InteractiveSpec } from '../../services/chat/interactive.js'

/* v2.24 (تحسين نظام الكاش): LRU 128 مدخلاً — كل ضربة تعيد ترتيب المدخل
   فلا يطرد الطلب المتكرر نفسه، وسقف صريح يمنع أي تضخم للذاكرة. */
const INTERACTIVE_SPEC_CACHE_MAX = 128
const interactiveSpecCache = new Map<string, InteractiveSpec | null>()
const parseInteractiveSpecCached = (raw: string): InteractiveSpec | null => {
  const cached = interactiveSpecCache.get(raw)
  if (cached !== undefined) {
    interactiveSpecCache.delete(raw)
    interactiveSpecCache.set(raw, cached)
    return cached
  }
  const spec = parseInteractiveSpec(raw)
  if (interactiveSpecCache.size >= INTERACTIVE_SPEC_CACHE_MAX) {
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
  const markMatch = /^<mark>([\s\S]{1,180}?)<\/mark>$/i.exec(value.trim())
  if (markMatch?.[1]) {
    const text = markMatch[1].trim()
    if (text) {
      return (
        <TextHighlighter
          as="mark"
          className="ds-markdown-mark"
          triggerType="inView"
          direction={detectHighlightDirection(text)}
        >
          {text}
        </TextHighlighter>
      )
    }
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

const CALLOUT_ICONS: Record<CalloutKind, typeof Info> = {
  note: Info,
  tip: Lightbulb,
  important: AlertCircle,
  warning: AlertTriangle,
  caution: ShieldAlert,
}

const copyPlainText = async (value: string): Promise<boolean> => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
  }
  return false
}

const Blockquote = memo(function Blockquote({
  node,
  loading,
}: {
  node: BlockquoteNode
  loading: boolean
}) {
  const callout = useMemo(() => parseCalloutBlockquote(node), [node])
  if (!callout) {
    return (
      <blockquote>
        <MarkdownBlockContentOrDefinitionContent nodes={node.children} loading={loading} />
      </blockquote>
    )
  }
  const Icon = CALLOUT_ICONS[callout.kind]
  return (
    <aside className="ds-markdown-callout" data-kind={callout.kind} role="note">
      <div className="ds-markdown-callout-head">
        <Icon size={14} strokeWidth={2} aria-hidden />
        <span>{callout.title}</span>
      </div>
      {callout.bodyNodes.length > 0 ? (
        <div className="ds-markdown-callout-body">
          <MarkdownBlockContentOrDefinitionContent nodes={callout.bodyNodes} loading={loading} />
        </div>
      ) : null}
    </aside>
  )
})

/* v3.6.0 — «تخطيط الهاتف مكسور بالكامل»: على الهاتف لا شريط تمرير ظاهر،
 * فالجدول المقصوص كان يبدو مكسوراً لا قابلاً للتمرير. نراقب حواف التمرير
 * (بلا افتراض اتجاه: |scrollLeft| يعمل في LTR وRTL وكل اصطلاحات المتصفحات)
 * ونضعها في data-overflow ليرسم CSS تلاشياً عند الحافة القابلة للتمرير. */
type TableOverflow = 'none' | 'start' | 'end' | 'both'

const useTableScrollEdges = (
  ref: RefObject<HTMLDivElement | null>,
  loading: boolean
): TableOverflow => {
  const [overflow, setOverflow] = useState<TableOverflow>('none')
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      let next: TableOverflow = 'none'
      if (max > 1) {
        const offset = Math.abs(el.scrollLeft)
        next = offset <= 1 ? 'end' : offset >= max - 1 ? 'start' : 'both'
      }
      setOverflow((prev) => (prev === next ? prev : next))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (el.firstElementChild) {
      observer.observe(el.firstElementChild)
    }
    return () => {
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [ref, loading])
  return overflow
}

const Table = memo(function Table({ node, loading }: { node: TableNode; loading: boolean }) {
  const columnCount = node.children[0]?.children.length ?? 0
  const [copiedFormat, setCopiedFormat] = useState<'md' | 'csv' | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const overflow = useTableScrollEdges(wrapperRef, loading)

  const handleCopy = useCallback(
    (format: 'md' | 'csv') => {
      const matrix = extractTableMatrix(node)
      const payload = format === 'csv' ? tableToCsv(matrix) : tableToMarkdown(matrix)
      if (!payload) {
        return
      }
      void copyPlainText(payload).then((ok) => {
        if (!ok) {
          return
        }
        setCopiedFormat(format)
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current)
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null
          setCopiedFormat(null)
        }, 1600)
      })
    },
    [node]
  )

  return (
    <div className="markdown-table-card">
      {/* v3.6.0 — شريط الأدوات في تدفق البطاقة (فوق الجدول) لا مركّباً فوق
          رأسه: على اللمس كان يغطي عناوين الأعمدة الدائمة الظهور. */}
      {!loading && columnCount > 0 ? (
        <div className="markdown-table-actions" role="group" aria-label="Table actions">
          <button
            type="button"
            className="markdown-table-action"
            onClick={() => handleCopy('md')}
            aria-label="Copy table as Markdown"
            title="Copy Markdown"
          >
            {copiedFormat === 'md' ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={1.9} />}
            <span>{copiedFormat === 'md' ? 'Copied' : 'Markdown'}</span>
          </button>
          <button
            type="button"
            className="markdown-table-action"
            onClick={() => handleCopy('csv')}
            aria-label="Copy table as CSV"
            title="Copy CSV"
          >
            {copiedFormat === 'csv' ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={1.9} />}
            <span>{copiedFormat === 'csv' ? 'Copied' : 'CSV'}</span>
          </button>
        </div>
      ) : null}
      <div className="markdown-table-wrapper" ref={wrapperRef} data-overflow={overflow}>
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
                    {Array.from({ length: Math.max(0, columnCount - curColumnCount) }).map((_, idx) => (
                      <td key={`ptd_${idx}`} />
                    ))}
                  </tr>
                )
              })}
            </tbody>
          ) : null}
        </table>
      </div>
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
      return <TextContent>{node.value}</TextContent>
    case 'citation':
      /* v2.14 (beUI 2026 «Citations»): compact numbered marker. The idPrefix
         arrives from Markdown via CitationsIdContext — the marker opens the
         Citations disclosure of the same response and lights its row. */
      return (
        <Citation
          citationId={node.source.url}
          index={node.source.index}
          idPrefix={undefined}
        />
      )
    case 'highlight':
      return (
        <TextHighlighter
          as="mark"
          className="ds-markdown-mark"
          triggerType="inView"
          direction={detectHighlightDirection(node.value)}
        >
          {node.value}
        </TextHighlighter>
      )
    default:
      return null
  }
})

/* TextContent — v2.2 من الجذور (OpenCode paced reveal): لا ولادة كلمات بعد
 * اليوم. أثناء البث وبعده يُعرض النص بعقد نصية متطابقة تماماً — لا فرق
 * تخطيط بين الحالتين (كانت أزواج inline-block+مسافة تعيد التدفق عند
 * الاكتمال)، ولا عزل bidi لكل كلمة (كان يقلب علامات الترقيم العربية
 * مثل «؟» و«:» إلى الجهة الخطأ). حركة الكشف تعيش في usePacedText
 * (المسار الواحد) لا في شجرة العرض. */
const TextContent = memo(function TextContent({ children }: { children: string }) {
  const result: ReactNode[] = []
  children.split(/\r?\n/).forEach((line, index) => {
    result.push(<span key={index + 's'}>{line}</span>, <br key={index + 'br'} />)
  })
  result.pop()
  return result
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
          return <Blockquote key={index} node={node} loading={loading} />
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
              /* v2.21 — the live question card is owned by the QuestionDock above
                 the composer; the copy inside the answer is deleted so the same
                 question never appears twice. */
              return null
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
              /* v2.20 — mdast splits the fence info string into lang + meta;
                 dropping meta lost titles and filenames (```tsx app.html). */
              infostring={[node.lang, node.meta].filter(Boolean).join(' ') || 'text'}
              loading={loading}
            />
          )
        case 'table':
          return <Table node={node} key={index} loading={loading} />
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
      <div className={clsx('ds-markdown', className)} dir="auto" data-streaming={loading ? '' : undefined}>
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
