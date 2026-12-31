import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import {
  addFourPointStar,
  computeBodySignature,
  computeGlowPools,
  computePulseEnvelope,
  computeStarPitch,
  computeStarShimmer,
  computeVisibleEdgeFeather,
  resolvePulseTheme,
  sampleStarCell,
  PULSE_TONE,
  STILL_PHASE_SEC,
  type GlowPool,
  type PulseGeometry,
} from './pulseMath.js'
import { isMotionOff } from '../../app/appearance.js'
import styles from './ComposerLightPulse.module.css'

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

/** Find the composer capsule the pulse sits under (sibling inside the same host). */
const findCapsule = (canvas: HTMLElement): HTMLElement | null => {
  const host = canvas.parentElement?.parentElement ?? null
  return host ? host.querySelector('[data-composer-capsule]') : null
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
  const syncRef = useRef<(() => void) | null>(null)

  // Restart the pulse wave cleanly whenever the user taps or focuses the composer.
  // Only `pulseKey` resets the phase — blur, tab return, theme and motion changes never do.
  useEffect(() => {
    pulseStartRef.current = performance.now()
  }, [pulseKey])

  // Focus/blur only flips a ref and asks the loop to re-decide; observers and
  // listeners are created once for the lifetime of the component.
  useEffect(() => {
    activeRef.current = active
    syncRef.current?.()
  }, [active])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const geometry: PulseGeometry = {
      width: 0,
      height: 0,
      capsuleTop: 0,
      capsuleBottom: 0,
      clipLeft: 0,
      clipRight: 0,
    }
    let dpr = 1
    let rafId: number | null = null
    let signature = ''
    // Reusable flat star buckets: key → [x, y, radius, …]. Cleared with
    // length = 0 so a frame never allocates per-star objects.
    const buckets = new Map<number, number[]>()

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      geometry.width = Math.max(1, Math.floor(rect.width))
      geometry.height = Math.max(1, Math.floor(rect.height))
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.floor(geometry.width * dpr)
      const targetH = Math.floor(geometry.height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const bounds = findClipBounds(canvas)
      geometry.clipLeft = bounds.left
      geometry.clipRight = bounds.right > bounds.left ? bounds.right : geometry.width
      const capsule = findCapsule(canvas)
      if (capsule) {
        const capsuleRect = capsule.getBoundingClientRect()
        geometry.capsuleTop = capsuleRect.top - rect.top
        geometry.capsuleBottom = capsuleRect.bottom - rect.top
      } else {
        geometry.capsuleTop = geometry.height * 0.78
        geometry.capsuleBottom = geometry.height * 0.98
      }
    }

    const drawPool = (pool: GlowPool, sat: number, light: number) => {
      ctx.save()
      ctx.translate(pool.cx, pool.cy)
      ctx.scale(Math.max(pool.rx, 80), Math.max(pool.ry, 48))
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      const h = ((pool.hueDeg % 360) + 360) % 360
      grad.addColorStop(0, `hsla(${h}, ${sat}%, ${light}%, ${pool.alpha.toFixed(3)})`)
      grad.addColorStop(
        0.46,
        `hsla(${(h + 24) % 360}, ${sat}%, ${light}%, ${(pool.alpha * 0.34).toFixed(3)})`
      )
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = grad
      ctx.fillRect(-1, -1, 2, 2)
      ctx.restore()
    }

    const renderFrame = (now: number, forceStill: boolean) => {
      if (geometry.width <= 0 || geometry.height <= 0) return
      ctx.clearRect(0, 0, geometry.width, geometry.height)
      // Reduce Motion: the layer is hidden by CSS and the canvas stays empty.
      if (isMotionOff()) return

      const theme = resolvePulseTheme(document.body)
      const tone = PULSE_TONE[theme]
      const elapsedSec = Math.max(0, (now - pulseStartRef.current) / 1000)
      const envelope = computePulseEnvelope(forceStill ? STILL_PHASE_SEC : elapsedSec, forceStill, theme)

      // Unfocused: a whisper of the calm pool (no wave, no twinkle)
      const activeScale = activeRef.current ? 1 : 0.24
      const effectiveStrength = envelope.strength * activeScale
      if (effectiveStrength <= 0.004) return

      const scaledEnv = { ...envelope, strength: effectiveStrength }
      const pools = computeGlowPools(geometry, scaledEnv, tone)

      // Hero: the light the capsule sits on, centred under its bottom edge.
      drawPool(pools.under, tone.glowSat, tone.glowLight)
      drawPool(pools.wingLeft, tone.glowSat, tone.glowLight)
      drawPool(pools.wingRight, tone.glowSat, tone.glowLight)

      // Alternating staggered rows of tiny four-point star lights (halo above, sparkle below)
      const { width, height, clipLeft, clipRight } = geometry
      const visibleW = Math.max(1, clipRight - clipLeft)
      const scale = Math.max(0.75, Math.min(1.35, visibleW / 560))
      const pitch = computeStarPitch(visibleW)
      const rows = Math.ceil(height / pitch)
      const startCol = Math.max(0, Math.floor(clipLeft / pitch) - 1)
      const endCol = Math.min(Math.ceil(width / pitch), Math.ceil(clipRight / pitch) + 1)
      for (const list of buckets.values()) list.length = 0

      for (let row = 0; row <= rows; row += 1) {
        const y = row * pitch
        const offsetX = row % 2 === 0 ? 0 : pitch / 2
        for (let col = startCol; col <= endCol; col += 1) {
          const x = col * pitch + offsetX
          if (x < clipLeft || x > clipRight) continue
          const edgeFeather = computeVisibleEdgeFeather(x, clipLeft, clipRight, 76)
          if (edgeFeather <= 0.01) continue
          const cell = sampleStarCell(x, y, geometry, scaledEnv, scale, tone)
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
          list.push(x, y, cell.radius * (0.94 + 0.06 * shimmer))
        }
      }

      for (const [key, stars] of buckets) {
        if (stars.length === 0) continue
        const hueBucket = Math.floor(key / (ALPHA_STEPS + 1))
        const alphaBucket = key % (ALPHA_STEPS + 1)
        const alpha = alphaBucket / ALPHA_STEPS
        ctx.fillStyle = `hsla(${hueBucket * 8}, ${tone.starSat}%, ${tone.starLight}%, ${alpha.toFixed(2)})`
        ctx.beginPath()
        for (let i = 0; i < stars.length; i += 3) {
          addFourPointStar(ctx, stars[i], stars[i + 1], stars[i + 2])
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

    const shouldAnimate = () => activeRef.current && !document.hidden && !isMotionOff()

    const tick = (now: number) => {
      rafId = null
      if (!shouldAnimate()) {
        renderFrame(now, true)
        return
      }
      renderFrame(now, false)
      rafId = requestAnimationFrame(tick)
    }

    // The loop runs only while the composer is focused and visible; idle,
    // hidden tabs and Reduce Motion get one still frame and no rAF at all.
    const syncLoop = () => {
      resize()
      if (!shouldAnimate()) {
        stopLoop()
        renderFrame(performance.now(), true)
        return
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(tick)
      }
    }
    syncRef.current = syncLoop

    const onResize = () => syncLoop()
    let resistor: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resistor = new ResizeObserver(onResize)
      resistor.observe(canvas)
      const capsule = findCapsule(canvas)
      if (capsule) resistor.observe(capsule)
    }

    // Only a real theme / motion change re-measures; unrelated body class
    // toggles (modals, palette, density…) are ignored without touching layout.
    const onBodyMutation = () => {
      const next = computeBodySignature(document.body, isMotionOff())
      if (next === signature) return
      signature = next
      syncLoop()
    }
    signature = computeBodySignature(document.body, isMotionOff())
    const bodyObserver = new MutationObserver(onBodyMutation)
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-ds-dark-theme', 'data-ds-soft-theme'],
    })

    const onVisibility = () => syncLoop()
    document.addEventListener('visibilitychange', onVisibility)
    // Zoom / monitor DPR change: canvas backing store must be rebuilt.
    window.addEventListener('resize', onResize)

    syncLoop()

    return () => {
      syncRef.current = null
      stopLoop()
      resistor?.disconnect()
      bodyObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('resize', onResize)
    }
  }, [])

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
