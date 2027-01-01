import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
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

/** Pointer travel (CSS px) that turns a press into a drag. */
const DRAG_SLOP = 4

type Drag = {
  pointerId: number
  startX: number
  startIndex: number
  width: number
  active: boolean
}

/**
 * Segmented control with one sliding thumb (v3.7.0): the thumb glides between
 * options with a light spring instead of repainting each button, the group is
 * a real radiogroup with arrow-key navigation, and `body.motion-off` snaps it.
 *
 * v3.8.0 — the thumb can be dragged: it follows the pointer (or a finger) once
 * the press moves past a small slop, snaps to the nearest enabled option on
 * release and reports that option once. A plain tap still goes through the
 * native button click, so keyboard, screen-reader and touch behaviour stay the
 * same radiogroup as before. Vertical page scrolling is never captured.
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
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const detachRef = useRef<(() => void) | null>(null)
  // A drag that changed the selection must not also fire the button's click.
  const suppressClickRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const activeIndex = Math.max(0, options.findIndex((option) => option.value === value))

  useEffect(() => () => detachRef.current?.(), [])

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

  /** Reading-order offset (in options) of a horizontal pointer travel. */
  const logicalOffset = (physical: number, rtl: boolean, width: number) => (rtl ? -physical : physical) / width

  const clampOffset = (offset: number, startIndex: number) => {
    const max = options.length - 1
    return Math.max(-startIndex, Math.min(max - startIndex, offset))
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || options.length < 2) {
      return
    }
    const group = groupRef.current
    if (!group) {
      return
    }
    suppressClickRef.current = false
    const width = thumbRef.current?.offsetWidth ?? 0
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startIndex: activeIndex,
      width: width > 0 ? width : 1,
      active: false,
    }

    const { pointerId } = event
    const onMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current
      const groupNow = groupRef.current
      if (!drag || !groupNow || drag.pointerId !== pointerId) {
        return
      }
      const physical = moveEvent.clientX - drag.startX
      if (!drag.active) {
        if (Math.abs(physical) < DRAG_SLOP) {
          return
        }
        drag.active = true
        setDragging(true)
      }
      const rtl = getComputedStyle(groupNow).direction === 'rtl'
      const offset = clampOffset(logicalOffset(physical, rtl, drag.width), drag.startIndex)
      groupNow.style.setProperty('--seg-drag-x', `${(rtl ? -1 : 1) * offset * drag.width}px`)
    }

    const finish = (upEvent: PointerEvent, commit: boolean) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== pointerId) {
        return
      }
      detach()
      dragRef.current = null
      const groupNow = groupRef.current
      if (!drag.active || !groupNow) {
        return
      }
      setDragging(false)
      groupNow.style.removeProperty('--seg-drag-x')
      if (!commit) {
        return
      }
      const rtl = getComputedStyle(groupNow).direction === 'rtl'
      const offset = clampOffset(logicalOffset(upEvent.clientX - drag.startX, rtl, drag.width), drag.startIndex)
      const max = options.length - 1
      let target = Math.round(offset + drag.startIndex)
      target = Math.max(0, Math.min(max, target))
      // Never land on a disabled option: walk back towards where the drag began.
      const direction = target >= drag.startIndex ? -1 : 1
      while (options[target]?.disabled && target !== drag.startIndex) {
        target += direction
      }
      // The drag owns the selection: the click that follows the release is dropped.
      suppressClickRef.current = true
      const option = options[target]
      if (option && !option.disabled && option.value !== value) {
        onChange(option.value)
      }
    }

    const onUp = (upEvent: PointerEvent) => finish(upEvent, true)
    const onCancel = (upEvent: PointerEvent) => finish(upEvent, false)
    const detach = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      if (detachRef.current === detach) {
        detachRef.current = null
      }
    }
    detachRef.current?.()
    detachRef.current = detach
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      event.preventDefault()
      event.stopPropagation()
      suppressClickRef.current = false
    }
  }

  return (
    <div
      ref={groupRef}
      className={clsx(styles.group, shape === 'pill' && styles.pill, dragging && styles.groupDragging, className)}
      role="radiogroup"
      aria-label={ariaLabel}
      style={style}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
    >
      <span ref={thumbRef} className={styles.thumb} aria-hidden />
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
