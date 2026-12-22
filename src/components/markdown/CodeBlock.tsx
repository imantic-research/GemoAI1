import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { createPortal } from 'react-dom'
import {
  getHighlightLang,
  highlightCode,
} from '../../services/markdown/highlight.js'
import { CheckIcon, CopyIcon, Maximize2, Minimize2Icon } from '../base/lucideMood.js'
import { MermaidBlock } from './MermaidBlock.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { Markdown } from './Markdown.js'
import { copyText } from '../../utils/clipboard.js'
import styles from './CodeBlock.module.css'

/**
 * Code Block — v0.7.5 (تصميم الصورة بالحرفية + إصلاح الجودة من الجذور):
 *
 * صندوق واحد موحّد: رأس بيسارٍه اسم الملف (بأيقونة ملف) ثم تبويبات
 * Code | Preview، وفي يمين الرأس زرّا النسخ وملء الشاشة — لا شيء آخر،
 * لا ظلال ولا زخارف. كتل mermaid تُبنى من الجذور في MermaidBlock.tsx
 * (بطاقة Vibe: شريط أدوات + علامة mermaid، عرض رسم/كود، وورقة ملء شاشة).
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

/* v2.24 (تحسين نظام الكاش + جودة الإخراج): ذاكرة Prism LRU صغيرة (64) —
   إعادة رسم الرسالة أو تكرار مقتطف الكود نفسه لا تعيد التلوين من الصفر. */
const HIGHLIGHT_CACHE_MAX = 64
const highlightCache = new Map<string, { __html: string }>()
const cachedHighlight = (
  code: string,
  language: string,
  compute: () => { __html: string }
): { __html: string } => {
  const key = `${language}:${code}`
  const cached = highlightCache.get(key)
  if (cached) {
    highlightCache.delete(key)
    highlightCache.set(key, cached)
    return cached
  }
  const result = compute()
  if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) {
    const oldest = highlightCache.keys().next().value
    if (oldest !== undefined) {
      highlightCache.delete(oldest)
    }
  }
  highlightCache.set(key, result)
  return result
}

type PreviewKind = 'html' | 'svg' | 'markdown'

const previewKind = (infostring: string): PreviewKind | null => {
  /* v2.20 — the language is the first token; metadata after it is kept for
     the header (title / filename), never treated as part of the language. */
  const raw = infostring.trim().toLowerCase()
  const lang = raw.split(/\s+/)[0] ?? ''
  if (lang === 'html' || lang === 'htm') {
    return 'html'
  }
  if (lang === 'svg') {
    return 'svg'
  }
  if (lang === 'md' || lang === 'markdown' || lang === 'mdown' || lang === 'mkd') {
    return 'markdown'
  }
  const infoParts = raw.split(/\s+/)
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
const CopyButton = memo(function CopyButton({
  code,
  tooltip,
  label,
}: {
  code: string
  tooltip: string
  /** Optional visible label (used by the Mermaid header: icon + "Copy"). */
  label?: string
}) {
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
      className={clsx(styles.actionButton, label && styles.actionButtonLabel)}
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
      {label ? <span>{copied ? tooltip : label}</span> : null}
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
  const langToken = infostring.trim().toLowerCase().split(/\s+/)[0] ?? ''
  const isMermaid = langToken === 'mermaid'
  const isDiff = isDiffBlock(infostring)
  const kind = previewKind(infostring)
  /* v2.23 (أمر «حسّن json بي دقه جوده») — تمثيل JSON واحد نظيف: أي كتلة
     JSON صالحة تُطبَّع بـ 2 مسافات قبل العرض والنسخ (النماذج كثيراً ما تقذف
     JSON مضغوطاً بسطر واحد أو مفرّزاً بعمق عشوائي). الكتل غير الصالحة — أثناء
     البث قبل إغلاق السياج، أو بفاصلة زائدة — تمرّ كما هي بلا أي تدخل، والسقف
     200KB يحمي الخيط من تحليلات عملاقة. */
  const isJson = langToken === 'json' || langToken === 'json5' || langToken === 'jsonc'
  const displayCode = useMemo(() => {
    if (!isJson || code.length === 0 || code.length > 200_000) {
      return code
    }
    try {
      return JSON.stringify(JSON.parse(code) as unknown, null, 2)
    } catch {
      return code
    }
  }, [isJson, code])
  const [tab, setTab] = useState<'code' | 'preview'>('code')
  const [fullscreen, setFullscreen] = useState(false)
  const diffSummary = useMemo(
    () => (isDiff ? diffStats(code) : null),
    [isDiff, code]
  )
  useIntegrations((state) => state.plugins)
  const mermaidActive = isMermaid && isPluginEnabled('plugin-mermaid')
  const lang = getHighlightLang(infostring)
  const escapeCodeHtml = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const highlightLanguage = lang ?? 'plaintext'
  const [highlight, setHighlight] = useState<{ key: string; __html: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    const key = `${highlightLanguage}:${displayCode}`
    const cached = highlightCache.get(key)
    if (cached) {
      /* LRU hit: keep the entry fresh and paint without touching Prism. */
      highlightCache.delete(key)
      highlightCache.set(key, cached)
      setHighlight({ key, __html: cached.__html })
      return
    }
    if (lang === null) {
      const value = cachedHighlight(displayCode, highlightLanguage, () => ({
        __html: escapeCodeHtml(displayCode),
      }))
      setHighlight({ key, __html: value.__html })
      return
    }
    highlightCode(displayCode, lang)
      .then((result) => {
        if (cancelled) {
          return
        }
        const value = cachedHighlight(displayCode, highlightLanguage, () => ({
          __html: result.__html,
        }))
        setHighlight({ key, __html: value.__html })
      })
      .catch(() => {
        if (!cancelled) {
          setHighlight({ key, __html: escapeCodeHtml(displayCode) })
        }
      })
    return () => {
      cancelled = true
    }
  }, [displayCode, highlightLanguage, lang])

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

  const previewTitle = t('codeBlockPreviewFrame')
  const cacheKey = useMemo(
    () => `code-preview:${headerTitle}:${code.length}`,
    [headerTitle, code.length]
  )

  /* التبويبات: الملفات القابلة للمعاينة = Code|Preview (الكود افتراضياً). */
  const tabs: { id: 'code' | 'preview'; label: string }[] | null = kind
    ? [
        { id: 'code', label: t('codeBlockTabCode') },
        { id: 'preview', label: t('codeBlockTabPreview') },
      ]
    : null

  const activeTab: 'code' | 'preview' = tab

  const codePane = (
    <pre className={styles.pre} dir="ltr">
      {/* v2.23 — صنف اللغة على عنصر <code> نفسه: قواعد ‎.language-json و
          ‎.language-css و‎.language-markdown في highlight.css كانت كلها ميتة
          لأن أحداً لم يضع الصنف — لوحة JSON (المفاتيح الزرقاء، النقطتان
          الخافتة، القيم الحرفية البنفسجية) تفعَّل الآن فعلياً. */}
      <code className={clsx(styles.code, `language-${lang ?? 'plaintext'}`)}>
        <span
          dangerouslySetInnerHTML={
            highlight?.key === `${highlightLanguage}:${displayCode}`
              ? { __html: highlight.__html }
              : { __html: escapeCodeHtml(displayCode) }
          }
        />
      </code>
    </pre>
  )

  /* Mermaid blocks are their own Vibe card (src/components/markdown/MermaidBlock.tsx):
     inline toolbar + brand, code/diagram views and a near-fullscreen sheet. */
  if (mermaidActive) {
    return <MermaidBlock code={code} loading={loading} codeView={codePane} />
  }

  const body = isDiff ? (
    <DiffView code={code} />
  ) : kind && activeTab === 'preview' ? (
    <PreviewPane kind={kind} code={code} cacheKey={cacheKey} title={previewTitle} />
  ) : (
    codePane
  )

  /* Header, shared by the inline card and the fullscreen layer. */
  const renderHeader = (isFullscreen: boolean) => (
    <div className={styles.header}>
      {tabs ? (
        <div className={styles.tabs} role="tablist" aria-label={headerTitle}>
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              className={styles.tab}
              aria-selected={activeTab === entry.id}
              onClick={() => setTab(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      ) : (
        <span className={styles.langLabel}>{headerTitle}</span>
      )}
      {diffSummary ? (
        <span className="md-diff-stats" aria-label={`+${diffSummary.added} -${diffSummary.removed}`}>
          <span className="md-diff-statAdd">+{diffSummary.added}</span>
          <span className="md-diff-statDel">−{diffSummary.removed}</span>
        </span>
      ) : null}
      <div className={styles.actions}>
        <CopyButton code={displayCode} tooltip={t('copy')} />
        {isFullscreen ? (
          <button
            type="button"
            className={styles.actionButton}
            aria-label={t('close')}
            title={t('close')}
            onClick={() => setFullscreen(false)}
          >
            <Minimize2Icon size={15} strokeWidth={2} aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            className={styles.actionButton}
            aria-label={t('codeBlockFullscreen')}
            title={t('codeBlockFullscreen')}
            onClick={() => setFullscreen(true)}
          >
            <Maximize2 size={15} strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>
    </div>
  )

  return (
    <div
      className={clsx(styles.block, 'md-code-block')}
      data-slot="code-block"
      data-fullscreen={fullscreen ? '' : undefined}
    >
      {renderHeader(false)}
      {/* v2.20 — one live body only: inline and fullscreen never mount two
          copies of the same code/preview/iframe at once. */}
      {fullscreen ? null : <div className={styles.body}>{body}</div>}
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
                {renderHeader(true)}
                <div className={clsx(styles.body, styles.fullscreenBody)}>{body}</div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
})
