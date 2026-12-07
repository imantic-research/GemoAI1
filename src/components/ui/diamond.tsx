/**
 * Diamond — official loading-ui pattern (shadcn/ui), v1.4.0.
 *
 * Eight square pixels arranged around a diamond path, each fading in
 * sequence. The Gemo "working" icon for every Agent timeline unit that is
 * running: agent tools, execution stages / rounds, research stages, plan
 * steps, search / read-link rows and the unified flow header while work is
 * active (thinking uses the squares loader instead).
 *
 * Inherits `currentColor` so it reads as muted on a running Trace line and
 * follows destructive / success states — except when the optional `since`
 * clock (a real unit startedAt) pushes a long-running unit into the amber
 * (≥ 20s) or rose (≥ 45s) stage of the three-stage color clock.
 */
import { useEffect, useState } from "react"
import clsx from "clsx"

import styles from "./Diamond.module.css"

/** pixel centers on a 24×24 grid — clockwise around the diamond path */
const PIXEL_POSITIONS: readonly (readonly [number, number])[] = [
  [10.5, 1.5],
  [16.5, 4.5],
  [19.5, 10.5],
  [16.5, 16.5],
  [10.5, 19.5],
  [4.5, 16.5],
  [1.5, 10.5],
  [4.5, 4.5],
]

/** color-clock thresholds (ms) — calibrated to real tool durations */
const STAGE_AMBER_MS = 20_000
const STAGE_ROSE_MS = 45_000

const stageOf = (elapsed: number): 1 | 2 | 3 =>
  elapsed >= STAGE_ROSE_MS ? 3 : elapsed >= STAGE_AMBER_MS ? 2 : 1

export function Diamond({
  size = 16,
  since,
  className,
}: {
  /** Rendered box size in px (icon slot is 16px by default) */
  size?: number
  /**
   * Real start timestamp of the running unit. Provided → the three-stage
   * color clock tracks the unit's true elapsed time; omitted → the diamond
   * stays on the inherited color.
   */
  since?: number
  className?: string
}) {
  // 1s clock only while a `since` is tracked — and state changes only when
  // the stage boundary is crossed (no re-render per second)
  const [stage, setStage] = useState<1 | 2 | 3>(1)
  useEffect(() => {
    if (since === undefined) {
      setStage(1)
      return
    }
    const tick = () => {
      const next = stageOf(Date.now() - since)
      setStage((current) => (current === next ? current : next))
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [since])
  return (
    <span
      role="status"
      aria-label="Loading"
      className={clsx(
        styles.diamond,
        since !== undefined && stage === 2 && styles.stage2,
        since !== undefined && stage === 3 && styles.stage3,
        className
      )}
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        {PIXEL_POSITIONS.map(([x, y], index) => (
          <rect
            key={index}
            className={styles.pixel}
            style={{ "--pixel-index": index } as React.CSSProperties}
            x={x}
            y={y}
            width={3}
            height={3}
          />
        ))}
      </svg>
    </span>
  )
}
