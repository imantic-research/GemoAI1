import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import {
  addFourPointStar,
  computePulseEnvelope,
  computeStarPitch,
  computeStarShimmer,
  computeVisibleEdgeFeather,
  sampleStarCell,
  STILL_PHASE_SEC,
} from './pulseMath.js'
import { isMotionOff } from '../../app/appearance.js'
import styles from './ComposerLightPulse.module.css'

type PulseTheme = 'light' | 'dark' | 'soft'

const readTheme = (): PulseTheme => {
  if (typeof document === 'undefined') return 'light'
  const body = document.body
  if (body.hasAttribute('data-ds-soft-theme')) return 'soft'
  return body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
}

/** Star fill per theme: soft watercolor in light, luminous in dark, warm in soft. */
const STAR_TONE: Record<PulseTheme, { sat: number; light: number }> = {
  light: { sat: 56, light: 50 },
  dark: { sat: 76, light: 68 },
  soft: { sat: 64, light: 64 },
}

const HUE_BUCKETS = 45 // 8° steps around the wheel
const ALPHA_STEPS = 20 // 0.05 opacity steps

const findClipBounds = (el: HTMLElement): { left: number; right: number } => {
  const rect = el.getBoundingClientRect()
  let left = 0
  let right = window.innerWidth
  let node = el.parentElement
  while (node && node !== document.body) {
    const style = getComputedStyle(node)
    if (style.overflowX === 'hidden' || style.overflowX === 'clip') {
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

type BucketStar = { x: number; y: number; radius: number }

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

    // Per-frame star buckets (hue × alpha) — one fill per bucket.
    const buckets = new Map<number, BucketStar[]>()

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

      const theme = readTheme()
      const dark = theme !== 'light'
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
      const tone = STAR_TONE[theme]

      // Collect stars into (hue × alpha) buckets: one path + one fill per bucket
      // instead of one fill + one style string per star (far fewer GPU/CPU ops).
      buckets.clear()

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
          const hueBucket = ((Math.round(cell.hueDeg / 8) % HUE_BUCKETS) + HUE_BUCKETS) % HUE_BUCKETS
          const alphaBucket = Math.min(ALPHA_STEPS, Math.max(1, Math.round(opacity * ALPHA_STEPS)))
          const key = hueBucket * (ALPHA_STEPS + 1) + alphaBucket
          let list = buckets.get(key)
          if (!list) {
            list = []
            buckets.set(key, list)
          }
          list.push({ x, y, radius: cell.radius * (0.94 + 0.06 * shimmer) })
        }
      }

      for (const [key, stars] of buckets) {
        const hueBucket = Math.floor(key / (ALPHA_STEPS + 1))
        const alphaBucket = key % (ALPHA_STEPS + 1)
        const alpha = alphaBucket / ALPHA_STEPS
        ctx.fillStyle = `hsla(${hueBucket * 8}, ${tone.sat}%, ${tone.light}%, ${alpha.toFixed(2)})`
        ctx.beginPath()
        for (const star of stars) {
          addFourPointStar(ctx, star.x, star.y, star.radius)
        }
        ctx.fill()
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

    // Note: restarting the loop (tab return, Reduce Motion toggle, theme change)
    // must NOT reset pulseStartRef — the wave continues from where it was
    // instead of snapping back to a coral crest every time.
    const syncLoop = () => {
      resize()
      if (document.hidden || isMotionOff()) {
        stopLoop()
        renderFrame(performance.now(), true)
        return
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const resistor = new ResizeObserver(() => {
      resize()
      if (isMotionOff()) {
        renderFrame(performance.now(), true)
      }
    })
    if (typeof ResizeObserver !== 'undefined') {
      resistor.observe(canvas)
      // Also watch parent clip container (e.g. sidebar collapse/expand)
      if (canvas.parentElement?.parentElement) {
        resistor.observe(canvas.parentElement.parentElement)
      }
    }

    const bodyObserver = new MutationObserver(syncLoop)
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-ds-dark-theme', 'data-ds-soft-theme'],
    })

    const onVisibility = () => syncLoop()
    document.addEventListener('visibilitychange', onVisibility)
    // Zoom / monitor DPR change: canvas backing store must be rebuilt.
    window.addEventListener('resize', syncLoop)

    syncLoop()

    return () => {
      stopLoop()
      resistor.disconnect()
      bodyObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('resize', syncLoop)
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
