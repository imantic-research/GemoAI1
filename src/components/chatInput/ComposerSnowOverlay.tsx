import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { createSnowflakes, drawCrystalFlake, stepSnowflakes, type Snowflake } from './snowMath.js'
import styles from './ComposerSnowOverlay.module.css'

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

export const ComposerSnowOverlay = ({ active }: { active: boolean }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    if (!active || isReducedMotion()) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    let flakes: Snowflake[] = []
    let rafId: number | null = null
    let lastTs = performance.now()
    const startTs = lastTs

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, Math.floor(rect.width))
      height = Math.max(1, Math.floor(rect.height))
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const count = width < 480 ? 34 : 52
      flakes = createSnowflakes(count, width, height)
    }

    const render = (now: number) => {
      if (document.hidden || isReducedMotion()) {
        ctx.clearRect(0, 0, width, height)
        rafId = null
        return
      }
      const dt = (now - lastTs) / 1000
      lastTs = now
      const elapsed = (now - startTs) / 1000

      stepSnowflakes(flakes, dt, width, height, elapsed)
      ctx.clearRect(0, 0, width, height)

      const dark = isDarkTheme()
      const rgb = dark ? '224, 242, 254' : '125, 185, 232'
      const alphaScale = dark ? 0.92 : 0.65

      ctx.lineWidth = 0.85
      ctx.lineCap = 'round'

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i]!
        // Gentle top & bottom edge fade so flakes appear smoothly out of frost
        const edgeFade = Math.min(
          1,
          Math.max(0, Math.min(f.y / 18, (height - f.y) / 22))
        )
        const alpha = f.opacity * alphaScale * edgeFade
        if (alpha <= 0.02) continue

        if (f.crystal && f.radius > 1.35) {
          ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
          drawCrystalFlake(ctx, f.x, f.y, f.radius * 1.45)
        } else {
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
          ctx.beginPath()
          ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      rafId = requestAnimationFrame(render)
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    rafId = requestAnimationFrame(render)

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
      ctx.clearRect(0, 0, width, height)
    }
  }, [active])

  return (
    <div
      className={clsx(styles.root, active && styles.active)}
      data-composer-snow={active ? 'active' : 'idle'}
      aria-hidden="true"
    >
      <div className={styles.frostVeil} />
      <canvas ref={canvasRef} className={styles.canvas} />
    </div>
  )
}
