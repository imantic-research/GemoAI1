import { useCallback, useEffect, useRef, useState } from 'react'

const viewportMax = (max: number) => Math.max(320, Math.min(max, window.innerWidth - 620))

const readStoredWidth = (storageKey: string, fallback: number, min: number, max: number): number => {
  try {
    const raw = localStorage.getItem(storageKey)
    const value = raw === null ? NaN : Number(raw)
    if (!Number.isFinite(value) || value <= 0) {
      return fallback
    }
    return Math.max(min, Math.min(viewportMax(max), value))
  } catch {
    return fallback
  }
}

export const usePanelResize = (storageKey: string, fallbackWidth: number, min = 300, max = 560) => {
  const [width, setWidth] = useState(() => readStoredWidth(storageKey, fallbackWidth, min, max))
  const [dragging, setDragging] = useState(false)
  const stateRef = useRef({ width, min, max })
  stateRef.current.width = width
  stateRef.current.min = min
  stateRef.current.max = max

  const clamp = useCallback((value: number) => {
    return Math.max(stateRef.current.min, Math.min(viewportMax(stateRef.current.max), value))
  }, [])

  const onHandlePointerDown = useCallback(
    (event: React.PointerEvent) => {
      if (event.button !== 0) {
        return
      }
      event.preventDefault()
      const startX = event.clientX
      const startWidth = stateRef.current.width
      setDragging(true)
      const previousCursor = document.body.style.cursor
      document.body.style.cursor = 'col-resize'
      const onMove = (moveEvent: PointerEvent) => {
        setWidth(clamp(startWidth + (startX - moveEvent.clientX)))
      }
      const onUp = () => {
        setDragging(false)
        document.body.style.cursor = previousCursor
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [clamp]
  )

  const resetWidth = useCallback(() => setWidth(fallbackWidth), [fallbackWidth])

  const nudgeWidth = useCallback((delta: number) => setWidth((value) => clamp(value + delta)), [clamp])

  useEffect(() => {
    if (!dragging) {
      try {
        localStorage.setItem(storageKey, String(Math.round(width)))
      } catch {
      }
    }
  }, [width, dragging, storageKey])

  return { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth }
}
