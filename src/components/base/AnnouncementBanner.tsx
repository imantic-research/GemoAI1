import clsx from 'clsx'
import type { ReactNode } from 'react'
import { AlertTriangle, ArrowRight, CloudCheck, Wrench, X } from 'lucide-react'
import styles from './AnnouncementBanner.module.css'

export type AnnouncementVariant = 'info' | 'success' | 'warning' | 'error'

const DEFAULT_ICONS: Record<AnnouncementVariant, ReactNode> = {
  info: <Wrench className={styles.iconSvg} aria-hidden />,
  success: <CloudCheck className={styles.iconSvg} aria-hidden />,
  warning: <AlertTriangle className={styles.iconSvg} aria-hidden />,
  error: <AlertTriangle className={styles.iconSvg} aria-hidden />,
}

export interface AnnouncementBannerProps {
  variant?: AnnouncementVariant
  title: ReactNode
  description?: ReactNode
  actionLabel?: ReactNode
  onAction?: () => void
  actionDisabled?: boolean
  onDismiss?: () => void
  dismissLabel?: string
  icon?: ReactNode
  role?: 'status' | 'alert'
  ariaLive?: 'polite' | 'assertive'
  className?: string
  /** Render as a bordered standalone strip (e.g. stacked showcases). */
  contained?: boolean
}

/**
 * Full-width top announcement bar with four semantic variants (info, success,
 * warning, error), crisp hairline border, centered content, optional underlined
 * link action with trailing arrow, and optional dismiss control.
 */
export const AnnouncementBanner = ({
  variant = 'info',
  title,
  description,
  actionLabel,
  onAction,
  actionDisabled = false,
  onDismiss,
  dismissLabel = 'Dismiss',
  icon,
  role,
  ariaLive,
  className,
  contained = false,
}: AnnouncementBannerProps) => {
  const computedRole = role ?? (variant === 'error' || variant === 'warning' ? 'alert' : 'status')
  const computedLive = ariaLive ?? (computedRole === 'alert' ? 'assertive' : 'polite')

  return (
    <div
      className={clsx(
        styles.banner,
        styles[variant],
        contained && styles.contained,
        onDismiss && styles.dismissible,
        className
      )}
      role={computedRole}
      aria-live={computedLive}
    >
      <div className={styles.inner}>
        <span className={styles.icon}>{icon ?? DEFAULT_ICONS[variant]}</span>
        <span className={styles.copy} dir="auto">
          <span className={styles.title}>{title}</span>
          {description ? <span className={styles.description}>{description}</span> : null}
          {actionLabel && onAction ? (
            <button
              type="button"
              className={styles.action}
              disabled={actionDisabled}
              onClick={onAction}
            >
              <span className={styles.actionText}>{actionLabel}</span>
              <ArrowRight className={styles.actionArrow} aria-hidden />
            </button>
          ) : null}
        </span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          className={styles.dismiss}
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          <X className={styles.dismissIcon} aria-hidden />
        </button>
      ) : null}
    </div>
  )
}
