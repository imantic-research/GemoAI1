import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  createLiveOrb,
  fallbackFaceStyle,
  isDarkTheme,
  resolveVariant,
  watchTheme,
  type LiveOrbInstance,
  type LiveOrbOptions,
} from './liveOrb.js'
import styles from './ThinkingOrb.module.css'

export type ThinkingOrbProps = Omit<LiveOrbOptions, 'onHasGl'> & {
  className?: string
  /** Edge length in CSS pixels. Default `24`. */
  size?: number
}

/**
 * The AI face beside a settled "Thought for …" header: an evenly lit sphere
 * whose eyes follow the pointer, glance around when it rests, and blink.
 * Without WebGL it stays on a CSS face with the same colours.
 */
export const ThinkingOrb = ({
  className,
  size = 24,
  variant,
  color,
  eyeColor,
  colors,
  interactive = true,
  blink = true,
  theme = 'auto',
}: ThinkingOrbProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const instanceRef = useRef<LiveOrbInstance | null>(null)
  const [hasGl, setHasGl] = useState(false)
  const [dark, setDark] = useState(() => isDarkTheme())
  // The engine (and its GPU context) only exists while the face is near the
  // viewport, so a long conversation never holds more than a few contexts.
  const [near, setNear] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const sync = () => setDark(isDarkTheme())
    sync()
    return watchTheme(sync)
  }, [theme])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const io = new IntersectionObserver(
      ([entry]) => setNear(Boolean(entry?.isIntersecting)),
      { rootMargin: '240px 0px' }
    )
    io.observe(root)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!near) return
    const canvas = canvasRef.current
    if (!canvas) return
    instanceRef.current = createLiveOrb(canvas, {
      variant,
      color,
      eyeColor,
      colors,
      interactive,
      blink,
      theme,
      onHasGl: setHasGl,
    })
    return () => {
      instanceRef.current?.destroy()
      instanceRef.current = null
      setHasGl(false)
    }
    // The engine reads live options through setOptions; mount once per visibility.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near])

  useEffect(() => {
    instanceRef.current?.setOptions({
      variant,
      color,
      eyeColor,
      colors,
      interactive,
      blink,
      theme,
      onHasGl: setHasGl,
    })
  }, [variant, color, eyeColor, colors, interactive, blink, theme])

  const resolved = resolveVariant(variant, color, eyeColor, colors, dark)

  return (
    <div
      ref={rootRef}
      className={clsx(styles.orb, className)}
      style={{ width: size, height: size, ['--orb-size' as string]: `${size}px` }}
      aria-hidden
    >
      {!hasGl ? (
        <div className={styles.fallback} style={fallbackFaceStyle(resolved)}>
          <span className={styles.eye} style={{ backgroundColor: resolved.eye, left: '31%' }} />
          <span className={styles.eye} style={{ backgroundColor: resolved.eye, left: '56%' }} />
        </div>
      ) : null}
      <canvas ref={canvasRef} className={styles.canvas} />
    </div>
  )
}

export default ThinkingOrb
