import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  clampProgress,
  computeDrawerWidth,
  computeRecentVelocity,
  computeSettleDurationMs,
  isInDrawerEdgeZone,
  progressFromDrag,
  resolveDrawerEndState,
  shouldClaimGestureDirection,
  translatePxFromProgress,
} from '../src/components/sider/drawerGesture.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('drawerGesture: computes exact responsive drawer width matching CSS min(304px, 100% - 48px)', () => {
  assert.equal(computeDrawerWidth(390), 304)
  assert.equal(computeDrawerWidth(340), 292)
  assert.equal(computeDrawerWidth(280), 232)
  assert.equal(computeDrawerWidth(200), 200)
})

test('drawerGesture: LTR and RTL progress and pixel translate math', () => {
  // LTR open from 0 dragging right +150px on 300px drawer -> 0.5
  assert.equal(progressFromDrag({ startProgress: 0, dx: 150, width: 300, isRtl: false }), 0.5)
  assert.equal(translatePxFromProgress(0, 300, false), -300)
  assert.equal(translatePxFromProgress(0.5, 300, false), -150)
  assert.equal(translatePxFromProgress(1, 300, false), 0)

  // LTR close from 1 dragging left -90px on 300px drawer -> 0.7
  assert.equal(progressFromDrag({ startProgress: 1, dx: -90, width: 300, isRtl: false }), 0.7)

  // RTL open from 0 dragging left -150px on 300px drawer -> 0.5
  assert.equal(progressFromDrag({ startProgress: 0, dx: -150, width: 300, isRtl: true }), 0.5)
  assert.equal(translatePxFromProgress(0, 300, true), 300)
  assert.equal(translatePxFromProgress(0.5, 300, true), 150)
  assert.equal(translatePxFromProgress(1, 300, true), 0)

  // Clamping prevents overshooting past bounds
  assert.equal(clampProgress(-0.4), 0)
  assert.equal(clampProgress(1.8), 1)
  assert.equal(progressFromDrag({ startProgress: 0, dx: 900, width: 300, isRtl: false }), 1)
  assert.equal(progressFromDrag({ startProgress: 1, dx: -900, width: 300, isRtl: false }), 0)
})

test('drawerGesture: direction claim distinguishes drag, vertical scroll, and wrong-way swipe', () => {
  // Small movement stays pending
  assert.equal(shouldClaimGestureDirection({ dx: 4, dy: 3, mode: 'open', isRtl: false }), 'pending')
  // Vertical scrolling wins immediately
  assert.equal(shouldClaimGestureDirection({ dx: 6, dy: 16, mode: 'open', isRtl: false }), 'scroll')
  // LTR open accepts right swipe, ignores left swipe
  assert.equal(shouldClaimGestureDirection({ dx: 18, dy: 2, mode: 'open', isRtl: false }), 'drag')
  assert.equal(shouldClaimGestureDirection({ dx: -18, dy: 2, mode: 'open', isRtl: false }), 'scroll')
  // LTR close accepts left swipe, ignores right swipe
  assert.equal(shouldClaimGestureDirection({ dx: -18, dy: 2, mode: 'close', isRtl: false }), 'drag')
  assert.equal(shouldClaimGestureDirection({ dx: 18, dy: 2, mode: 'close', isRtl: false }), 'scroll')
  // RTL flips open/close direction cleanly
  assert.equal(shouldClaimGestureDirection({ dx: -18, dy: 2, mode: 'open', isRtl: true }), 'drag')
  assert.equal(shouldClaimGestureDirection({ dx: 18, dy: 2, mode: 'close', isRtl: true }), 'drag')
})

test('drawerGesture: recent instantaneous velocity handles pause-then-flick and reversals', () => {
  // User held open for 500ms, then flicked closed fast over 80ms
  const flickClose = computeRecentVelocity(
    [
      { x: 0, t: 0 },
      { x: -10, t: 500 },
      { x: -80, t: 580 },
    ],
    590
  )
  assert.ok(flickClose < -0.8, `expected fast closing velocity, got ${flickClose}`)

  // Opening flick snaps open even before passing 32% ratio
  assert.equal(resolveDrawerEndState({ mode: 'open', progress: 0.14, velocityPxPerMs: 0.6 }), true)
  // Closing flick snaps closed even before passing 25% ratio
  assert.equal(resolveDrawerEndState({ mode: 'close', progress: 0.88, velocityPxPerMs: -0.6 }), false)
  // Reversing back open while closing keeps drawer open
  assert.equal(resolveDrawerEndState({ mode: 'close', progress: 0.6, velocityPxPerMs: 0.55 }), true)
  // Slow release uses ratio thresholds
  assert.equal(resolveDrawerEndState({ mode: 'open', progress: 0.25, velocityPxPerMs: 0.05 }), false)
  assert.equal(resolveDrawerEndState({ mode: 'open', progress: 0.4, velocityPxPerMs: 0.05 }), true)
  assert.equal(resolveDrawerEndState({ mode: 'close', progress: 0.8, velocityPxPerMs: -0.05 }), true)
  assert.equal(resolveDrawerEndState({ mode: 'close', progress: 0.7, velocityPxPerMs: -0.05 }), false)
})

test('drawerGesture: edge zone and settle duration behave cleanly', () => {
  assert.equal(isInDrawerEdgeZone(24, 390, false), true)
  assert.equal(isInDrawerEdgeZone(120, 390, false), false)
  assert.equal(isInDrawerEdgeZone(370, 390, true), true)
  assert.equal(isInDrawerEdgeZone(200, 390, true), false)
  assert.ok(computeSettleDurationMs(0.9, true) < computeSettleDurationMs(0.1, true))
})

test('MobileSider: uses non-keyframe GPU transform engine with open+close gestures and clean mobile CSS', () => {
  const tsx = read('src/components/sider/Sider.tsx')
  assert.ok(tsx.includes('touchstart') && tsx.includes('touchmove') && tsx.includes('passive: false'), 'non-passive touchmove registered')
  assert.ok(tsx.includes('pointerdown') && tsx.includes('pointermove'), 'mouse/pen pointer drag supported')
  assert.ok(tsx.includes('suppressClickUntilRef'), 'stray click suppressed after swipe')
  assert.ok(tsx.includes("open ? 'dialog' : undefined"), 'closed drawer does not masquerade as an open modal')

  const css = read('src/components/sider/Sider.module.css')
  assert.ok(!css.includes('mobile-sider-in') && !css.includes('mobile-sider-out'), 'conflicting CSS keyframe snap animations removed')
  assert.ok(css.includes('touch-action: pan-y'), 'vertical scroll inside drawer preserved cleanly')
  assert.ok(!css.includes('.topActions'), 'dead .topActions CSS removed')
  assert.ok(!css.includes('margin-left: 10px'), 'double mobile bottom icon/label margin removed')
})
