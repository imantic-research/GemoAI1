import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import {
  CheckIcon,
  CopyIcon,
  FileCodeIcon,
  Maximize2,
  Minimize2Icon,
} from '../base/lucideMood.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { Markdown } from './Markdown.js'
import { copyText } from '../../utils/clipboard.js'
import styles from './CodeBlock.module.css'

/**
 * Code Block — v0.7.5 (تصميم الصورة بالحرفية + إصلاح الجودة من الجذور):
 *
 * صندوق واحد موحّد: رأس بيسارٍه اسم الملف (بأيقونة ملف) ثم تبويبات
 * Code | Preview (أو Diagram | Code للميريمايد)، وفي يمين الرأس زرّا
 * النسخ وملء الشاشة — لا شيء آخر، لا ظلال ولا زخارف.
 *
 * - v0.7.5 «زيل الرمادي و الفراغ»: السمة data-slot="code-block" على الجذر
 *   تحمي الكود من أنماط code الخطية في markdown.css التي كانت تجعل
 *   <code> صندوقاً رمادياً inline-flex بحجم المحتوى (البطاقة الرمادية
 *   الداخلية + الفراغ العملاق على يمين الكود في الصورة 1) — الآن الكود
 *   يخرج مرتباً بعرض الصندوق كاملاً كالمرجع تماماً.
 * - المعاينة القديمة عبر لوحة artifacts أُزيلت من الجذور — المعاينة مدمجة
 *   داخل الصندوق نفسه: تبويب Preview يعرض HTML في إطار sandbox أو SVG
 *   كصورة أو Markdown مرسوماً، وزر ملء الشاشة يفتح الصندوق كطبقة كاملة
 *   تتحجم على المحتوى (لا تمطّط فارغة) حتى سقف 86vh.
 * - diff يبقى عرضاً خاصاً بلا تبويبات (إحصاءات +n/−n في الرأس).
 * - Prism والتحميل عند الطلب كما هما.
 */

type PreviewKind = 'html' | 'svg' | 'markdown'

const previewKind = (infostring: string): PreviewKind | null => {
  const lang = infostring.trim().toLowerCase()
  if (lang === 'html' || lang === 'htm') {
    return 'html'
  }
  if (lang === 'svg') {
    return 'svg'
  }
  if (lang === 'md' || lang === 'markdown' || lang === 'mdown' || lang === 'mkd') {
    return 'markdown'
  }
  const infoParts = lang.split(/\s+/)
  const nameToken = infoParts.find(
    (token) =>
      token !== infoParts[0] &&
      /^[\w.@/-]+\.[a-z0-9]{1,8}$/i.test(token) &&
      !token.includes('=')
  )
  if (nameToken) {
    const ext = nameToken.split('.').pop()?.toLowerCase() ?? ''
    if (ext === 'html' || ext === 'htm') {
      return 'html'
    }
    if (ext === 'svg') {
      return 'svg'
    }
    if (ext === 'md' || ext === 'markdown' || ext === 'txt' || ext === 'text' || ext === 'rst' || ext === 'adoc') {
      return 'markdown'
    }
  }
  return null
}

const isDiffBlock = (infostring: string) => /^diff\b/i.test(infostring.trim())

type DiffLineKind = 'add' | 'del' | 'meta' | 'ctx'

const diffLineKind = (line: string): DiffLineKind => {
  if (line.startsWith('@@')) {
    return 'meta'
  }
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'meta'
  }
  if (line.startsWith('+')) {
    return 'add'
  }
  if (line.startsWith('-')) {
    return 'del'
  }
  return 'ctx'
}

const diffStats = (code: string): { added: number; removed: number } => {
  let added = 0
  let removed = 0
  for (const line of code.split('\n')) {
    const kind = diffLineKind(line)
    if (kind === 'add') {
      added += 1
    } else if (kind === 'del') {
      removed += 1
    }
  }
  return { added, removed }
}

const DiffView = ({ code }: { code: string }) => {
  const lines = useMemo(() => code.split('\n'), [code])
  return (
    <pre className="md-diff-pre">
      {lines.map((line, index) => {
        const kind = diffLineKind(line)
        return (
          <div key={index} className={`md-diff-line md-diff-${kind}`}>
            <span className="md-diff-gutter" aria-hidden>
              {kind === 'add' ? '+' : kind === 'del' ? '−' : ''}
            </span>
            <span className="md-diff-text">
              {kind === 'ctx' || kind === 'meta' ? line : line.slice(1)}
            </span>
          </div>
        )
      })}
    </pre>
  )
}

/** زر النسخ — نفس دورة المكوّن القديم: 2s علامة صح ثم يعود. */
const CopyButton = memo(function CopyButton({ code, tooltip }: { code: string; tooltip: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) {
      return
    }
    const timeout = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timeout)
  }, [copied])
  return (
    <button
      type="button"
      className={styles.actionButton}
      aria-label={tooltip}
      title={tooltip}
      onClick={() => {
        void copyText(code).then((ok) => setCopied(ok))
      }}
    >
      {copied ? (
        <CheckIcon size={15} strokeWidth={2} aria-hidden />
      ) : (
        <CopyIcon size={15} strokeWidth={2} aria-hidden />
      )}
    </button>
  )
})

/** معاينة HTML — إطار sandbox معلّق (سكربتات بلا أصل نفسه: آمن). */
const HtmlPreview = memo(function HtmlPreview({ code, title }: { code: string; title: string }) {
  return (
    <iframe
      className={styles.previewFrame}
      title={title}
      sandbox="allow-scripts allow-popups"
      srcDoc={code}
      loading="lazy"
    />
  )
})

/** معاينة SVG — صورة من ترميز البيانات، لا سكربتات إطلاقاً. */
const SvgPreview = memo(function SvgPreview({ code, title }: { code: string; title: string }) {
  const src = useMemo(
    () => `data:image/svg+xml;utf8,${encodeURIComponent(code)}`,
    [code]
  )
  return (
    <div className={styles.previewSurface}>
      <img className={styles.previewImage} src={src} alt={title} loading="lazy" />
    </div>
  )
})

/** معاينة Markdown — نفس محرّك الرسم في المحادثة. */
const MdPreview = memo(function MdPreview({ code, cacheKey }: { code: string; cacheKey: string }) {
  return (
    <div className={styles.previewMarkdown}>
      <Markdown content={code} loading={false} cacheKey={cacheKey} disableLink />
    </div>
  )
})

const PreviewPane = memo(function PreviewPane({
  kind,
  code,
  cacheKey,
  title,
}: {
  kind: PreviewKind
  code: string
  cacheKey: string
  title: string
}) {
  if (kind === 'html') {
    return <HtmlPreview code={code} title={title} />
  }
  if (kind === 'svg') {
    return <SvgPreview code={code} title={title} />
  }
  return <MdPreview code={code} cacheKey={cacheKey} />
})

export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const t = useTranslate()
  const isMermaid = infostring.toLowerCase() === 'mermaid'
  const isDiff = isDiffBlock(infostring)
  const [showDiagram, setShowDiagram] = useState(true)
  const kind = previewKind(infostring)
  const [tab, setTab] = useState<'code' | 'preview'>('code')
  const [fullscreen, setFullscreen] = useState(false)
  const diffSummary = useMemo(
    () => (isDiff ? diffStats(code) : null),
    [isDiff, code]
  )
  useIntegrations((state) => state.plugins)
  const mermaidEnabled = isPluginEnabled('plugin-mermaid')
  const mermaidActive = isMermaid && mermaidEnabled
  const rerender = useState(0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender((n) => n + 1)
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])

  useEffect(() => {
    if (!fullscreen) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setFullscreen(false)
      }
    }
    document.addEventListener('keydown', onKey, true)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = ''
    }
  }, [fullscreen])

  const headerTitle = useMemo(() => {
    const raw = infostring.trim()
    if (!raw) {
      return 'text'
    }
    const titleMatch = raw.match(/title=["']([^"']+)["']/i)
    if (titleMatch) {
      return titleMatch[1]
    }
    const tokens = raw.split(/\s+/)
    const maybe = tokens[1]
    if (maybe && /[.\\/]/.test(maybe) && !maybe.includes('=')) {
      return maybe.replace(/^\.?\//, '')
    }
    return tokens[0] || 'text'
  }, [infostring])

  const highlight = useMemo(
    () => ({
      __html: Prism.highlight(
        code,
        Prism.languages[lang !== null && loaded ? lang : 'plaintext'],
        lang !== null && loaded ? lang : 'plaintext'
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [code, lang, loaded]
  )

  const previewTitle = t('codeBlockPreviewFrame')
  const cacheKey = useMemo(
    () => `code-preview:${headerTitle}:${code.length}`,
    [headerTitle, code.length]
  )

  /* التبويبات: ميريمايد = Diagram|Code (الرسم افتراضياً)، والملفات
     القابلة للمعاينة = Code|Preview (الكود افتراضياً كما في الصورة). */
  const tabs: { id: 'code' | 'preview'; label: string }[] | null = mermaidActive
    ? [
        { id: 'preview', label: t('mermaidDiagram') },
        { id: 'code', label: t('codeBlockTabCode') },
      ]
    : kind
      ? [
          { id: 'code', label: t('codeBlockTabCode') },
          { id: 'preview', label: t('codeBlockTabPreview') },
        ]
      : null

  const activeTab: 'code' | 'preview' = mermaidActive
    ? showDiagram
      ? 'preview'
      : 'code'
    : tab

  const codePane = (
    <pre className={styles.pre} dir="ltr">
      <code className={styles.code}>
        <span dangerouslySetInnerHTML={highlight} />
      </code>
    </pre>
  )

  const body = isDiff ? (
    <DiffView code={code} />
  ) : mermaidActive && activeTab === 'preview' ? (
    <MermaidDiagram code={code} loading={loading} />
  ) : kind && activeTab === 'preview' ? (
    <PreviewPane kind={kind} code={code} cacheKey={cacheKey} title={previewTitle} />
  ) : (
    codePane
  )

  return (
    <div
      className={`${styles.block} md-code-block`}
      data-slot="code-block"
      data-fullscreen={fullscreen ? '' : undefined}
    >
      <div className={styles.header}>
        <span className={styles.file}>
          <FileCodeIcon size={14} strokeWidth={1.8} aria-hidden />
          <span className={styles.fileName}>{headerTitle}</span>
          {diffSummary ? (
            <span className="md-diff-stats" aria-label={`+${diffSummary.added} -${diffSummary.removed}`}>
              <span className="md-diff-statAdd">+{diffSummary.added}</span>
              <span className="md-diff-statDel">−{diffSummary.removed}</span>
            </span>
          ) : null}
        </span>
        {tabs ? (
          <div className={styles.tabs} role="tablist" aria-label={headerTitle}>
            {tabs.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                className={styles.tab}
                aria-selected={activeTab === entry.id}
                onClick={() => {
                  if (mermaidActive) {
                    setShowDiagram(entry.id === 'preview')
                  } else {
                    setTab(entry.id)
                  }
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
        ) : null}
        <div className={styles.actions}>
          <CopyButton code={code} tooltip={t('copy')} />
          <button
            type="button"
            className={styles.actionButton}
            aria-label={t('codeBlockFullscreen')}
            title={t('codeBlockFullscreen')}
            onClick={() => setFullscreen(true)}
          >
            <Maximize2 size={15} strokeWidth={2} aria-hidden />
          </button>
        </div>
      </div>
      <div className={styles.body}>{body}</div>
      {fullscreen
        ? createPortal(
            <div
              className={styles.fullscreenLayer}
              role="dialog"
              aria-modal="true"
              aria-label={headerTitle}
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setFullscreen(false)
                }
              }}
            >
              <div className={styles.fullscreenPanel} data-slot="code-block">
                <div className={styles.header}>
                  <span className={styles.file}>
                    <FileCodeIcon size={14} strokeWidth={1.8} aria-hidden />
                    <span className={styles.fileName}>{headerTitle}</span>
                    {diffSummary ? (
                      <span className="md-diff-stats" aria-label={`+${diffSummary.added} -${diffSummary.removed}`}>
                        <span className="md-diff-statAdd">+{diffSummary.added}</span>
                        <span className="md-diff-statDel">−{diffSummary.removed}</span>
                      </span>
                    ) : null}
                  </span>
                  {tabs ? (
                    <div className={styles.tabs} role="tablist" aria-label={headerTitle}>
                      {tabs.map((entry) => (
                        <button
                          key={entry.id}
                          type="button"
                          role="tab"
                          className={styles.tab}
                          aria-selected={activeTab === entry.id}
                          onClick={() => {
                            if (mermaidActive) {
                              setShowDiagram(entry.id === 'preview')
                            } else {
                              setTab(entry.id)
                            }
                          }}
                        >
                          {entry.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className={styles.actions}>
                    <CopyButton code={code} tooltip={t('copy')} />
                    <button
                      type="button"
                      className={styles.actionButton}
                      aria-label={t('close')}
                      title={t('close')}
                      onClick={() => setFullscreen(false)}
                    >
                      <Minimize2Icon size={15} strokeWidth={2} aria-hidden />
                    </button>
                  </div>
                </div>
                <div className={`${styles.body} ${styles.fullscreenBody}`}>{body}</div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
})
