import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import {
  CheckIcon,
  CopyIcon,
  Eye,
  FileCodeIcon,
  Maximize2,
  Minimize2Icon,
} from '../base/lucideMood.js'
import { copyText } from '../../utils/clipboard.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import styles from './MermaidBlock.module.css'

/**
 * Mermaid block — v2.18 rebuilt from scratch on the Mistral Vibe reference:
 *
 * • Inline card: the toolbar sits on the leading edge (expand, diagram, code,
 *   Copy with label) and the "mermaid" brand sits on the trailing edge.
 *   The diagram floats on a clean elevated canvas with generous padding.
 * • Code view: the same card shows the highlighted source; the diagram eye and
 *   code buttons switch between the two views.
 * • Fullscreen: a near-fullscreen dark sheet (14px inset, rounded) opens from
 *   the expand button — brand on the leading edge, Copy / code / diagram /
 *   collapse on the trailing edge, the diagram centered in the whole sheet.
 *   Escape or a backdrop click closes it; page scroll is locked while open.
 */

const MermaidMark = () => (
  <svg viewBox="0 0 12 12" width={11} height={11} fill="none" aria-hidden>
    <path
      d="M1.6 9.6V3.1l2.5 3.1L6.1 3l2 3.1 2.3-3v6.5"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

const Brand = () => (
  <span className={styles.brand}>
    <span className={styles.logo} aria-hidden>
      <MermaidMark />
    </span>
    <span className={styles.brandName}>mermaid</span>
  </span>
)

const CopyLabelButton = ({ code, label }: { code: string; label: string }) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timerRef.current), [])
  return (
    <button
      type="button"
      className={clsx(styles.toolButton, styles.toolButtonLabel, copied && styles.toolButtonDone)}
      aria-label={t('copy')}
      title={t('copy')}
      onClick={() => {
        void copyText(code).then((ok) => {
          if (!ok) {
            return
          }
          setCopied(true)
          window.clearTimeout(timerRef.current)
          timerRef.current = window.setTimeout(() => setCopied(false), 1600)
        })
      }}
    >
      <span>{copied ? t('copied') : label}</span>
      {copied ? (
        <CheckIcon size={14} strokeWidth={2} aria-hidden />
      ) : (
        <CopyIcon size={14} strokeWidth={2} aria-hidden />
      )}
    </button>
  )
}

export const MermaidBlock = memo(function MermaidBlock({
  code,
  loading,
  codeView,
}: {
  code: string
  loading: boolean
  codeView: ReactNode
}) {
  const t = useTranslate()
  const [view, setView] = useState<'diagram' | 'code'>('diagram')
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!expanded) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setExpanded(false)
      }
    }
    document.addEventListener('keydown', onKey, true)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = previousOverflow
    }
  }, [expanded])

  /* Vibe reference: inline shows the eye first then the code icon; the
     fullscreen sheet mirrors it (code first, then the eye). */
  const eyeButton = (
    <button
      type="button"
      className={clsx(styles.toolButton, view === 'diagram' && styles.toolButtonOn)}
      aria-label={t('mermaidDiagram')}
      title={t('mermaidDiagram')}
      aria-pressed={view === 'diagram'}
      onClick={() => setView('diagram')}
    >
      <Eye size={15} strokeWidth={1.9} aria-hidden />
    </button>
  )
  const codeButton = (
    <button
      type="button"
      className={clsx(styles.toolButton, view === 'code' && styles.toolButtonOn)}
      aria-label={t('mermaidCode')}
      title={t('mermaidCode')}
      aria-pressed={view === 'code'}
      onClick={() => setView('code')}
    >
      <FileCodeIcon size={15} strokeWidth={1.9} aria-hidden />
    </button>
  )
  const viewToggle = (
    <span className={styles.viewToggle} role="group" aria-label={t('mermaidSwitchLabel')}>
      {eyeButton}
      {codeButton}
    </span>
  )
  const viewToggleSheet = (
    <span className={styles.viewToggle} role="group" aria-label={t('mermaidSwitchLabel')}>
      {codeButton}
      {eyeButton}
    </span>
  )

  const canvas =
    view === 'diagram' ? (
      <div className={styles.canvas} data-mermaid-canvas="">
        <MermaidDiagram code={code} loading={loading} />
      </div>
    ) : (
      <div className={styles.codeCanvas} data-mermaid-canvas="">
        {codeView}
      </div>
    )

  return (
    <div
      className={clsx(styles.mermaid, 'md-code-block')}
      data-slot="code-block"
      data-kind="mermaid"
      data-view={view}
    >
      {/* Inline (Vibe): toolbar with expand / view toggle / Copy on the leading
          edge, the mermaid brand on the trailing edge. */}
      <div className={styles.header}>
        <div className={styles.toolbar}>
          <button
            type="button"
            className={styles.toolButton}
            aria-label={t('codeBlockFullscreen')}
            title={t('codeBlockFullscreen')}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 size={15} strokeWidth={1.9} aria-hidden />
          </button>
          {viewToggle}
          <CopyLabelButton code={code} label={t('copy')} />
        </div>
        <Brand />
      </div>
      <div className={styles.body}>{canvas}</div>

      {expanded
        ? createPortal(
            <div
              className={styles.backdrop}
              role="dialog"
              aria-modal="true"
              aria-label="mermaid"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  setExpanded(false)
                }
              }}
            >
              <div className={styles.sheet} data-slot="code-block" data-kind="mermaid">
                {/* Fullscreen (Vibe): brand on the leading edge, actions on the
                    trailing edge — Copy, code, diagram, collapse. */}
                <div className={clsx(styles.header, styles.headerSheet)}>
                  <Brand />
                  <div className={clsx(styles.toolbar, styles.toolbarEnd)}>
                    <CopyLabelButton code={code} label={t('copy')} />
                    {viewToggleSheet}
                    <button
                      type="button"
                      className={styles.toolButton}
                      aria-label={t('close')}
                      title={t('close')}
                      onClick={() => setExpanded(false)}
                    >
                      <Minimize2Icon size={15} strokeWidth={1.9} aria-hidden />
                    </button>
                  </div>
                </div>
                <div className={clsx(styles.body, styles.sheetBody)}>{canvas}</div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
})
