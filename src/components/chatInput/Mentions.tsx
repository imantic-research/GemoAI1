import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { Camera, ImagePlus, Paperclip, type LucideIcon } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useComposerPanel } from './composerPanelState.js'
import styles from './Mentions.module.css'

export type AttachKind = 'photo' | 'document' | 'camera'

export const PlusToolsPopover = ({
  positionAnchor,
  onPick,
  onClose,
}: {
  positionAnchor?: RefObject<HTMLDivElement | null>
  onPick: (kind: AttachKind) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const panel = useComposerPanel((state) => state.panel)
  const open = useComposerPanel((state) => state.open)
  const slot = useComposerPanel((state) => state.slot)
  const [activeIndex, setActiveIndex] = useState(-1)
  const menuRef = useRef<HTMLDivElement>(null)
  const mounted = panel === 'attach' && slot !== null

  const rows = useMemo<
    {
      id: AttachKind
      name: string
      Icon: LucideIcon
    }[]
  >(
    () => [
      { id: 'camera', name: t('attachCamera'), Icon: Camera },
      { id: 'photo', name: t('attachPhoto'), Icon: ImagePlus },
      { id: 'document', name: t('attachDocument'), Icon: Paperclip },
    ],
    [t]
  )

  useEffect(() => {
    if (!mounted || !open) {
      return
    }
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const frame = requestAnimationFrame(() => {
      menuRef.current?.focus({ preventScroll: true })
    })
    const onPointerDown = (event: PointerEvent) => {
      const root = positionAnchor?.current
      if (root && !root.contains(event.target as Node)) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown)
      if (previousFocus?.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [mounted, open, positionAnchor, onClose])

  const select = (index: number) => {
    const row = rows[index]
    if (!row) {
      return
    }
    onPick(row.id)
    onClose()
  }

  if (!mounted || !slot) {
    return null
  }

  return createPortal(
    <div
      ref={menuRef}
      className={clsx(styles.palette, !open && styles.paletteClosing)}
      role="listbox"
      aria-label={t('plusToolsLabel')}
      aria-hidden={!open}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!open) {
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        } else if (event.key === 'Tab') {
          onClose()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          event.preventDefault()
          setActiveIndex((index) => (index + 1) % rows.length)
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          event.preventDefault()
          setActiveIndex((index) => (index < 0 ? rows.length - 1 : (index - 1 + rows.length) % rows.length))
        } else if (event.key === 'Home') {
          event.preventDefault()
          setActiveIndex(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          setActiveIndex(rows.length - 1)
        } else if (event.key === 'Enter') {
          event.preventDefault()
          select(activeIndex < 0 ? 0 : activeIndex)
        }
      }}
    >
      {rows.map((row, index) => (
        <button
          key={row.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          tabIndex={open ? 0 : -1}
          className={clsx(styles.toolRow, index === activeIndex && styles.toolRowActive)}
          style={{ animationDelay: `${40 + index * 35}ms` }}
          onMouseEnter={() => setActiveIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => select(index)}
        >
          <span className={styles.toolIcon}>
            <row.Icon size={22} strokeWidth={1.7} aria-hidden />
          </span>
          <span className={styles.toolName}>{row.name}</span>
        </button>
      ))}
    </div>,
    slot,
  )
}
