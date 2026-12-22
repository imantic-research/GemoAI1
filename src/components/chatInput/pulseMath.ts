/**
 * Pure deterministic math for the Google Gemini-inspired composer ambient
 * light pulse (Open UI shots/1973 + snippets/095).
 *
 * Every 3.5s cycle: a warm coral-red wave rises over the input bar in the
 * first ~0.38s, sweeps through magenta and violet around 0.8s, and relaxes
 * gracefully back to a calm glowing indigo-blue star field (never going dead
 * black while focused). Tiny four-point star lights sit on an alternating
 * staggered grid shaped by a two-lobe ridge wave.
 */

export const PULSE_PERIOD_SEC = 3.5
export const STILL_PHASE_SEC = 0.85

export type PulseEnvelope = {
  phase: number
  attack: number
  decay: number
  /** 0..1 overall pulse brightness */
  strength: number
  /** 0..1 normalized hue (0=red, ~0.83=magenta, ~0.72=violet, ~0.64=blue) */
  hueNorm: number
  /** 0..360 CSS hue degrees */
  hueDeg: number
}

export function normalizeUnitHue(value: number): number {
  const mod = value % 1
  return mod < 0 ? mod + 1 : mod
}

export function wrapPhaseSec(elapsedSec: number, periodSec: number = PULSE_PERIOD_SEC): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0 || periodSec <= 0) return 0
  return elapsedSec % periodSec
}

export function computePulseEnvelope(phaseSec: number, still: boolean): PulseEnvelope {
  const phase = still ? STILL_PHASE_SEC : wrapPhaseSec(phaseSec)
  const attack = Math.min(1, phase / 0.34)
  const rawDecay = Math.max(0, 1 - Math.max(0, phase - 0.6) / 1.45)
  // Keep a serene glowing indigo star field between crests (never turns completely dead while active)
  const floor = 0.36
  const wave = attack * (floor + (1 - floor) * rawDecay)
  const strength = still ? 0.44 : Math.max(phase < 0.08 ? attack * 0.4 : floor * 0.85, wave)
  const rawHue = 1.08 - Math.min(1, phase / 1.45) * 0.42
  const hueNorm = normalizeUnitHue(rawHue)
  return {
    phase,
    attack,
    decay: rawDecay,
    strength,
    hueNorm,
    hueDeg: hueNorm * 360,
  }
}

export type StarCell = {
  opacity: number
  radius: number
  hueDeg: number
}

export function computeStarPitch(width: number): number {
  const clamped = Math.max(240, width)
  if (clamped < 480) return 8.2
  if (clamped < 960) return 10.4
  if (clamped < 1320) return 12.2
  return 13.8
}

export function sampleStarCell(
  x: number,
  y: number,
  width: number,
  height: number,
  envelope: PulseEnvelope,
  scale: number,
  isLightTheme: boolean
): StarCell | null {
  if (width <= 0 || height <= 0 || envelope.strength <= 0.005) {
    return null
  }
  const unitX = x / width
  const unitY = y / height
  // Smooth organic multi-harmonic wave spanning wide above and around the composer
  const ridge = (0.72 - 0.08 * Math.cos(unitX * Math.PI * 4) - 0.04 * Math.cos(unitX * Math.PI * 2)) * height
  const sigma = Math.max(76 * scale, 48)
  const distance = (y - ridge) / sigma
  const verticalEnv = Math.exp(-distance * distance * 0.72)
  const lobe = 0.56 + 0.44 * Math.pow(Math.sin(unitX * Math.PI * 2), 2)
  // Deep smooth feather on left, right, top, and bottom edges (zero visible seam on any device)
  const edgeX = Math.sin(Math.max(0, Math.min(1, unitX)) * Math.PI)
  const horizontalFeather = Math.pow(edgeX, 1.35)
  const topNorm = Math.min(1, Math.max(0, (unitY - 0.14) / 0.36))
  const topFeather = topNorm * topNorm * (3 - 2 * topNorm)
  const bottomFeather = unitY > 0.82 ? Math.max(0, (0.98 - unitY) / 0.16) : 1

  const baseAlpha = isLightTheme ? 0.48 : 0.94
  const opacity =
    envelope.strength *
    verticalEnv *
    lobe *
    horizontalFeather *
    topFeather *
    bottomFeather *
    baseAlpha
  if (opacity <= 0.008) {
    return null
  }

  const radius = (0.78 + verticalEnv * lobe * 1.72) * Math.max(0.88, Math.min(1.24, scale))
  const hueNorm = normalizeUnitHue(envelope.hueNorm - (1 - unitY) * 0.14)
  return {
    opacity,
    radius,
    hueDeg: hueNorm * 360,
  }
}

export function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
): void {
  const c = radius * 0.24
  ctx.beginPath()
  ctx.moveTo(x, y - radius)
  ctx.quadraticCurveTo(x + c, y - c, x + radius, y)
  ctx.quadraticCurveTo(x + c, y + c, x, y + radius)
  ctx.quadraticCurveTo(x - c, y + c, x - radius, y)
  ctx.quadraticCurveTo(x - c, y - c, x, y - radius)
  ctx.closePath()
  ctx.fill()
}

/**
 * Smoothly feathers stars near the visible edges of the active pane (e.g. next
 * to an open sidebar) so the wide seamless pulse never clips sharply.
 */
export function computeVisibleEdgeFeather(
  canvasX: number,
  visibleLeft: number,
  visibleRight: number,
  featherPx: number = 96
): number {
  const span = Math.max(1, visibleRight - visibleLeft)
  const f = Math.max(12, Math.min(featherPx, span * 0.24))
  const leftT = Math.max(0, Math.min(1, (canvasX - visibleLeft) / f))
  const rightT = Math.max(0, Math.min(1, (visibleRight - canvasX) / f))
  const smooth = (t: number) => t * t * (3 - 2 * t)
  return smooth(leftT) * smooth(rightT)
}

/**
 * Gentle per-star twinkle multiplier (~0.80..1.16) so the Gemini star field
 * shimmers organically instead of breathing as one flat mask.
 */
export function computeStarShimmer(
  row: number,
  col: number,
  elapsedSec: number
): number {
  const phase = row * 1.73 + col * 2.39
  return 0.96 + 0.16 * Math.sin(elapsedSec * 2.1 + phase)
}

