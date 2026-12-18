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

const Grid = ({ size }: { size: number }) => (
  <span
    className={styles.stage}
    aria-hidden="true"
    style={{ transform: `scale(${size / 50})` }}
  >
    {SQUARE_CLASSES.map((squareClass, index) => (
      <span key={index} className={clsx(styles.square, squareClass)} />
    ))}
  </span>
)

export function SquaresLoader({
  size = 16,
  className,
  label = 'Loading',
}: {
  /** Rendered box size in px (icon slot is 16px by default) */
  size?: number
  className?: string
  /** Accessible status label (e.g. the live status text) */
  label?: string
}) {
  return (
    <span
      role="status"
      aria-label={label}
      className={clsx(styles.squares, className)}
      style={{ width: size, height: size }}
    >
      <Grid size={size} />
    </span>
  )
}

/**
 * SquaresMark — the same 9-square grid resting still. Every finished timeline
 * row uses it, so the whole timeline speaks one icon family: the live grid
 * animates, the settled grid rests.
 */
export function SquaresMark({
  size = 15,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={clsx(styles.squares, styles.mark, className)}
      style={{ width: size, height: size }}
    >
      <Grid size={size} />
    </span>
  )
}
