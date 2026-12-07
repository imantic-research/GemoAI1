/**
 * ShineText — v1.10.0 (user-supplied «btn-shine» reference; stop removed in v1.9.0,
 * SPEED raised in v1.10.0: «سرع فيها ليش انميشين بطئي» — the 3s reference sweep read
 * slow on live-status titles; the default is now 1.8s while the seamless one-element
 * travel guarantees the faster loop still shows exactly ONE gleam with no snap).
 *
 * The user supplied the exact CSS ("btn-shine"): linear infinite sweep,
 * dim → bright → mid gradient clipped to the text. v1.8.0 kept those params
 * 1:1 — but the reference's hard geometry has a real flaw the user then hit
 * in production («تشتغل مده بعدين تاقف» — it runs for a while, then stops):
 *
 *   1. The travel was a fixed 180px while the hold lasts 1.2s of every 3s.
 *      On the narrow reference button the gleam exits before the hold; on our
 *      wide live-status titles the gleam freezes MID-TEXT for 1.2s — read as
 *      "the shine stopped".
 *   2. `background-clip: text` repaint paths can drop the animation state
 *      (tab switching, long streaming re-renders) and nothing ever revived it.
 *
 * v1.9.0 fixed BOTH at the root (no masking, no fake shimmer):
 *   1. Width-adaptive travel — the component measures itself and drives the
 *      keyframes through `--shine-travel` = one element width. The gradient
 *      tiles at exactly one element width, so exactly ONE gleam exists at any
 *      instant and the loop is seamless: the sweep never halts mid-text and
 *      never snaps. Reference DNA kept: linear timing, same theme-adaptive
 *      palette (the reference grays verbatim on dark surfaces).
 *      The 60%-hold is removed BY USER ORDER — the hold was the stop.
 *   2. Self-healing animation guard — Web Animations API watchdog revives any
 *      CSSAnimation that is no longer `running` (canceled / finished / paused):
 *      on mount, on every text change, on tab-visible return, plus a cheap
 *      3s interval. The sweep can no longer die silently, whatever the cause.
 *
 * Motion policy unchanged (v1.8.0): animations play on EVERY device; the only
 * gate is Settings → Motion (body.motion-off) which renders plain static text.
 */
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import styles from './ShineText.module.css'

export function ShineText({
  children,
  className,
  duration = 1800,
}: {
  children: ReactNode
  className?: string
  /** Sweep duration in ms (v1.10.0 user order: faster than the 3s reference) */
  duration?: number
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const style =
    duration !== 1800 ? ({ '--shine-duration': `${duration}ms` } as CSSProperties) : undefined

  // ---------- v1.9.0 fix 1: width-adaptive travel (kill the mid-text freeze) ----------
  // Travel = one element width: the gleam always fully crosses the label and
  // the loop wraps seamlessly. Re-measured on any resize (title text changes,
  // container width, viewport).
  useEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const apply = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) {
        el.style.setProperty('--shine-travel', `${Math.ceil(width)}px`)
      }
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // ---------- v1.9.0 fix 2: self-healing animation guard ----------
  // A canceled/paused CSSAnimation can vanish from getAnimations() entirely, so
  // the only honest check is "no RUNNING shine animation exists". The revival
  // then restarts the stylesheet animation from scratch (inline animation
  // toggle + forced reflow) — covers cancel(), finish, pause and any browser
  // state that dropped it. When the sweep IS running nothing happens, so
  // streaming re-renders never restart a healthy animation. With Motion OFF
  // the restart is a no-op (the rule still says animation: none).
  useEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const revive = () => {
      if (
        !el
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSAnimation &&
              /shine/.test(animation.animationName) &&
              animation.playState === 'running'
          )
      ) {
        el.style.animation = 'none'
        void el.offsetWidth
        el.style.animation = ''
      }
    }
    revive()
    const watchdog = window.setInterval(revive, 3000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        revive()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(watchdog)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return (
    <span ref={ref} className={clsx(styles.shine, className)} style={style}>
      {children}
    </span>
  )
}
