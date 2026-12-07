/**
 * Gemo Loader — v1.3.0 (user order: a professional loading icon to replace the
 * plain rotating spinner across every Agent surface — thinking lines, tool
 * calls, tasks, plan, subagents, research and the image-generation hub).
 *
 * One canonical loader for the whole agent UI: an orbit ring with a single
 * traveling dot and a breathing core. Inherits `currentColor`, so it reads as
 * muted while a step runs and as destructive/success when the parent line
 * says so — no per-callsite colors to keep in sync.
 */
import clsx from "clsx"

import styles from "./Loader.module.css"

export function Loader({
  size = 16,
  className,
}: {
  /** Rendered box size in px (icon slot is 16px by default) */
  size?: number
  className?: string
}) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={clsx(styles.loader, className)}
      style={{ width: size, height: size }}
    >
      <span className={styles.track} aria-hidden />
      <span className={styles.orbit} aria-hidden>
        <span className={styles.dot} />
      </span>
      <span className={styles.core} aria-hidden />
    </span>
  )
}
