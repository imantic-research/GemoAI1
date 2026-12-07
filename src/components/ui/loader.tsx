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
