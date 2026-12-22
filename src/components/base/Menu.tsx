import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss } from './anchored.js'
import styles from './Menu.module.css'

export type MenuOption = {
  key: string
  label: string
  icon: ReactNode
  danger?: boolean
  onSelect: () => void
}

const MENU_EXIT_MS = 120

export const Menu = ({
  options,
  children,
}: {
  options: MenuOption[]
  children: (props: { open: boolean; toggle: () => void }) => ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const closeTimer = useRef<number | null>(null)
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const requestClose = () => {
    if (!open || closing) {
      return
    }
    setClosing(true)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setClosing(false)
      setOpen(false)
      anchorRef.current?.focus()
    }, MENU_EXIT_MS)
  }
  useEffect(
    () => () => {
      if (closeTimer.current !== null) {
        window.clearTimeout(closeTimer.current)
      }
    },
    []
  )
  const { floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    open,
    { anchor: anchorRef, align: 'start', alignOffset: -5, offset: 4 }
  )
  useDismiss(open, [anchorRef, floatingRef], requestClose)

  useEffect(() => {
    if (!open) {
      return
    }
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    items?.[0]?.focus()
  }, [open])
  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return
    }
    event.preventDefault()
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
    if (items.length === 0) {
      return
    }
    const current = items.findIndex((item) => item === document.activeElement)
    const next =
      event.key === 'ArrowDown'
        ? items[(current + 1 + items.length) % items.length]
        : items[(current - 1 + items.length) % items.length]
    next?.focus()
  }

  return (
    <>
      <span ref={anchorRef} className={styles.anchor}>
        {children({
          open,
          toggle: () => {
            if (open) {
              requestClose()
            } else {
              setOpen(true)
            }
          },
        })}
      </span>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
                listRef.current = node
              }}
              className={clsx(styles.menu, !closing && styles.menuIn, closing && styles.menuOut)}
              style={anchoredFloatingStyle(position)}
              role="menu"
              onKeyDown={onListKeyDown}
            >
              {options.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="menuitem"
                  className={clsx(styles.option, option.danger && styles.danger)}
                  onClick={() => {
                    requestClose()
                    option.onSelect()
                  }}
                >
                  <span className={styles.icon}>{option.icon}</span>
                  {option.label}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
