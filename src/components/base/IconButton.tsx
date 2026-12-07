import clsx from 'clsx'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Tooltip, type TooltipPlacement } from './Tooltip.js'
import styles from './IconButton.module.css'

export const IconButton = ({
  icon,
  size = 'xs',
  tone = 'tertiary',
  tooltip,
  tooltipPlacement,
  className,
  ...props
}: {
  icon: ReactNode
  size?: 'xs' | 'm' | 'xl'
  tone?: 'tertiary' | 'primary'
  tooltip?: string
  tooltipPlacement?: TooltipPlacement
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'>) => {
  const button = (
    <button
      type="button"
      className={clsx(styles.button, styles[size], styles[tone], className)}
      aria-label={tooltip}
      {...props}
    >
      {icon}
    </button>
  )
  return tooltip ? (
    <Tooltip content={tooltip} placement={tooltipPlacement}>
      {button}
    </Tooltip>
  ) : (
    button
  )
}
