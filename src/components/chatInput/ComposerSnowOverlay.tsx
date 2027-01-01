import clsx from 'clsx'
import { useEffect, useRef } from 'react'
import { createSnowflakes, drawCrystalFlake, stepSnowflakes, type Snowflake } from './snowMath.js'
import { isMotionOff } from '../../app/appearance.js'
import styles from './ComposerSnowOverlay.module.css'

const isDarkTheme = (): boolean =>
  typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme')

export const ComposerSnowOverlay = ({ active }: { active: boolean }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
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

    const clearCanvas = () => {
      if (width > 0 && height > 0) {
        ctx.clearRect(0, 0, width, height)
      }
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const nextW = Math.max(1, Math.floor(rect.width))
      const nextH = Math.max(1, Math.floor(rect.height))
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.floor(nextW * dpr)
      const targetH = Math.floor(nextH * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      const count = nextW < 480 ? 36 : 56
      if (flakes.length !== count || width === 0 || height === 0) {
        flakes = createSnowflakes(count, nextW, nextH)
      } else {
        // Preserve active flake positions proportionally so typing/panel resize never teleports snow
        const sx = nextW / width
        const sy = nextH / height
        for (let i = 0; i < flakes.length; i += 1) {
          const f = flakes[i]!
          f.x = Math.max(0, Math.min(nextW, f.x * sx))
          f.y = Math.max(-8, Math.min(nextH + 6, f.y * sy))
        }
      }
      width = nextW
      height = nextH
    }

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const render = (now: number) => {
      if (!active || document.hidden || isMotionOff()) {
        stopLoop()
        clearCanvas()
        return
      }
      const dt = (now - lastTs) / 1000
      lastTs = now
      const elapsed = (now - startTs) / 1000

      stepSnowflakes(flakes, dt, width, height, elapsed)
      ctx.clearRect(0, 0, width, height)

      const dark = isDarkTheme()
      const rgb = dark ? '224, 242, 254' : '116, 178, 228'
      const glowRgb = dark ? '186, 230, 253' : '147, 197, 253'
      const alphaScale = dark ? 0.94 : 0.72

      ctx.lineWidth = 0.85
      ctx.lineCap = 'round'

      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i]!
        // Gentle top & bottom edge fade so flakes emerge and dissolve smoothly in the frost
        const edgeFade = Math.min(
          1,
          Math.max(0, Math.min(f.y / 18, (height - f.y) / 22))
        )
        const alpha = f.opacity * alphaScale * edgeFade
        if (alpha <= 0.02) continue

        if (f.crystal && f.radius > 1.35) {
          ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
          drawCrystalFlake(ctx, f.x, f.y, f.radius * 1.55)
        } else {
          if (f.radius > 1.9) {
            ctx.fillStyle = `rgba(${glowRgb}, ${(alpha * 0.28).toFixed(3)})`
            ctx.beginPath()
            ctx.arc(f.x, f.y, f.radius * 1.85, 0, Math.PI * 2)
            ctx.fill()
          }
          ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
          ctx.beginPath()
          ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      rafId = requestAnimationFrame(render)
    }

    const syncLoop = () => {
      if (!active || document.hidden || isMotionOff()) {
        stopLoop()
        clearCanvas()
        return
      }
      resize()
      lastTs = performance.now()
      if (rafId === null) {
        rafId = requestAnimationFrame(render)
      }
    }

    const resizeObserver = new ResizeObserver(() => {
      if (active && !isMotionOff()) {
        resize()
      }
    })
    resizeObserver.observe(canvas)

    // React instantly to Settings → Reduce Motion toggle and theme switches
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
      clearCanvas()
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
