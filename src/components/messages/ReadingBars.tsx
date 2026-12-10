import { Fragment, useEffect, useRef } from 'react'
import clsx from 'clsx'

import styles from './ReadingBars.module.css'

const BAR_XS = [1, 5, 9, 13]

const WAVE_BEGINS = ['0s', '-1.2s', '-0.8s', '-0.4s']

const STATIC_PLAYING_HEIGHTS = [7, 14, 4, 10]

const EASE_IN_OUT = '0.42 0 0.58 1'

const SWEEP_CLASSES = [styles.sweep1, styles.sweep2, styles.sweep3, styles.sweep4]

export function ReadingBars({ mode }: { mode: 'loading' | 'playing' }) {
  const reducedMotion = useMotionOff()
  const playing = mode === 'playing'

  const svgRef = useRef<SVGSVGElement>(null)
  useEffect(() => {
    svgRef.current?.unpauseAnimations()
  }, [])

  return (
    <svg
      ref={svgRef}
      className={clsx(styles.bars, playing ? styles.playing : styles.loading)}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {BAR_XS.map((x, index) => {
        const height = playing ? (reducedMotion ? STATIC_PLAYING_HEIGHTS[index] : 14) : 4
        const y = (16 - height) / 2
        return (
          <Fragment key={index}>
            <rect className={styles.bar} x={x} y={y} width={2} height={height} rx={1}>
              {playing && !reducedMotion && (
                <>
                  <animate
                    attributeName="height"
                    values="14;4;14"
                    keyTimes="0;0.5;1"
                    calcMode="spline"
                    keySplines={`${EASE_IN_OUT};${EASE_IN_OUT}`}
                    dur="1.6s"
                    begin={WAVE_BEGINS[index]}
                    repeatCount="indefinite"
                  />
                  <animate
                    attributeName="y"
                    values="1;6;1"
                    keyTimes="0;0.5;1"
                    calcMode="spline"
                    keySplines={`${EASE_IN_OUT};${EASE_IN_OUT}`}
                    dur="1.6s"
                    begin={WAVE_BEGINS[index]}
                    repeatCount="indefinite"
                  />
                </>
              )}
            </rect>
            {!playing && (
              <rect
                className={clsx(styles.sweep, SWEEP_CLASSES[index])}
                x={x}
                y={y}
                width={2}
                height={height}
                rx={1}
              />
            )}
          </Fragment>
        )
      })}
    </svg>
  )
}

function useMotionOff() {
  // v0.7.6 — إصلاح من الجذور: حركة الأشرطة لا تتعلق بمود الأيقونات؛
  // القفل الوحيد هو تقليل الحركة في نظام التشغيل (إتاحة).
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
