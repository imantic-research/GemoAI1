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
 * v2.20: the logo + "mermaid" brand is removed; Copy takes its place and the
 * remaining buttons mirror the reference order. Only one canvas (inline or
 * fullscreen) is ever mounted.
 *
 * • Inline card: diagram/code toggle + expand on the leading edge, Copy on
 *   the trailing edge (where the brand used to be).
 * • Code view: the same card shows the highlighted source; the diagram eye and
 *   code buttons switch between the two views.
 * • Fullscreen: a near-fullscreen dark sheet (14px inset, rounded) opens from
 *   the expand button — Copy on the leading edge, collapse / diagram / code
 *   on the trailing edge, the diagram centered in the whole sheet.
 *   Escape or a backdrop click closes it; page scroll is locked while open.
 */

const CopyIconButton = ({ code }: { code: string }) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timerRef.current), [])
  return (
    <button
      type="button"
      className={clsx(styles.toolButton, copied && styles.toolButtonDone)}
      aria-label={copied ? t('copied') : t('copy')}
      title={copied ? t('copied') : t('copy')}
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
      {copied ? (
        <CheckIcon size={15} strokeWidth={2} aria-hidden />
      ) : (
        <CopyIcon size={15} strokeWidth={1.9} aria-hidden />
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

  /* v2.20 — the remaining buttons reverse order and Copy takes the brand's
     old place in both headers (inline trailing, fullscreen leading). */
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
      {codeButton}
      {eyeButton}
    </span>
  )
  const viewToggleSheet = (
    <span className={styles.viewToggle} role="group" aria-label={t('mermaidSwitchLabel')}>
      {eyeButton}
      {codeButton}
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
      {/* Inline: view toggle / expand on the leading edge, Copy on the
          trailing edge (the old brand spot). */}
      <div className={styles.header}>
        <div className={styles.toolbar}>
          {viewToggle}
          <button
            type="button"
            className={styles.toolButton}
            aria-label={t('codeBlockFullscreen')}
            title={t('codeBlockFullscreen')}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 size={15} strokeWidth={1.9} aria-hidden />
          </button>
        </div>
        <CopyIconButton code={code} />
      </div>
      {expanded ? null : <div className={styles.body}>{canvas}</div>}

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
                {/* Fullscreen: Copy on the leading edge (the old brand spot),
                    collapse / diagram / code on the trailing edge. */}
                <div className={clsx(styles.header, styles.headerSheet)}>
                  <CopyIconButton code={code} />
                  <div className={clsx(styles.toolbar, styles.toolbarEnd)}>
                    <button
                      type="button"
                      className={styles.toolButton}
                      aria-label={t('close')}
                      title={t('close')}
                      onClick={() => setExpanded(false)}
                    >
                      <Minimize2Icon size={15} strokeWidth={1.9} aria-hidden />
                    </button>
                    {viewToggleSheet}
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
