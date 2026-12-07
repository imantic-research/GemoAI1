/**
 * SquaresLoader — the user-supplied 9-pixel grid loader (loader_5191),
 * v1.4.0. The chat "Thinking" icon: sits in the unified agent flow header
 * while the model thinks, next to the shimmering live title (work-in-progress
 * units use the Diamond loader instead).
 *
 * The 675ms / 75ms-stagger choreography is byte-faithful to the supplied
 * source; squares inherit `currentColor` so the grid follows theme and line
 * status automatically. Sized through the `size` prop (native 50px stage,
 * uniformly scaled).
 */
import clsx from "clsx"

import styles from "./SquaresLoader.module.css"

const SQUARE_CLASSES = [
  styles.sq1,
  styles.sq2,
  styles.sq3,
  styles.sq4,
  styles.sq5,
  styles.sq6,
  styles.sq7,
  styles.sq8,
  styles.sq9,
] as const

export function SquaresLoader({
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
      className={clsx(styles.squares, className)}
      style={{ width: size, height: size }}
    >
      <span
        className={styles.stage}
        aria-hidden="true"
        style={{ transform: `scale(${size / 50})` }}
      >
        {SQUARE_CLASSES.map((squareClass, index) => (
          <span key={index} className={clsx(styles.square, squareClass)} />
        ))}
      </span>
    </span>
  )
}
