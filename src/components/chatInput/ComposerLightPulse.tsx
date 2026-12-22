import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import {
  computePulseEnvelope,
  computeStarPitch,
  drawFourPointStar,
  sampleStarCell,
  STILL_PHASE_SEC,
} from './pulseMath.js'
import styles from './ComposerLightPulse.module.css'

const isReducedMotion = (): boolean => {
  if (typeof document === 'undefined') return false
  if (
    document.body.classList.contains('motion-off') ||
    document.body.classList.contains('motion-reduced')
  ) {
    return true
  }
  return (
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  )
}

const isDarkTheme = (): boolean =>
  typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme')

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
    let rafId: number | null = null

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, Math.floor(rect.width))
      height = Math.max(1, Math.floor(rect.height))
      dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      const targetW = Math.floor(width * dpr)
      const targetH = Math.floor(height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const renderFrame = (now: number, forceStill: boolean) => {
      if (width <= 0 || height <= 0) return
      ctx.clearRect(0, 0, width, height)

      const dark = isDarkTheme()
      const elapsedSec = Math.max(0, (now - pulseStartRef.current) / 1000)
      const envelope = computePulseEnvelope(
        forceStill ? STILL_PHASE_SEC : elapsedSec,
        forceStill
      )

      // When unfocused, show only a whisper of the calm cool pool (no busy wave)
      const activeScale = activeRef.current ? 1 : 0.22
      const effectiveStrength = envelope.strength * activeScale
      if (effectiveStrength <= 0.004) return

      const scale = Math.max(0.75, Math.min(1.35, width / 560))
      const glowAlpha = effectiveStrength * (dark ? 0.26 : 0.15)
      const hue = Math.round(envelope.hueDeg)
      const satGlow = dark ? 76 : 70
      const lightGlow = dark ? 60 : 66

      ctx.save()
      ctx.translate(width / 2, height * 0.78)
      ctx.scale(Math.max(width * 0.44, 160), Math.max(height * 0.62, 100))
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      grad.addColorStop(0, `hsla(${hue}, ${satGlow}%, ${lightGlow}%, ${glowAlpha.toFixed(3)})`)
      grad.addColorStop(0.5, `hsla(${hue}, ${satGlow}%, ${lightGlow}%, ${(glowAlpha * 0.35).toFixed(3)})`)
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.fillStyle = grad
      ctx.fillRect(-1.1, -1.1, 2.2, 2.2)
      ctx.restore()

      // Alternating staggered rows of tiny four-point diamond star lights
      const pitch = computeStarPitch(width)
      const rows = Math.ceil(height / pitch)
      const cols = Math.ceil(width / pitch)
      const scaledEnv = { ...envelope, strength: effectiveStrength }

      for (let row = 0; row <= rows; row += 1) {
        const y = row * pitch
        if (y / height < 0.12) continue
        const offsetX = row % 2 === 0 ? 0 : pitch / 2
        for (let col = 0; col <= cols; col += 1) {
          const x = col * pitch + offsetX
          const unitX = x / width
          if (unitX < 0.02 || unitX > 0.98) continue
          const cell = sampleStarCell(x, y, width, height, scaledEnv, scale, !dark)
          if (!cell) continue
          const sat = dark ? 68 : 64
          const light = dark ? 72 : 56
          ctx.fillStyle = `hsla(${Math.round(cell.hueDeg)}, ${sat}%, ${light}%, ${cell.opacity.toFixed(3)})`
          drawFourPointStar(ctx, x, y, cell.radius)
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
      if (document.hidden || isReducedMotion()) {
        stopLoop()
        renderFrame(now, true)
        return
      }
      renderFrame(now, false)
      rafId = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      resize()
      if (document.hidden || isReducedMotion()) {
        stopLoop()
        renderFrame(performance.now(), true)
        return
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(tick)
      }
    }

    const resizeObserver = new ResizeObserver(() => {
      resize()
      if (isReducedMotion()) {
        renderFrame(performance.now(), true)
      }
    })
    resizeObserver.observe(canvas)

    const bodyObserver = new MutationObserver(syncLoop)
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-ds-dark-theme'],
    })

    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const onMqChange = () => syncLoop()
    mq?.addEventListener?.('change', onMqChange)

    const onVisibility = () => syncLoop()
    document.addEventListener('visibilitychange', onVisibility)

    syncLoop()

    return () => {
      stopLoop()
      resizeObserver.disconnect()
      bodyObserver.disconnect()
      mq?.removeEventListener?.('change', onMqChange)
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
