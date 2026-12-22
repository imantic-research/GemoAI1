import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import {
  computePulseEnvelope,
  computeStarPitch,
  computeStarShimmer,
  computeVisibleEdgeFeather,
  drawFourPointStar,
  sampleStarCell,
  STILL_PHASE_SEC,
} from './pulseMath.js'
import { isMotionOff } from '../../app/appearance.js'
import styles from './ComposerLightPulse.module.css'

const isDarkTheme = (): boolean =>
  typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme')

const findClipBounds = (el: HTMLElement): { left: number; right: number } => {
  const rect = el.getBoundingClientRect()
  let left = 0
  let right = window.innerWidth
  let node = el.parentElement
  while (node && node !== document.body) {
    const ox = getComputedStyle(node).overflowX
    if (ox === 'hidden' || ox === 'clip') {
      const parentRect = node.getBoundingClientRect()
      left = Math.max(left, parentRect.left)
      right = Math.min(right, parentRect.right)
    }
    node = node.parentElement
  }
  return {
    left: Math.max(0, left - rect.left),
    right: Math.min(rect.width, right - rect.left),
  }
}

export const ComposerLightPulse = ({
  active,
  pulseKey,
}: {
  /** Whether the composer input is focused / active (fades glow in & breathes) */
  active: boolean
  /** Incremented on tap/focus to restart the 3.5s warm-to-violet wave cleanly */
  pulseKey: number
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pulseStartRef = useRef<number>(performance.now())
  const activeRef = useRef<boolean>(active)
  activeRef.current = active

  // Restart the pulse wave cleanly whenever the user taps or focuses the composer
  useEffect(() => {
    pulseStartRef.current = performance.now()
  }, [pulseKey, active])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    let dpr = 1
    let clipLeft = 0
    let clipRight = 0
    let rafId: number | null = null

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, Math.floor(rect.width))
      height = Math.max(1, Math.floor(rect.height))
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.floor(width * dpr)
      const targetH = Math.floor(height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const bounds = findClipBounds(canvas)
      clipLeft = bounds.left
      clipRight = bounds.right > bounds.left ? bounds.right : width
    }

    const renderFrame = (now: number, forceStill: boolean) => {
      if (width <= 0 || height <= 0) return
      ctx.clearRect(0, 0, width, height)

      // When Reduce Motion is ON in Settings, keep canvas completely still & clean
      if (forceStill && isMotionOff()) {
        return
      }

      const dark = isDarkTheme()
      const elapsedSec = Math.max(0, (now - pulseStartRef.current) / 1000)
      const envelope = computePulseEnvelope(
        forceStill ? STILL_PHASE_SEC : elapsedSec,
        forceStill
      )

      // When unfocused, show only a whisper of the calm cool pool (no busy wave)
      const activeScale = activeRef.current ? 1 : 0.24
      const effectiveStrength = envelope.strength * activeScale
      if (effectiveStrength <= 0.004) return

      const visibleW = Math.max(1, clipRight - clipLeft)
      const centerX = clipLeft + visibleW / 2
      const scale = Math.max(0.75, Math.min(1.35, visibleW / 560))
      const glowAlpha = effectiveStrength * (dark ? 0.25 : 0.14)
      const hue = Math.round(envelope.hueDeg)
      const satGlow = dark ? 76 : 68
      const lightGlow = dark ? 64 : 60

      // Helper: draw an ellipse radial gradient clamped cleanly inside the visible pane
      const drawPool = (cx: number, cy: number, rx: number, ry: number, h: number, alpha: number) => {
        ctx.save()
        ctx.translate(cx, cy)
        ctx.scale(Math.max(rx, 80), Math.max(ry, 60))
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
        grad.addColorStop(0, `hsla(${h % 360}, ${satGlow}%, ${lightGlow}%, ${alpha.toFixed(3)})`)
        grad.addColorStop(
          0.46,
          `hsla(${(h + 24) % 360}, ${satGlow}%, ${lightGlow}%, ${(alpha * 0.34).toFixed(3)})`
        )
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.fillStyle = grad
        ctx.fillRect(-1, -1, 2, 2)
        ctx.restore()
      }

      // Main rising center aurora kept strictly inside clipLeft..clipRight & top 0..height
      const maxCenterRx = Math.min(visibleW * 0.48, (clipRight - centerX) * 0.98, (centerX - clipLeft) * 0.98)
      const centerY = height * 0.72
      const maxCenterRy = Math.min(height * 0.68, centerY * 0.96)
      drawPool(centerX, centerY, maxCenterRx, maxCenterRy, hue, glowAlpha)

      // Left & right Gemini wing glows (blue/indigo left, violet/rose right) inside safe margins
      const wingOffset = Math.min(visibleW * 0.27, 290)
      const wingRx = Math.max(80, Math.min(visibleW * 0.22, wingOffset * 0.86))
      const wingRy = Math.min(height * 0.54, height * 0.64)
      const wingY = height * 0.64
      drawPool(centerX - wingOffset, wingY, wingRx, wingRy, (hue + 210) % 360, glowAlpha * 0.68)
      drawPool(centerX + wingOffset, wingY, wingRx, wingRy, (hue + 38) % 360, glowAlpha * 0.62)

      // Alternating staggered rows of tiny four-point diamond star lights
      const pitch = computeStarPitch(visibleW)
      const rows = Math.ceil(height / pitch)
      const startCol = Math.max(0, Math.floor(clipLeft / pitch) - 1)
      const endCol = Math.min(Math.ceil(width / pitch), Math.ceil(clipRight / pitch) + 1)
      const scaledEnv = { ...envelope, strength: effectiveStrength }

      for (let row = 0; row <= rows; row += 1) {
        const y = row * pitch
        if (y / height < 0.06) continue
        const offsetX = row % 2 === 0 ? 0 : pitch / 2
        for (let col = startCol; col <= endCol; col += 1) {
          const x = col * pitch + offsetX
          if (x < clipLeft || x > clipRight) continue
          const edgeFeather = computeVisibleEdgeFeather(x, clipLeft, clipRight, 76)
          if (edgeFeather <= 0.01) continue
          const cell = sampleStarCell(x, y, width, height, scaledEnv, scale, !dark)
          if (!cell) continue
          const shimmer = forceStill ? 1 : computeStarShimmer(row, col, elapsedSec)
          const opacity = Math.min(1, cell.opacity * edgeFeather * shimmer)
          if (opacity <= 0.008) continue
          const sat = dark ? 72 : 62
          const light = dark ? 78 : 54
          ctx.fillStyle = `hsla(${Math.round(cell.hueDeg)}, ${sat}%, ${light}%, ${opacity.toFixed(3)})`
          drawFourPointStar(ctx, x, y, cell.radius * (0.94 + 0.06 * shimmer))
        }
      }
    }

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const tick = (now: number) => {
      if (document.hidden || isMotionOff()) {
        stopLoop()
        renderFrame(now, true)
        return
      }
      renderFrame(now, false)
      rafId = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      resize()
      if (document.hidden || isMotionOff()) {
        stopLoop()
        renderFrame(performance.now(), true)
        return
      }
      if (rafId === null) {
        pulseStartRef.current = performance.now()
        rafId = requestAnimationFrame(tick)
      }
    }

    const resizeObserver = new ResizeObserver(() => {
      resize()
      if (isMotionOff()) {
        renderFrame(performance.now(), true)
      }
    })
    resizeObserver.observe(canvas)
    // Also watch parent clip container (e.g. sidebar collapse/expand)
    if (canvas.parentElement?.parentElement) {
      resizeObserver.observe(canvas.parentElement.parentElement)
    }

    const bodyObserver = new MutationObserver(syncLoop)
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-ds-dark-theme'],
    })

    const onVisibility = () => syncLoop()
    document.addEventListener('visibilitychange', onVisibility)

    syncLoop()

    return () => {
      stopLoop()
      resizeObserver.disconnect()
      bodyObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, pulseKey])

  return (
    <div
      className={clsx(styles.root, active && styles.active)}
      data-composer-pulse={active ? 'active' : 'idle'}
      data-pulse-key={pulseKey}
      aria-hidden="true"
    >
      <div className={styles.ambientPool} />
      <canvas ref={canvasRef} className={styles.canvas} />
      <div className={styles.bottomGlow} />
    </div>
  )
}
