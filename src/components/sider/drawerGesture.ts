export const DRAWER_EDGE_ZONE_PX = 40
export const DRAWER_SLOP_PX = 8
export const DRAWER_VERTICAL_LOCK_PX = 10
export const DRAWER_OPEN_RATIO = 0.32
export const DRAWER_CLOSE_RATIO = 0.25
export const DRAWER_VELOCITY_THRESHOLD = 0.35
export const DRAWER_VELOCITY_WINDOW_MS = 110
export const DRAWER_CLOSE_MS = 240
export const DRAWER_SWIPE_CLOSE_THRESHOLD = 72

export type DrawerGestureMode = 'open' | 'close'
export type DrawerGestureDecision = 'pending' | 'drag' | 'scroll'

export interface DrawerVelocitySample {
  /** Signed openness delta in px (positive = toward open, negative = toward close). */
  x: number
  /** High-resolution timestamp in ms (e.g. performance.now()). */
  t: number
}

/** Matches CSS width: min(304px, calc(100% - 48px)). */
export function computeDrawerWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return 280
  }
  return Math.max(200, Math.min(304, Math.round(viewportWidth - 48)))
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * Converts a horizontal finger delta (clientX - startX) into drawer openness [0, 1].
 * LTR: dragging right (+dx) opens; dragging left (-dx) closes.
 * RTL: dragging left (-dx) opens; dragging right (+dx) closes.
 */
export function progressFromDrag({
  startProgress,
  dx,
  width,
  isRtl,
}: {
  startProgress: number
  dx: number
  width: number
  isRtl: boolean
}): number {
  const safeWidth = Math.max(1, width)
  const openDelta = isRtl ? -dx : dx
  return clampProgress(startProgress + openDelta / safeWidth)
}

/** Exact GPU translate3d X pixel offset for a given openness progress [0, 1]. */
export function translatePxFromProgress(progress: number, width: number, isRtl: boolean): number {
  const clamped = clampProgress(progress)
  const remaining = (1 - clamped) * Math.max(0, width)
  if (remaining === 0) return 0
  return isRtl ? remaining : -remaining
}

/**
 * Decides whether the current pointer movement should lock into a drawer drag,
 * yield to vertical/native scrolling, or keep waiting inside the slop deadzone.
 */
export function shouldClaimGestureDirection({
  dx,
  dy,
  mode,
  isRtl,
}: {
  dx: number
  dy: number
  mode: DrawerGestureMode
  isRtl: boolean
}): DrawerGestureDecision {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absY >= DRAWER_VERTICAL_LOCK_PX && absY > absX * 1.1) {
    return 'scroll'
  }
  if (absX < DRAWER_SLOP_PX) {
    return 'pending'
  }
  if (absX < absY * 1.08) {
    return 'scroll'
  }
  const openDelta = isRtl ? -dx : dx
  if (mode === 'open' && openDelta <= 0) {
    return 'scroll'
  }
  if (mode === 'close' && openDelta >= 0) {
    return 'scroll'
  }
  return 'drag'
}

/**
 * Computes signed instantaneous velocity (px/ms, positive = opening, negative = closing)
 * using samples within the trailing window so pausing before a flick still works cleanly.
 */
export function computeRecentVelocity(
  samples: DrawerVelocitySample[],
  now: number,
  windowMs = DRAWER_VELOCITY_WINDOW_MS
): number {
  if (samples.length < 2) return 0
  const cutoff = now - windowMs
  let first = samples[0]
  for (let i = 0; i < samples.length; i += 1) {
    if (samples[i].t >= cutoff) {
      first = samples[i]
      break
    }
  }
  const last = samples[samples.length - 1]
  const dt = last.t - first.t
  if (dt <= 0) return 0
  return (last.x - first.x) / dt
}

/**
 * Resolves whether the drawer should snap open (true) or closed (false) on release.
 */
export function resolveDrawerEndState({
  mode,
  progress,
  velocityPxPerMs,
  openRatio = DRAWER_OPEN_RATIO,
  closeRatio = DRAWER_CLOSE_RATIO,
  velocityThreshold = DRAWER_VELOCITY_THRESHOLD,
}: {
  mode: DrawerGestureMode
  progress: number
  velocityPxPerMs: number
  openRatio?: number
  closeRatio?: number
  velocityThreshold?: number
}): boolean {
  const clamped = clampProgress(progress)
  if (velocityPxPerMs >= velocityThreshold) {
    return true
  }
  if (velocityPxPerMs <= -velocityThreshold) {
    return false
  }
  if (mode === 'open') {
    return clamped >= openRatio
  }
  return clamped > 1 - closeRatio
}

/** Scales settle animation duration cleanly based on remaining distance. */
export function computeSettleDurationMs(progress: number, targetOpen: boolean): number {
  const clamped = clampProgress(progress)
  const remaining = targetOpen ? 1 - clamped : clamped
  return Math.round(Math.max(140, Math.min(280, 140 + remaining * 140)))
}

/** Returns true if start coordinate is inside the start-edge grab zone. */
export function isInDrawerEdgeZone(
  clientX: number,
  viewportWidth: number,
  isRtl: boolean,
  edgeZonePx = DRAWER_EDGE_ZONE_PX
): boolean {
  return isRtl ? viewportWidth - clientX <= edgeZonePx : clientX <= edgeZonePx
}
