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
  /** 选项前导图标（触发器在选中时也显示） */
  icon?: ReactNode
}

/**
 * 胶囊形选择器：触发器高 36px、圆角 18px、浅灰底，下拉菜单选中项右侧打勾；
 * 点外部或 Esc 关闭。value 不匹配任何选项时触发器显示 placeholder。
 * 选项可带前导图标。
 * v1.6.0 a11y：option 用真按钮（Tab 可达 / Enter·Space 激活），打开时焦点进
 * 当前选中项，↑↓ 移动焦点 —— 旧实现 role="option" 挂在 div 上，键盘不可达。
 */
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
  /** 未选中时触发器显示的前导图标（选中后显示选项图标） */
  triggerIcon?: ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const current = options.find((option) => option.value === value)
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) {
      return
    }
    // 焦点进当前选中项（无选中则首项）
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
  // 菜单贴右侧展开，最多 320px 高，超出在菜单内滚动
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'end', maxHeight: 320, minSpace: 160 })
  // Esc 只关菜单，不让外层弹窗一起关闭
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
