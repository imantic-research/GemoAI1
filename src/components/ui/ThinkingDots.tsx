import type { CSSProperties } from 'react'
import clsx from 'clsx'
import styles from './ThinkingDots.module.css'

const DOT_COLORS = [
  '#ff9f1c',
  '#ffb020',
  '#ff7a45',
  '#ff8205',
  '#ff5a36',
  '#ff6b7a',
  '#ffc247',
  '#ff8a3d',
  '#ff4d6d',
] as const

const DOT_DELAYS = [0, 0.08, 0.16, 0.08, 0.16, 0.24, 0.16, 0.24, 0.32] as const

export function ThinkingDots({
  size = 15,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <span
      role="status"
      aria-label="Thinking"
      className={clsx(styles.dots, className)}
      style={{ width: size, height: size }}
    >
      {DOT_COLORS.map((color, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={styles.dot}
          style={
            {
              '--dot-color': color,
              '--dot-delay': `${DOT_DELAYS[index]}s`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  )
}
