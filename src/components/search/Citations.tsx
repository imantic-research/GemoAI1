import {
  createContext,
  memo,
  useContext,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import { ArrowUpIcon, Globe } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import type { Source } from '../../services/chat/view.js'
import { FallbackImage } from './FallbackImage.js'
import {
  clearCitationsFocus,
  focusCitation,
  openCitations,
  toggleCitations,
  useCitationsFocus,
  useCitationsOpen,
} from './citationsState.js'
import styles from './Citations.module.css'

/**
 * Citations — v2.14 (beUI 2026 «Citations», applied from the roots).
 * https://beui.dev/components/agents/citations
 *
 * Inline citation markers paired with a collapsible, progressively rendered
 * reference collection for grounded agent responses:
 *
 *  - `Citation`          → compact numbered marker inside the answer text.
 *                           Clicking opens the collection below and lights the
 *                           row it leads to (same disclosure ownership).
 *  - `CitationStack`     → overlapping favicon discs summarising the sources.
 *  - `CitationList`      → numbered rows: favicon + title + domain.
 *  - `Citations`         → the "Sources" disclosure owned by one response.
 *
 * Composition (beUI): StreamingResponse → Citation markers + Citations list,
 * kept inside the same semantic conversation row. Favicons derive from each
 * source URL (never a fixed catalog); a globe icon shows when a favicon is
 * missing or broken. Markers stay compact so claims stay readable.
 */

export type CitationItem = {
  /** Unique key — matched by a marker's citationId. */
  id: string
  /** Marker number shown on the marker and the row. */
  index: number
  title: ReactNode
  /** Muted text after the title, e.g. the site's host. */
  domain: ReactNode
  /** Link opened in a new tab and the favicon source. */
  url: string
}

/** View Source → CitationItem (one shape, derived; domain from the URL). */
export const toCitationItems = (sources: Source[]): CitationItem[] =>
  sources.map((source) => {
    let domain = source.siteName
    try {
      domain = new URL(source.url).hostname.replace(/^www\./, '')
    } catch {
      domain = source.siteName || source.url
    }
    return {
      id: source.url,
      index: source.index,
      title: source.title,
      domain,
      url: source.url,
    }
  })

/** Favicon derived from the source URL (google s2, 64px) — the old prompt-kit
 *  Source.tsx favicon helper moved here when that design was retired. */
export const faviconUrl = (href: string) =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(href)}`

/* -------------------------------------------------------------------------- */
/* Favicon                                                                    */
/* -------------------------------------------------------------------------- */

export const CitationFavicon = ({
  url,
  icon,
  className,
}: {
  url: string
  /** Explicit icon URL — falls back to the derived favicon, then a globe. */
  icon?: string | null
  className?: string
}) => (
  <FallbackImage
    src={icon?.trim() ? icon : faviconUrl(url)}
    fallback={<Globe size={13} strokeWidth={1.8} aria-hidden />}
    style={undefined}
    className={clsx(styles.favicon, className)}
    imgClassName={styles.faviconImg}
    skeletonClassName={styles.faviconSkeleton}
    fallbackClassName={clsx(styles.favicon, styles.faviconFallback)}
  />
)

/* -------------------------------------------------------------------------- */
/* CitationStack — stacked favicons                                           */
/* -------------------------------------------------------------------------- */

export const CitationStack = ({
  citations,
  limit = 3,
  className,
}: {
  citations: CitationItem[]
  limit?: number
  className?: string
}) => {
  const shown = citations.slice(0, limit)
  const rest = citations.length - shown.length
  if (shown.length === 0) {
    return null
  }
  return (
    <span className={clsx(styles.stack, className)} aria-hidden>
      {shown.map((citation) => (
        <span key={citation.id} className={styles.stackDisc}>
          <CitationFavicon url={citation.url} />
        </span>
      ))}
      {rest > 0 ? <span className={styles.stackMore}>+{rest}</span> : null}
    </span>
  )
}

/* -------------------------------------------------------------------------- */
/* Citation — the inline marker                                               */
/* -------------------------------------------------------------------------- */

/** idPrefix of the response that owns the markers (threaded via context). */
export const CitationsIdContext = createContext<string>('')
export const useCitationsIdPrefix = (): string => useContext(CitationsIdContext)

export const Citation = ({
  citationId,
  index,
  idPrefix,
  label,
  className,
}: {
  citationId: string
  index: number
  idPrefix?: string
  label?: string
  className?: string
}) => {
  const t = useTranslate()
  const contextPrefix = useCitationsIdPrefix()
  const entry = idPrefix || contextPrefix
  const accessibleName = label ?? t('citationsViewCitation', { index: String(index) })
  return (
    <a
      href={`#${entry}-source-${index}`}
      className={clsx(styles.marker, className)}
      onClick={(event) => {
        event.preventDefault()
        if (!entry) {
          return
        }
        focusCitation(entry, citationId)
      }}
    >
      <sup className={styles.markerNum}>{index}</sup>
      <span className={styles.markerLabel}>{accessibleName}</span>
    </a>
  )
}

/* -------------------------------------------------------------------------- */
/* CitationList — the numbered rows                                           */
/* -------------------------------------------------------------------------- */

export const CitationList = memo(function CitationList({
  citations,
  idPrefix,
  highlightedId,
  rowRefList,
  className,
}: {
  citations: CitationItem[]
  idPrefix: string
  /** The citation a marker just led to; its row is lit. */
  highlightedId?: string | null
  rowRefList?: (id: string, element: HTMLElement | null) => void
  className?: string
}) {
  return (
    <ol className={clsx(styles.list, className)}>
      {citations.map((citation) => {
        const rowId = `${idPrefix}-source-${citation.index}`
        const highlighted = highlightedId === citation.id
        const rowStyle: CSSProperties | undefined =
          highlighted ? { animationDelay: '0ms' } : undefined
        return (
          <li
            key={citation.id}
            id={rowId}
            ref={rowRefList ? (element) => rowRefList(citation.id, element) : undefined}
            className={clsx(styles.row, highlighted && styles.rowLit)}
            style={rowStyle}
          >
            <a
              className={styles.rowLink}
              href={citation.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className={styles.rowIndex}>{citation.index}</span>
              <CitationFavicon url={citation.url} />
              <span className={styles.rowTitle}>{citation.title}</span>
              <span className={styles.rowDomain}>{citation.domain}</span>
              <ArrowUpIcon className={styles.rowOpen} size={12} strokeWidth={2} aria-hidden />
            </a>
          </li>
        )
      })}
    </ol>
  )
})

/* -------------------------------------------------------------------------- */
/* Citations — the collapsible collection                                     */
/* -------------------------------------------------------------------------- */

export const Citations = memo(function Citations({
  entry,
  citations,
  title,
  defaultOpen = false,
  className,
}: {
  /** The disclosure owner id — inline markers and timeline rows use it too. */
  entry: string
  citations: CitationItem[]
  title?: ReactNode
  defaultOpen?: boolean
  className?: string
}) {
  const t = useTranslate()
  const open = useCitationsOpen(entry)
  const focus = useCitationsFocus(entry)
  const rowRefs = useRef(new Map<string, HTMLElement | null>())
  const headRef = useRef<HTMLButtonElement | null>(null)
  const initialised = useRef(false)

  // Uncontrolled first render honours defaultOpen without re-render loops.
  if (!initialised.current) {
    initialised.current = true
    if (defaultOpen && !open) {
      openCitations(entry)
    }
  }

  // A marker (or a timeline row) led somewhere: scroll to it and light it up.
  const focusAt = focus?.at ?? 0
  const focusId = focus?.citationId ?? null
  useEffect(() => {
    if (!focus) {
      return
    }
    const target = focusId
      ? rowRefs.current.get(focusId) ?? null
      : headRef.current
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const timer = setTimeout(() => {
      clearCitationsFocus()
    }, 1400)
    return () => clearTimeout(timer)
  }, [focus, focusAt, focusId])

  if (citations.length === 0) {
    return null
  }

  return (
    <CitationsIdContext.Provider value={entry}>
      <div className={clsx(styles.collection, className)} data-open={open ? 'true' : 'false'}>
        <button
          ref={headRef}
          id={`${entry}-sources`}
          type="button"
          className={clsx(styles.toggle, focus && !focusId && styles.toggleLit)}
          aria-expanded={open}
          aria-controls={`${entry}-sources-list`}
          onClick={() => toggleCitations(entry)}
        >
          <CitationStack citations={citations} />
          <span className={styles.toggleText}>{title ?? t('citationsTitle')}</span>
          <span className={styles.toggleCount}>
            {t('citationsCount', { count: String(citations.length) })}
          </span>
          <svg
            className={clsx(styles.toggleChev, open && styles.toggleChevOpen)}
            viewBox="0 0 24 24"
            width={13}
            height={13}
            aria-hidden
          >
            <path
              d="m6 9 6 6 6-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className={clsx(styles.collapse, open && styles.collapseOpen)} aria-hidden={!open}>
          <div className={styles.collapseInner}>
            <div id={`${entry}-sources-list`}>
              <CitationList
                citations={citations}
                idPrefix={entry}
                highlightedId={focusId}
                rowRefList={(id, element) => {
                  rowRefs.current.set(id, element)
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </CitationsIdContext.Provider>
  )
})
