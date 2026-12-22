import clsx from 'clsx'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  INTRO_DURATION_MS,
  LOOP_DURATION_MS,
  sampleMorphFrame,
} from './morphLoaderMath.js'
import { isMotionOff } from '../../app/appearance.js'
import styles from './MorphLoader.module.css'

const EXIT_MS = 360

export const MorphLoader = ({
  mode = 'inline',
  size = 56,
  label,
  error = false,
  progress,
  ready = true,
  onComplete,
}: {
  /** 'inline' for loading states; 'intro' for one-shot app launch morph reveal */
  mode?: 'inline' | 'intro'
  size?: number
  label?: string
  /** Settle immediately into static error state without obscuring retry actions */
  error?: boolean
  /** Optional 0..1 known progress value exposed to assistive tech */
  progress?: number
  /** For intro mode: waits for app readiness before completing exit */
  ready?: boolean
  onComplete?: () => void
}) => {
  const gradId = useId().replace(/:/g, '')
  const [frameProgress, setFrameProgress] = useState<number>(() =>
    error || isMotionOff() ? 1 : 0
  )
  const [exiting, setExiting] = useState(false)
  const [done, setDone] = useState(false)
  const [announced, setAnnounced] = useState('')
  const finishedRef = useRef(false)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onCompleteRef = useRef(onComplete)
  onCompleteRef.current = onComplete
  const readyRef = useRef(ready)
  readyRef.current = ready

  const finishIntro = useCallback(
    (instant: boolean) => {
      if (finishedRef.current) return
      finishedRef.current = true
      setAnnounced('Ready')

      if (instant || isMotionOff()) {
        setDone(true)
        onCompleteRef.current?.()
        return
      }

      setExiting(true)
      exitTimerRef.current = setTimeout(() => {
        setDone(true)
        exitTimerRef.current = null
        onCompleteRef.current?.()
      }, EXIT_MS)
    },
    []
  )

  useEffect(() => () => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current)
    }
  }, [])

  // For intro mode: skip immediately when Reduce Motion is enabled in Settings
  useEffect(() => {
    if (mode !== 'intro') return
    if (isMotionOff()) {
      finishIntro(true)
    }
  }, [mode, finishIntro])

  // Keyboard skip for intro mode (Escape / Enter / Space)
  useEffect(() => {
    if (mode !== 'intro' || done) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        finishIntro(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, done, finishIntro])

  // Smooth rAF morph loop driven strictly by Settings → Reduce Motion
  useEffect(() => {
    if (done) return
    if (error) {
      setFrameProgress(1)
      return
    }

    let rafId: number | null = null
    let start = performance.now()

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const tick = (now: number) => {
      if (finishedRef.current) return
      if (document.hidden || isMotionOff()) {
        stopLoop()
        setFrameProgress(1)
        if (mode === 'intro' && isMotionOff()) {
          finishIntro(true)
        }
        return
      }
      const elapsed = Math.max(0, now - start)
      if (mode === 'intro') {
        const p = Math.min(1, elapsed / INTRO_DURATION_MS)
        setFrameProgress(p)
        if (p >= 1) {
          if (readyRef.current) {
            finishIntro(false)
            return
          }
          // App still loading past intro sequence -> hold gentle slow cycle on hexagon
          const hold = 0.85 + 0.15 * Math.sin(elapsed * 0.004)
          setFrameProgress(hold)
        }
      } else {
        // Ping-pong smoothly across all 4 silhouettes in inline loading mode
        const cycle = (elapsed % (LOOP_DURATION_MS * 2)) / LOOP_DURATION_MS
        const p = cycle <= 1 ? cycle : 2 - cycle
        setFrameProgress(p)
      }
      rafId = requestAnimationFrame(tick)
    }

    const syncLoop = () => {
      if (document.hidden || isMotionOff()) {
        stopLoop()
        setFrameProgress(1)
        if (mode === 'intro' && isMotionOff()) {
          finishIntro(true)
        }
        return
      }
      if (rafId === null && !finishedRef.current) {
        start = performance.now()
        rafId = requestAnimationFrame(tick)
      }
    }

    const bodyObserver = new MutationObserver(syncLoop)
    bodyObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class'],
    })

    const onVisibility = () => syncLoop()
    document.addEventListener('visibilitychange', onVisibility)

    syncLoop()
    return () => {
      stopLoop()
      bodyObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [mode, error, done, finishIntro])

  const frame = useMemo(
    () => sampleMorphFrame(frameProgress, size, 96),
    [frameProgress, size]
  )

  if (mode === 'intro' && done) {
    return null
  }

  const icon = (
    <div
      className={styles.iconStage}
      style={{ width: size, height: size }}
      data-morph-stage={frame.stageIndex}
      aria-hidden="true"
    >
      <div
        className={styles.glowHalo}
        style={{
          background: `radial-gradient(circle, ${frame.stops[0]} 0%, ${frame.stops[1]} 45%, transparent 74%)`,
        }}
      />
      <svg
        className={styles.svg}
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        fill="none"
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={frame.stops[0]} />
            <stop offset="50%" stopColor={frame.stops[1]} />
            <stop offset="100%" stopColor={frame.stops[2]} />
          </linearGradient>
        </defs>
        <path
          d={frame.d}
          fill={`url(#${gradId})`}
          style={{
            transformOrigin: `${size / 2}px ${size / 2}px`,
            transform: `rotate(${frame.rotationDeg.toFixed(1)}deg) scale(${frame.scale.toFixed(3)})`,
          }}
        />
      </svg>
    </div>
  )

  if (mode === 'intro') {
    return (
      <div
        className={clsx(styles.introOverlay, exiting && styles.introExiting)}
        data-morph-intro=""
        role="status"
        aria-live="polite"
        aria-label={label ?? 'Loading Gemo AI'}
        onClick={() => finishIntro(false)}
      >
        {icon}
        <span className={styles.srOnly}>{announced || label || 'Loading Gemo AI'}</span>
        <button
          type="button"
          className={styles.skipHint}
          onClick={(event) => {
            event.stopPropagation()
            finishIntro(false)
          }}
        >
          Skip
        </button>
      </div>
    )
  }

  return (
    <div
      className={styles.inlineRoot}
      role="status"
      aria-live="polite"
      aria-valuemin={progress !== undefined ? 0 : undefined}
      aria-valuemax={progress !== undefined ? 100 : undefined}
      aria-valuenow={progress !== undefined ? Math.round(progress * 100) : undefined}
      data-morph-loader=""
    >
      {icon}
      {label ? <span className={styles.label}>{label}</span> : null}
    </div>
  )
}
