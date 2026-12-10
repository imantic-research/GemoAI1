import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import clsx from 'clsx'
import styles from './TextShimmer.module.css'

/**
 * prompt-kit Text Shimmer (latest) — CSS-module adaptation.
 * https://www.prompt-kit.com/docs/text-shimmer
 *
 * نص متدرّج يمسح من الحافة إلى الحافة: خلفية بعرض 200% مقصوصة على
 * حروف النص (background-clip: text)، تمسح خطياً بين muted-foreground
 * واللون الأمامي. spread يضبط عرض الموجة (5–45%)، duration مدة الدورة
 * بالثواني — نفس واجهة prompt-kit حرفياً.
 */
export type TextShimmerProps = {
  as?: 'span' | 'div'
  duration?: number
  spread?: number
  children: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextShimmer({
  as = 'span',
  className,
  duration = 4,
  spread = 20,
  children,
  ...props
}: TextShimmerProps) {
  const dynamicSpread = Math.min(Math.max(spread, 5), 45)
  const Component = as

  return (
    <Component
      className={clsx(styles.shimmer, className)}
      style={
        {
          backgroundImage: `linear-gradient(to right, var(--muted-foreground) ${50 - dynamicSpread}%, var(--foreground) 50%, var(--muted-foreground) ${50 + dynamicSpread}%)`,
          animationDuration: `${duration}s`,
        } as CSSProperties
      }
      {...props}
    >
      {children}
    </Component>
  )
}
