import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * v9.6.1 面板宽度拖拽（Resizable Panels）：
 * 右侧面板（Artifacts / Search）左缘的可抓握把手 —— 拖动即调宽，
 * 宽度按面板持久化到 localStorage；双击把手恢复默认宽度。
 * 桌面专属（移动端面板为全屏浮层，由组件按 isMobile 条件渲染把手）。
 */

/** 面板最宽不超过「视口 − 620px」（侧栏 261 + 聊天区最小可用宽度），窄窗自动让位 */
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
  // 拖拽期间读取最新约束走 ref（避免闭包过期）；持久化只在松手后做一次
  const stateRef = useRef({ width, min, max })
  stateRef.current.width = width
  stateRef.current.min = min
  stateRef.current.max = max

  const clamp = useCallback((value: number) => {
    return Math.max(stateRef.current.min, Math.min(viewportMax(stateRef.current.max), value))
  }, [])

  /** 把手按下：接管全局 pointermove / pointerup，向左拖 = 变宽（面板贴右缘） */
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

  /** 双击把手：恢复默认宽度 */
  const resetWidth = useCallback(() => setWidth(fallbackWidth), [fallbackWidth])

  /** 键盘微调（左右方向键）：正数变宽、负数变窄 */
  const nudgeWidth = useCallback((delta: number) => setWidth((value) => clamp(value + delta)), [clamp])

  useEffect(() => {
    if (!dragging) {
      try {
        localStorage.setItem(storageKey, String(Math.round(width)))
      } catch {
        // 存储不可用时只在内存中生效
      }
    }
  }, [width, dragging, storageKey])

  return { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth }
}
