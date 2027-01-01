import clsx from 'clsx'
import type { ReactNode } from 'react'
import styles from './DecorativeSeparator.module.css'

export type DecorativeSeparatorVariant = 'dashed' | 'wavy' | 'zigzag'
export type DecorativeSeparatorTone = 'muted' | 'accent' | 'subtle'

export interface DecorativeSeparatorProps {
  variant?: DecorativeSeparatorVariant
  tone?: DecorativeSeparatorTone
  label?: ReactNode
  icon?: ReactNode
  className?: string
  onClick?: () => void
  expanded?: boolean
  title?: string
}

export const DecorativeSeparator = ({
  variant = 'dashed',
  tone = 'muted',
  label,
  icon,
  className,
  onClick,
  expanded,
  title,
}: DecorativeSeparatorProps) => {
  const lineClass = clsx(
    styles.line,
    variant === 'dashed' && styles.lineDashed,
    variant === 'wavy' && styles.lineWavy,
    variant === 'zigzag' && styles.lineZigzag
  )

  const toneClass =
    tone === 'accent'
      ? styles.toneAccent
      : tone === 'subtle'
        ? styles.toneSubtle
        : styles.toneMuted

  const hasContent = Boolean(label) || Boolean(icon)

  const content = hasContent ? (
    onClick ? (
      <button
        type="button"
        className={clsx(styles.label, styles.labelButton)}
        onClick={onClick}
        aria-expanded={expanded}
        title={title}
      >
        {icon ? <span className={styles.icon} aria-hidden>{icon}</span> : null}
        {label ? <span>{label}</span> : null}
      </button>
    ) : (
      <span className={styles.label} title={title}>
        {icon ? <span className={styles.icon} aria-hidden>{icon}</span> : null}
        {label ? <span>{label}</span> : null}
      </span>
    )
  ) : null

  return (
    <div
      className={clsx(styles.root, toneClass, className)}
      role="separator"
      aria-label={typeof label === 'string' ? label : undefined}
    >
      <span className={lineClass} aria-hidden />
      {content}
      {hasContent ? <span className={lineClass} aria-hidden /> : null}
    </div>
  )
}
