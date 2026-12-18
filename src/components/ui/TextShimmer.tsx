import { useEffect, useMemo, useRef, useState, type ElementType, type HTMLAttributes } from 'react'
import clsx from 'clsx'
import styles from './TextShimmer.module.css'

/**
 * TextShimmer — ShiningText sweep (single layer, zero overlap).
 *
 * The old per-character two-layer build painted many absolute shimmer layers
 * over the same glyphs; under streaming and fast label swaps those layers
 * fought each other and the text looked doubled. This build is the ShiningText
 * recipe: ONE background gradient on the text itself, clipped to the glyphs
 * (`background-clip: text`), with a single background-position sweep. No
 * overlay, no duplicated DOM, no measurable layout shift while a label runs.
 *
 * - Theme-integrated: the gradient uses the weak label color as base and the
 *   strong label color as the highlight peak, so light/dark/tinted themes all
 *   stay coherent.
 * - RTL-safe: the sweep direction flips for right-to-left labels and the label
 *   is never split into glyph spans (Arabic letter joining is kept).
 * - Single motion switch: `body.motion-off` stops the sweep and shows plain
 *   text in the inherited color.
 * - When `active` turns false, the gradient settles to plain text (220ms
 *   cross-fade) and the animation stops entirely.
 */

const TEXT_SHIMMER_SWAP_MS = 220
/** Arabic and other RTL script ranges — used only to pick the sweep direction. */
const RTL_TEXT_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/

type ShimmerStatus = 'run' | 'fading' | 'settled'

export type TextShimmerProps = {
  as?: ElementType
  /** The live label. Kept as a string so the sweep can mirror the words. */
  text: string
  /** Sweep while true; settle to plain text once it turns false. */
  active?: boolean
  className?: string
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextShimmer({ as = 'span', className, text, active = true, ...props }: TextShimmerProps) {
  const Component = as
  const [status, setStatus] = useState<ShimmerStatus>(active ? 'run' : 'settled')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (active) {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setStatus((previous) => (previous === 'run' ? previous : 'run'))
      return
    }
    // active → false: settle once, then stop the animation entirely.
    setStatus((previous) => (previous === 'settled' ? previous : 'fading'))
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setStatus('settled')
    }, TEXT_SHIMMER_SWAP_MS)
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [active])

  const dir = useMemo(() => (RTL_TEXT_RE.test(text) ? 'rtl' : 'ltr'), [text])

  return (
    <Component
      className={clsx(styles.root, status === 'fading' && styles.fading, className)}
      data-active={status === 'run' ? 'true' : 'false'}
      data-dir={dir}
      {...props}
    >
      {text}
    </Component>
  )
}
