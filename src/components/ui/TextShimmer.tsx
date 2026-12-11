import { useEffect, useMemo, useRef, useState, type CSSProperties, type ElementType, type HTMLAttributes } from 'react'
import clsx from 'clsx'
import styles from './TextShimmer.module.css'

/**
 * TextShimmer — rebuilt from the roots on OpenCode's latest TextShimmer
 * (anomalyco/opencode · packages/ui/src/typography/text-shimmer, fetched
 * 2026-12). This is the single "live text" effect of GemoAI1.
 *
 * Mechanics (upstream, preserved):
 * - Two layers per character: a base layer in the inherited color and a
 *   shimmer layer in the theme's weak label color. While active, a soft
 *   gradient window (~5.2ch wide) travels across the text; the same glyph in
 *   the strong label color is seen through the window, so the highlight band
 *   passes over the words without touching font metrics.
 * - Everything the sweep touches is a compositor transform (translate), never
 *   a repainting background-position; characters stagger by 45ms so the band
 *   flows across the label.
 * - When `active` turns false the layers cross-fade for 220ms and then the
 *   animation stops entirely (settled = plain text, zero ongoing cost).
 *
 * Local adaptation: labels with Arabic/RTL characters (or longer than 64
 * glyphs) render as a single sweep unit — splitting Arabic into per-char
 * grids would break letter joining, and long labels don't need the wave.
 */

const TEXT_SHIMMER_SWAP_MS = 220
/** Arabic and other RTL script ranges — per-char grids would break joining. */
const RTL_TEXT_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
const SINGLE_UNIT_MAX_CHARS = 64

type ShimmerStatus = 'run' | 'fading' | 'settled'

export type TextShimmerProps = {
  as?: ElementType
  /** The live label. Kept as a string so the sweep can mirror the glyphs. */
  text: string
  /** Sweep while true; cross-fade to plain text once it turns false. */
  active?: boolean
  className?: string
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextShimmer({ as = 'span', className, text, active = true, ...props }: TextShimmerProps) {
  const Component = as
  const [status, setStatus] = useState<ShimmerStatus>(active ? 'run' : 'settled')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const attemptRef = useRef(0)

  useEffect(() => {
    if (active) {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setStatus((previous) => (previous === 'run' ? previous : 'run'))
      return
    }
    // active → false: cross-fade once, then stop the animation entirely.
    attemptRef.current += 1
    const attempt = attemptRef.current
    setStatus((previous) => (previous === 'settled' ? previous : 'fading'))
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      if (attemptRef.current === attempt) {
        setStatus('settled')
      }
    }, TEXT_SHIMMER_SWAP_MS)
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [active])

  const units = useMemo(() => {
    if (RTL_TEXT_RE.test(text) || text.length > SINGLE_UNIT_MAX_CHARS) {
      return [text]
    }
    return Array.from(text)
  }, [text])

  if (status === 'settled') {
    return (
      <Component className={clsx(styles.root, className)} {...props}>
        {text}
      </Component>
    )
  }

  const live = status === 'run'

  return (
    <Component
      className={clsx(styles.root, className)}
      data-active={live ? 'true' : 'false'}
      aria-label={text}
      {...props}
    >
      {units.map((unit, index) => (
        <span key={index} className={styles.char} aria-hidden>
          <span className={styles.charBase}>{unit}</span>
          <span className={styles.charShimmer} data-run={live ? 'true' : 'false'}>
            {unit}
            <span
              className={styles.sweep}
              style={{ '--text-shimmer-index': index } as CSSProperties}
              aria-hidden
            >
              <span className={styles.sweepText}>{unit}</span>
            </span>
          </span>
        </span>
      ))}
    </Component>
  )
}
