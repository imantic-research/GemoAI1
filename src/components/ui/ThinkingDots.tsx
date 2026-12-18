import clsx from 'clsx'
import styles from './ThinkingDots.module.css'

const DOT_COLORS = [
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#fb923c',
  '#f97316',
  '#f472b6',
  '#fbbf24',
  '#fb7185',
  '#a78bfa',
] as const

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
          style={{ animationDelay: `${index * 0.09}s`, background: color }}
        />
      ))}
    </span>
  )
}
