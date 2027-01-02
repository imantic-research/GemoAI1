import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RAIL_COLLAPSED_W,
  RAIL_EXPANDED_W,
  RAIL_TABLET_EXPANDED_W,
  applyRailRubberBand,
  computeDraggedRailWidth,
  computeExpandedRailWidth,
  computeRailLayerMix,
  computeRailProgress,
  computeRailSettleMs,
  computeRailVelocity,
  resolveRailRelease,
} from '../src/components/sider/railGesture.ts'

test('computeExpandedRailWidth scales smoothly for narrow tablets vs desktop', () => {
  assert.equal(computeExpandedRailWidth(768), RAIL_TABLET_EXPANDED_W)
  assert.equal(computeExpandedRailWidth(899), RAIL_TABLET_EXPANDED_W)
  assert.equal(computeExpandedRailWidth(900), RAIL_EXPANDED_W)
  assert.equal(computeExpandedRailWidth(1440), RAIL_EXPANDED_W)
  assert.equal(computeExpandedRailWidth(Number.NaN), RAIL_EXPANDED_W)
})

test('computeDraggedRailWidth tracks 1:1 inside bounds and mirrors in RTL', () => {
  // LTR collapse
  assert.equal(
    computeDraggedRailWidth({
      clientX: 172,
      startX: 272,
      startWidth: RAIL_EXPANDED_W,
      isRtl: false,
    }),
    172
  )
  // LTR expand
  assert.equal(
    computeDraggedRailWidth({
      clientX: 156,
      startX: 56,
      startWidth: RAIL_COLLAPSED_W,
      isRtl: false,
    }),
    156
  )
  // RTL collapse (dragging right shrinks sidebar on right side)
  assert.equal(
    computeDraggedRailWidth({
      clientX: 900,
      startX: 800,
      startWidth: RAIL_EXPANDED_W,
      isRtl: true,
    }),
    172
  )
  // RTL expand (dragging left expands sidebar on right side)
  assert.equal(
    computeDraggedRailWidth({
      clientX: 700,
      startX: 800,
      startWidth: RAIL_COLLAPSED_W,
      isRtl: true,
    }),
    156
  )
})

test('applyRailRubberBand damps overscroll smoothly past both limits', () => {
  assert.equal(applyRailRubberBand(160), 160)
  const overRight = applyRailRubberBand(RAIL_EXPANDED_W + 120)
  assert.ok(overRight > RAIL_EXPANDED_W && overRight < RAIL_EXPANDED_W + 18)
  const overLeft = applyRailRubberBand(RAIL_COLLAPSED_W - 120)
  assert.ok(overLeft < RAIL_COLLAPSED_W && overLeft > RAIL_COLLAPSED_W - 18)
})

test('computeRailLayerMix prevents double-ghosting in the transition dead-zone', () => {
  const closed = computeRailLayerMix(0, false)
  assert.equal(closed.innerOpacity, 0)
  assert.equal(closed.collapsedOpacity, 1)
  assert.equal(closed.cardFactor, 1)
  assert.equal(closed.innerShiftPx, -12)

  const mid = computeRailLayerMix(0.35, false)
  assert.equal(mid.innerOpacity, 0)
  assert.equal(mid.collapsedOpacity, 0)

  const open = computeRailLayerMix(1, false)
  assert.equal(open.innerOpacity, 1)
  assert.equal(open.collapsedOpacity, 0)
  assert.equal(open.cardFactor, 0)
  assert.equal(open.innerShiftPx, 0)

  const openRtl = computeRailLayerMix(0, true)
  assert.equal(openRtl.innerShiftPx, 12)
})

test('computeRailProgress normalizes and clamps cleanly', () => {
  assert.equal(computeRailProgress(RAIL_COLLAPSED_W), 0)
  assert.equal(computeRailProgress(RAIL_EXPANDED_W), 1)
  assert.equal(computeRailProgress(0), 0)
  assert.equal(computeRailProgress(999), 1)
  assert.equal(computeRailProgress((RAIL_COLLAPSED_W + RAIL_EXPANDED_W) / 2), 0.5)
})

test('computeRailVelocity and resolveRailRelease handle flicks and hysteresis', () => {
  const fastCollapseV = computeRailVelocity(
    [
      { x: 0, t: 0 },
      { x: -30, t: 50 },
      { x: -65, t: 90 },
    ],
    95
  )
  assert.ok(fastCollapseV < -0.6)
  // Fast inward flick collapses even from high progress.
  assert.equal(
    resolveRailRelease({ progress: 0.85, velocityPxPerMs: fastCollapseV, startCollapsed: false }),
    true
  )
  // Fast outward flick expands even from low progress.
  assert.equal(
    resolveRailRelease({ progress: 0.15, velocityPxPerMs: 0.7, startCollapsed: true }),
    false
  )
  // Slow drag from expanded past halfway collapses.
  assert.equal(
    resolveRailRelease({ progress: 0.45, velocityPxPerMs: 0, startCollapsed: false }),
    true
  )
  // Slow drag from expanded staying > 0.52 keeps open.
  assert.equal(
    resolveRailRelease({ progress: 0.65, velocityPxPerMs: 0, startCollapsed: false }),
    false
  )
  // Slow drag from collapsed returning below 0.48 stays collapsed.
  assert.equal(
    resolveRailRelease({ progress: 0.3, velocityPxPerMs: 0, startCollapsed: true }),
    true
  )
  // Slow drag from collapsed pulling past 0.48 expands.
  assert.equal(
    resolveRailRelease({ progress: 0.52, velocityPxPerMs: 0, startCollapsed: true }),
    false
  )
})

test('computeRailSettleMs scales within [150, 290] ms', () => {
  assert.equal(computeRailSettleMs(1, false), 150)
  assert.equal(computeRailSettleMs(0, true), 150)
  assert.equal(computeRailSettleMs(1, true), 290)
  assert.equal(computeRailSettleMs(0, false), 290)
})
