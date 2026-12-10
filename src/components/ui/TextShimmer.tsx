import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import clsx from 'clsx'
import styles from './TextShimmer.module.css'

/**
 * Text Shimmer — from-the-roots rebuild (v0.7.4).
 *
 * تصميم ShiningText بحرفيته (زاوية 110deg، توقفات 35/50/75/100%، خلفية
 * بعرض 200%×100% مقصوصة على الحروف، مسحة خطية 200% 0 → -200% 0 تدور
 * للأبد بنفس مدة العرض) — لكن بألوان نظام التصميم نفسه:
 *   الخافت  = --dsw-alias-label-secondary (لون النص الثانوي في الثيم)
 *   اللامع  = --dsw-alias-label-primary   (لون النص الأساسي في الثيم)
 * فالومضة تظل متكاملة مع كل ثيم (فاتح/داكن/ملوّن) لأنها تُشتق من نفس
 * رموز الثيم التي يقرأها باقي التطبيق — لا ألوان ثابتة إطلاقاً.
 *
 * prompt-kit الأصلي كان يعتمد --muted-foreground/--foreground من إعدادات
 * tailwind المغلّفة، وهو ما انكسر مع ثيمات التطبيق؛ هذه النسخة تقرأ
 * الرموز مباشرة فلا تنكسر.
 */
export type TextShimmerProps = {
  as?: 'span' | 'div'
  /** مدة الدورة بالثواني (نفس transition.duration في ShiningText). */
  duration?: number
  children: ReactNode
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextShimmer({
  as = 'span',
  className,
  duration = 2,
  children,
  ...props
}: TextShimmerProps) {
  const Component = as

  return (
    <Component
      className={clsx(styles.shimmer, className)}
      style={{ animationDuration: `${duration}s` } as CSSProperties}
      {...props}
    >
      {children}
    </Component>
  )
}
