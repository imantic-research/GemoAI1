import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import type { CSSProperties } from 'react'

export const VIEWPORT_PADDING = 8

export type Side = 'top' | 'bottom'
export type Align = 'start' | 'center' | 'end'
export type Placement = 'bottom' | 'right' | 'left'

export type AnchoredPosition = {
  top: number
  left?: number
  right?: number
  maxHeight?: number
}

export const anchoredFloatingStyle = (
  position: AnchoredPosition | null
): CSSProperties & { visibility: 'hidden' | 'visible' } =>
  ({
    ...position,
    visibility: position ? 'visible' : 'hidden',
  }) as CSSProperties & { visibility: 'hidden' | 'visible' }

export type AnchoredOptions = {
  anchor?: RefObject<HTMLElement | null> | MutableRefObject<HTMLElement | null>
  side?: Side
  align?: Align
  alignOffset?: number
  offset?: number
  placement?: Placement
  horizontalFrom?: RefObject<HTMLElement | null>
  maxHeight?: number
  minSpace?: number
  measureFirstChild?: boolean
  measureKey?: unknown
  matchAnchorWidth?: boolean
  widthFrom?: RefObject<HTMLElement | null>
}

const clampLeft = (left: number, width: number) =>
  Math.max(VIEWPORT_PADDING, Math.min(left, window.innerWidth - width - VIEWPORT_PADDING))

const alignLeft = (
  anchor: DOMRect,
  width: number,
  align: Align,
  alignOffset: number,
  rtl = false
) => {
  if (align === 'center') {
    return clampLeft(anchor.left + anchor.width / 2 - width / 2 + alignOffset, width)
  }
  /* start/end منطقيان: في RTL يبدأ العنصر من يمين المرساة. */
  const physical = rtl ? (align === 'end' ? 'start' : 'end') : align
  if (physical === 'end') {
    return Math.max(VIEWPORT_PADDING, anchor.right - width + alignOffset)
  }
  return clampLeft(anchor.left + alignOffset, width)
}

const resolveSide = (spaceAbove: number, spaceBelow: number, preferred: Side, needed: number) => {
  const fitsAbove = spaceAbove >= needed
  const fitsBelow = spaceBelow >= needed
  if (fitsAbove && !fitsBelow) {
    return 'top'
  }
  if (fitsBelow && !fitsAbove) {
    return 'bottom'
  }
  if (fitsAbove) {
    return preferred
  }
  return spaceAbove > spaceBelow ? 'top' : 'bottom'
}

export const useAnchoredPosition = <T extends HTMLElement, F extends HTMLElement>(
  open: boolean,
  {
    anchor: externalAnchor,
    side = 'bottom',
    align = 'start',
    alignOffset = 0,
    offset = 4,
    placement = 'bottom',
    horizontalFrom,
    maxHeight,
    minSpace = 160,
    measureFirstChild = false,
    measureKey,
    matchAnchorWidth = false,
    widthFrom,
  }: AnchoredOptions = {}
) => {
  const internalRef = useRef<T | null>(null) as MutableRefObject<T | null>
  const anchorRef = (externalAnchor ?? internalRef) as MutableRefObject<T | null>
  const floatingRef = useRef<F | null>(null) as MutableRefObject<F | null>
  const [position, setPosition] = useState<AnchoredPosition | null>(null)

  const updateRef = useRef<() => void>(() => {})

  const applyPosition = useCallback((next: AnchoredPosition) => {
    setPosition((previous) =>
      previous &&
      previous.top === next.top &&
      previous.left === next.left &&
      previous.right === next.right &&
      previous.maxHeight === next.maxHeight
        ? previous
        : next
    )
  }, [])

  const getAnchor = useCallback(
    () =>
      measureFirstChild
        ? (anchorRef.current?.firstElementChild as HTMLElement | null)
        : anchorRef.current,
    [anchorRef, measureFirstChild]
  )

  const update = useCallback(() => {
    const anchor = getAnchor()
    const floating = floatingRef.current
    if (!anchor || !floating) {
      return
    }
    const rect = anchor.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      requestAnimationFrame(() => {
        if (floatingRef.current?.isConnected) {
          updateRef.current()
        }
      })
      return
    }
    let box = rect
    const widthAnchor = widthFrom?.current
    if (widthAnchor) {
      const widthRect = widthAnchor.getBoundingClientRect()
      if (widthRect.width > 0) {
        box = widthRect
      }
    }
    if (matchAnchorWidth && box.width > 0) {
      floating.style.width = `${Math.round(box.width)}px`
    }
    const rtl = getComputedStyle(anchor).direction === 'rtl'
    const spaceAbove = rect.top - offset - VIEWPORT_PADDING
    const spaceBelow = window.innerHeight - rect.bottom - offset - VIEWPORT_PADDING

    if (placement === 'right' || placement === 'left') {
      const { width, height } = floating.getBoundingClientRect()
      const gap = Math.max(offset, 6)
      const baseRect = horizontalFrom?.current?.getBoundingClientRect()
      const anchorLeft = baseRect ? baseRect.left : box.left
      const anchorRight = baseRect ? baseRect.right : box.right
      const spaceRight = window.innerWidth - anchorRight - gap - VIEWPORT_PADDING
      const spaceLeft = anchorLeft - gap - VIEWPORT_PADDING
      const preferRight = placement === 'right'
      let left: number
      if (preferRight && spaceRight >= width) {
        left = anchorRight + gap
      } else if (!preferRight && spaceLeft >= width) {
        left = anchorLeft - gap - width
      } else if (spaceRight >= spaceLeft) {
        left = Math.min(anchorRight + gap, window.innerWidth - width - VIEWPORT_PADDING)
      } else {
        left = Math.max(VIEWPORT_PADDING, anchorLeft - gap - width)
      }
      const maxH = maxHeight ? Math.min(maxHeight, window.innerHeight - 2 * VIEWPORT_PADDING) : undefined
      const h = maxH ? Math.max(40, Math.min(maxH, floating.scrollHeight + 2)) : height
      const top = Math.min(
        Math.max(VIEWPORT_PADDING, rect.top - 3),
        window.innerHeight - h - VIEWPORT_PADDING
      )
      applyPosition(
        maxH ? { top, left, maxHeight: h } : { top, left }
      )
      return
    }

    if (maxHeight === undefined) {
      const { width, height } = floating.getBoundingClientRect()
      const resolved = resolveSide(spaceAbove, spaceBelow, side, height)
      applyPosition({
        top: resolved === 'top' ? rect.top - offset - height : rect.bottom + offset,
        left: alignLeft(box, width, align, alignOffset, rtl),
      })
      return
    }

    const needed = Math.min(floating.scrollHeight + 2, maxHeight)
    const resolved = resolveSide(spaceAbove, spaceBelow, side, Math.max(minSpace, needed))
    const available = Math.max(0, resolved === 'top' ? spaceAbove : spaceBelow)
    const height = Math.min(
      Math.max(40, Math.min(maxHeight, floating.scrollHeight + 2)),
      Math.max(0, available)
    )
    const width = floating.getBoundingClientRect().width
    applyPosition({
      top:
        resolved === 'top'
          ? Math.max(VIEWPORT_PADDING, rect.top - offset - height)
          : rect.bottom + offset,
      left: alignLeft(box, width, align, alignOffset, rtl),
      maxHeight: height,
    })
  }, [
    align,
    alignOffset,
    applyPosition,
    floatingRef,
    getAnchor,
    horizontalFrom,
    matchAnchorWidth,
    maxHeight,
    minSpace,
    offset,
    placement,
    side,
    widthFrom,
  ])

  updateRef.current = update

  useLayoutEffect(() => {
    if (open) {
      update()
    }
  }, [measureKey, open, update])

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const floating = floatingRef.current
    if (!floating) {
      return
    }
    const anchor = getAnchor()
    const observer = new ResizeObserver(() => update())
    observer.observe(floating)
    if (anchor) {
      observer.observe(anchor)
    }
    window.addEventListener('scroll', update, { capture: true, passive: true })
    window.addEventListener('resize', update, { passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
    }
  }, [floatingRef, getAnchor, open, update])

  useEffect(() => {
    if (!open) {
      setPosition(null)
    }
  }, [open])

  return { anchorRef, floatingRef, position }
}

export const useDismiss = (
  open: boolean,
  refs: RefObject<HTMLElement | null>[],
  onDismiss: () => void,
  { captureEscape = false }: { captureEscape?: boolean } = {}
) => {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const refsRef = useRef(refs)
  refsRef.current = refs

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      const inside = refsRef.current.some((ref) => ref.current?.contains(target))
      if (!inside) {
        onDismissRef.current()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      if (captureEscape) {
        event.stopPropagation()
      }
      onDismissRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, captureEscape)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, captureEscape)
    }
  }, [open, captureEscape])
}

export const useDelayedOpen = () => {
  const [open, setOpen] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const schedule = useCallback((next: boolean, delay: number) => {
    window.clearTimeout(timer.current)
    if (delay <= 0) {
      setOpen(next)
      return
    }
    timer.current = window.setTimeout(() => setOpen(next), delay)
  }, [])
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  return { open, setOpen, schedule, cancel }
}
