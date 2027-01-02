export const RAIL_COLLAPSED_W = 56
export const RAIL_EXPANDED_W = 272
export const RAIL_TABLET_EXPANDED_W = 256
export const RAIL_NARROW_TABLET_BREAKPOINT = 900
export const RAIL_SNAP_RATIO = 0.52
export const RAIL_DRAG_SLOP_PX = 5
export const RAIL_FLICK_VELOCITY = 0.35
export const RAIL_VELOCITY_WINDOW_MS = 110
export const RAIL_RUBBER_MAX_PX = 18

export interface RailVelocitySample {
  /** Signed width delta in px (positive = expanding, negative = collapsing). */
  x: number
  /** High-resolution timestamp in ms (e.g. performance.now()). */
  t: number
}

export interface RailLayerMix {
  innerOpacity: number
  innerShiftPx: number
  collapsedOpacity: number
  collapsedShiftPx: number
  /** 0 = flush full-bleed main panel, 1 = inset rounded floating card. */
  cardFactor: number
}

export function clampRailProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

/**
 * Returns the ideal expanded desktop/tablet rail width for the current viewport.
 * Keeps the chat canvas roomy on narrow tablets (768–899px) without shrinking
 * the desktop experience (>= 900px).
 */
export function computeExpandedRailWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return RAIL_EXPANDED_W
  }
  if (viewportWidth < RAIL_NARROW_TABLET_BREAKPOINT) {
    return RAIL_TABLET_EXPANDED_W
  }
  return RAIL_EXPANDED_W
}

/**
 * Applies smooth asymptotic rubber-band resistance beyond [collapsedW, expandedW]
 * so over-dragging feels tactile and springs back cleanly on release.
 */
export function applyRailRubberBand(
  rawWidth: number,
  collapsedW = RAIL_COLLAPSED_W,
  expandedW = RAIL_EXPANDED_W,
  maxOvershoot = RAIL_RUBBER_MAX_PX
): number {
  if (!Number.isFinite(rawWidth)) return expandedW
  const damp = (excess: number) => maxOvershoot * (1 - Math.exp(-Math.max(0, excess) / (maxOvershoot * 2.4)))
  if (rawWidth < collapsedW) {
    return collapsedW - damp(collapsedW - rawWidth)
  }
  if (rawWidth > expandedW) {
    return expandedW + damp(rawWidth - expandedW)
  }
  return rawWidth
}

/**
 * Computes live dragged rail width in px, respecting LTR/RTL direction.
 * LTR: dragging right (+dx) expands; dragging left (-dx) collapses.
 * RTL: dragging left (-dx) expands; dragging right (+dx) collapses.
 */
export function computeDraggedRailWidth({
  clientX,
  startX,
  startWidth,
  isRtl,
  collapsedW = RAIL_COLLAPSED_W,
  expandedW = RAIL_EXPANDED_W,
}: {
  clientX: number
  startX: number
  startWidth: number
  isRtl: boolean
  collapsedW?: number
  expandedW?: number
}): number {
  const dx = clientX - startX
  const expandDelta = isRtl ? -dx : dx
  return applyRailRubberBand(startWidth + expandDelta, collapsedW, expandedW)
}

/** Normalizes a rail pixel width to [0, 1] openness progress. */
export function computeRailProgress(
  width: number,
  collapsedW = RAIL_COLLAPSED_W,
  expandedW = RAIL_EXPANDED_W
): number {
  const span = Math.max(1, expandedW - collapsedW)
  return clampRailProgress((width - collapsedW) / span)
}

/**
 * Computes non-overlapping cross-fade opacities and GPU X shifts for the full
 * sidebar and collapsed icon rail, plus the floating card factor for <main>.
 * The dead-zone between 0.32 and 0.38 prevents double-icon ghosting mid-drag.
 */
export function computeRailLayerMix(progress: number, isRtl = false): RailLayerMix {
  const p = clampRailProgress(progress)
  const dir = isRtl ? 1 : -1

  const innerOpacity = clampRailProgress((p - 0.38) / 0.56)
  const innerShiftPx = (1 - p) * 12 * dir

  const collapsedOpacity = clampRailProgress((0.32 - p) / 0.32)
  const collapsedShiftPx = p * 6 * dir

  const cardFactor = 1 - p
  return {
    innerOpacity: innerOpacity === 0 ? 0 : innerOpacity,
    innerShiftPx: innerShiftPx === 0 ? 0 : innerShiftPx,
    collapsedOpacity: collapsedOpacity === 0 ? 0 : collapsedOpacity,
    collapsedShiftPx: collapsedShiftPx === 0 ? 0 : collapsedShiftPx,
    cardFactor: cardFactor === 0 ? 0 : cardFactor,
  }
}

/**
 * Computes signed instantaneous horizontal velocity (px/ms).
 * Positive = expanding, negative = collapsing.
 */
export function computeRailVelocity(
  samples: RailVelocitySample[],
  now: number,
  windowMs = RAIL_VELOCITY_WINDOW_MS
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
 * Resolves the target collapsed state on release.
 * Returns true if the rail should collapse to the icon strip, false if it should expand.
 */
export function resolveRailRelease({
  progress,
  velocityPxPerMs,
  startCollapsed,
  snapRatio = RAIL_SNAP_RATIO,
  flickVelocity = RAIL_FLICK_VELOCITY,
}: {
  progress: number
  velocityPxPerMs: number
  startCollapsed: boolean
  snapRatio?: number
  flickVelocity?: number
}): boolean {
  const p = clampRailProgress(progress)
  if (velocityPxPerMs <= -flickVelocity) {
    return true
  }
  if (velocityPxPerMs >= flickVelocity) {
    return false
  }
  // Gentle hysteresis: starting from expanded requires crossing slightly past
  // halfway toward collapsed, and starting from collapsed expands past ~36%.
  const threshold = startCollapsed ? 1 - snapRatio : snapRatio
  return p < threshold
}

/** Distance-proportional elastic settle animation duration in ms (~0.32s–0.5s). */
export function computeRailSettleMs(progress: number, targetCollapsed: boolean): number {
  const p = clampRailProgress(progress)
  const remaining = targetCollapsed ? p : 1 - p
  return Math.round(Math.max(300, Math.min(500, 300 + remaining * 200)))
}
