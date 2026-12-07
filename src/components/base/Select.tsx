import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss } from './anchored.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from './icons.js'
import styles from './Select.module.css'

export type SelectOption<T extends string> = {
  value: T
  label: string
  lang?: string
  icon?: ReactNode
}

export const Select = <T extends string>({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  className,
  disabled = false,
  triggerIcon,
}: {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
  disabled?: boolean
  triggerIcon?: ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const current = options.find((option) => option.value === value)
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) {
      return
    }
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')
    const selected = items?.[options.findIndex((option) => option.value === value)]
    ;(selected ?? items?.[0])?.focus()
  }, [open, options, value])
  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return
    }
    event.preventDefault()
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    if (items.length === 0) {
      return
    }
    const idx = items.findIndex((item) => item === document.activeElement)
    const next =
      event.key === 'ArrowDown'
        ? items[(idx + 1 + items.length) % items.length]
        : items[(idx - 1 + items.length) % items.length]
    next?.focus()
  }
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'end', maxHeight: 320, minSpace: 160 })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false), { captureEscape: true })

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={clsx(styles.trigger, open && styles.open, className)}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {current?.icon ? <span className={styles.triggerIcon}>{current.icon}</span> : null}
        {!current && triggerIcon ? <span className={styles.triggerIcon}>{triggerIcon}</span> : null}
        {current ? (
          <span lang={current.lang}>{current.label}</span>
        ) : (
          <span className={styles.placeholder}>{placeholder}</span>
        )}
        <span className={styles.arrow}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {open && !disabled
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
                listRef.current = node
              }}
              className={styles.menu}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={ariaLabel}
              onKeyDown={onListKeyDown}
            >
              {options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  lang={option.lang}
                  aria-selected={option.value === value}
                  className={styles.option}
                  onClick={() => {
                    setOpen(false)
                    onChange(option.value)
                  }}
                >
                  {option.icon ? <span className={styles.optionIcon}>{option.icon}</span> : null}
                  <span>{option.label}</span>
                  {option.value === value ? <IconCheckOutline16 /> : null}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
