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

/** 出场动画时长（ms）：与 menu-pop-out 一致 */
const MENU_EXIT_MS = 120

/** 点击触发，向下展开；点外部或 Esc 关闭。
 *  v1.6.0 a11y：menuitem 用真按钮（可 Tab 聚焦 / Enter·Space 激活），
 *  菜单打开时焦点进入首项，↑↓ 循环，Esc 关闭后焦点回触发器 ——
 *  旧实现 role="menuitem" 挂在无 tabindex 的 div 上：键盘完全不可达。 */
export const Menu = ({
  options,
  children,
}: {
  options: MenuOption[]
  children: (props: { open: boolean; toggle: () => void }) => ReactNode
}) => {
  const [open, setOpen] = useState(false)
  // v9.6.1：关闭先播 120ms 出场动画再卸载 —— 出入皆有动效（此前瞬现瞬灭）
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
      // 焦点回触发器：键盘用户的关闭不丢落点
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
  // v1.41.0 根修（用户实测「三点菜单不打开」）：本组件的 anchorRef 此前从未传给
  // 定位钩子 —— 钩子退回内部 ref，而内部 ref 没有任何元素绑定，anchor 永远为空，
  // update() 在入口就 return，position 恒为 null，浮层以 visibility:hidden 永锁。
  // 现在 anchor 明确交给钩子（同一 ref 仍用于焦点回流），测量即刻成立。
  const { floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    open,
    { anchor: anchorRef, align: 'start', alignOffset: -5, offset: 4 }
  )
  useDismiss(open, [anchorRef, floatingRef], requestClose)

  // 打开时焦点进首项 + ↑↓ 循环导航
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
