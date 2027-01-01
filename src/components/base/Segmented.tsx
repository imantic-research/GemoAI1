import { useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import styles from './Segmented.module.css'

export type SegmentedOption<T extends string> = {
  value: T
  label: ReactNode
  disabled?: boolean
}

export type SegmentedProps<T extends string> = {
  value: T
  options: ReadonlyArray<SegmentedOption<T>>
  onChange: (value: T) => void
  ariaLabel: string
  className?: string
  /** `block` fills its row (default); `pill` is a compact inline control. */
  shape?: 'block' | 'pill'
  disabled?: boolean
}

/**
 * Segmented control with one sliding thumb (v3.7.0): the thumb glides between
 * options with a light spring instead of repainting each button, the group is
 * a real radiogroup with arrow-key navigation, and `body.motion-off` snaps it.
 */
export const Segmented = <T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  shape = 'block',
  disabled = false,
}: SegmentedProps<T>) => {
  const groupRef = useRef<HTMLDivElement | null>(null)
  const activeIndex = Math.max(0, options.findIndex((option) => option.value === value))

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = options.findIndex((option) => option.value === value)
    let next = current
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % options.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = options.length - 1
    else return
    event.preventDefault()
    const option = options[next]
    if (!option || option.disabled) return
    onChange(option.value)
    const buttons = groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
    buttons?.[next]?.focus()
  }

  const style = {
    '--seg-count': options.length,
    '--seg-index': activeIndex,
  } as CSSProperties

  return (
    <div
      ref={groupRef}
      className={clsx(styles.group, shape === 'pill' && styles.pill, className)}
      role="radiogroup"
      aria-label={ariaLabel}
      style={style}
      onKeyDown={onKeyDown}
    >
      <span className={styles.thumb} aria-hidden />
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled || option.disabled}
            className={clsx(styles.option, active && styles.optionActive)}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export default Segmented
