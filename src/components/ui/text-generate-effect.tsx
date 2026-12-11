import { useEffect, useState, type ElementType, type HTMLAttributes } from 'react'
import clsx from 'clsx'
import { usePacedText } from '../markdown/usePacedText.js'
import { TextShimmer } from './TextShimmer.js'
import styles from './text-generate-effect.module.css'

/**
 * Text Generate Effect — rebuilt from the roots (v2.2) on OpenCode's latest
 * text-generation effect. The old per-word "birth" animation (opacity +
 * blur(3px) + rise on every word) is gone entirely: no blur, no per-word
 * spans, no stagger fighting the stream, no layout reflow at completion.
 *
 * The new effect composes the production mechanics:
 *  1. Paced reveal — the text is revealed by the same paced-text-machine that
 *     drives streaming chat (small deltas instantly, large backlogs in
 *     word-snapped 24ms slices). No typewriter: this demonstrates exactly how
 *     real streams reveal.
 *  2. Live shimmer — while the reveal is in flight the text carries the
 *     OpenCode-style TextShimmer sweep; when it finishes, the sweep settles
 *     with a 220ms cross-fade and the animation stops.
 *
 * `as` = root tag (e.g. as="h1").
 */
export type TextGenerateEffectProps = {
  as?: ElementType
  children: string
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextGenerateEffect({ as = 'div', className, children, ...props }: TextGenerateEffectProps) {
  const Component = as
  // Arm the reveal on the next frame so the machine sees the full text as a
  // live backlog and paces it, exactly like a stream that just delivered it.
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setArmed(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  const { display, catching } = usePacedText(armed ? children : '', true)

  return (
    <Component className={clsx(styles.root, className)} {...props}>
      <TextShimmer as="span" className={styles.live} text={display} active={catching} />
    </Component>
  )
}
