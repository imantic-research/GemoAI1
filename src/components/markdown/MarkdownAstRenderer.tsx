import { createElement, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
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

/** v1.1.0：gemo-interactive 围栏解析缓存（原文 → spec；64 条 LRU）——
 *  旧实现每次渲染重解析 JSON 并生成新 spec 对象（memo(InteractiveCards) 恒失效，
 *  主题切换 / 每个节流流式帧都白干一遍 JSON.parse）。 */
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

/**
 * v1.58.0（لقطة الإنتاج «Question UI ما تخرجش — JSON خام بدلها»）:
 * النموذج يغلّف البطاقة بأي سور: gemo-interactive (العقد)، gemo_interactive،
 * json، text، أو حتى سور عاري. كل هذه المسارات تُقرأ الآن كبطاقة تفاعلية —
 * JSON سليم البنية لا يعود يظهر خامًا في الكود-بلوك. المسار الفعلي للنموذج
 * في الإنتاج كان ```json بJSON سليم → CodeBlock عادي.
 */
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
        // GFM: task item 的 checked 为 boolean；普通 listItem 为 null
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              // v1.24.3：مربع مهام مرسوم CSS (بلا رموز نصية ☑/□) — يحترم الوضع
              // الليلي عبر متغيرات النظام، والحالة تُمرر للتنسيق عبر data-checked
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
                  {/* 补齐到列数 */}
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
}: {
  nodes: PhrasingContent[]
}) {
  return (
    <>
      {nodes.map((node, index) => {
        return <MarkdownPhrasingContentItem key={index} node={node} />
      })}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
}: {
  node: PhrasingContent
}) {
  useIntegrations((state) => state.plugins)
  const mathEnabled = isPluginEnabled('plugin-math')
  switch (node.type) {
    case 'inlineMath':
      // 公式插件关闭时按原文展示
      return mathEnabled ? <InlineMath value={node.value} /> : <code>{`$${node.value}$`}</code>
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} />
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
          <MarkdownPhrasingContent nodes={node.children} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} />
        </strong>
      )
    case 'text':
      return <TextContent>{node.value}</TextContent>
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      // 删除线、脚注、引用式链接已在解析时换成文本
      return null
  }
})

// 按 \n 拆行插 <br>：源文每个换行（含软换行）都渲染为视觉换行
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
                <MarkdownPhrasingContent nodes={node.children} />
              )
        case 'paragraph':
          return (
            <p key={index} className="ds-markdown-paragraph">
              <MarkdownPhrasingContent nodes={node.children} />
            </p>
          )
        case 'code':
          // v1.0.8 Interactive Response Engine：gemo-interactive 围栏 → 原生交互卡片。
          // 流式中 JSON 未闭合时先给极轻的生成占位，闭合且合法即出卡（Streaming Card
          // Generation）；无消息上下文（预览等场景）或非法 JSON 回退普通代码块。
          // v1.58.0：卡片协议不再锁死单一围栏名 —— gemo_interactive / json / text /
          // 无语言围栏里的合法卡片 JSON 都出原生卡（生产实测：模型包 ```json →
          // 旧实现把 Question UI 降级成裸 JSON 代码块）。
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
          // 脚注与定义已在解析时换成段落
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
  /**
   * layoutEffect 之后触发 -> 进行页面滚动
   */
  onUpdate: () => void
}) {
  const onUpdateRef = useRef<() => void>(() => 0)
  onUpdateRef.current = onUpdate
  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast.children])

  return useMemo(
    () => (
      // v1.45.0：dir="auto" —— 阿语回复整段 RTL（Claude/ChatGPT 同款），英语保持 LTR；
      // 供尾部模糊遮罩的 :dir(rtl) 方向变体取真实方向。
      <div className={clsx('ds-markdown', className)} dir="auto">
        {/* 解析器在根节点下产出块级内容。 */}
        <MarkdownBlockContentOrDefinitionContent
          nodes={ast.children as Array<BlockContent | DefinitionContent>}
          loading={loading}
        />
      </div>
    ),
    [className, ast.children, loading]
  )
})
