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
