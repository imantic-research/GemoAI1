/**
 * Pure deterministic math for the Google Gemini-inspired composer ambient
 * light pulse (Open UI shots/1973 + snippets/095).
 *
 * v3.4.0 — «نبضه تحت الـcomposer»: the light is anchored to the composer
 * capsule itself instead of floating above it. Every layer is positioned
 * relative to the capsule's bottom edge (`geometry.capsuleBottom`), so the
 * glow sits *under* the box and stays there when the inline panel expands.
 *
 * Every 3.5s cycle a warm coral wave lifts the under-glow in the first
 * ~0.38s, sweeps through magenta and violet around 0.8s, and relaxes back
 * to a calm indigo star halo that hugs the capsule. Tiny four-point star
 * lights sit on an alternating staggered grid in two bands: a halo band
 * just above the capsule and a sparser under-band beneath it.
 */

export const PULSE_PERIOD_SEC = 3.5
export const STILL_PHASE_SEC = 0.85

export type PulseTheme = 'light' | 'dark' | 'soft'

export type PulseEnvelope = {
  phase: number
  attack: number
  decay: number
  /** 0..1 overall pulse brightness */
  strength: number
  /** 0..1 normalized hue before theme mapping (0=red, ~0.83=magenta, ~0.72=violet, ~0.64=blue) */
  hueNorm: number
  /** 0..360 CSS hue degrees after theme mapping */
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

/** Hue path of one cycle before theme mapping: 1.08 (coral) → 0.66 (indigo). */
const HUE_CREST = 1.08
const HUE_REST = 0.66

/**
 * Maps the shared hue path onto a theme. Light and dark keep the Gemini
 * sweep (coral → magenta → violet → indigo). The warm Soft theme walks the
 * other way around the wheel (amber-coral → rose) so the light never reads
 * as a cold blue smear on the warm surface.
 */
export function mapHueForTheme(rawHueNorm: number, theme: PulseTheme): number {
  if (theme !== 'soft') return normalizeUnitHue(rawHueNorm)
  const progress = Math.max(0, Math.min(1, (HUE_CREST - rawHueNorm) / (HUE_CREST - HUE_REST)))
  return normalizeUnitHue(0.07 - progress * 0.14)
}

export function computePulseEnvelope(phaseSec: number, still: boolean, theme: PulseTheme = 'dark'): PulseEnvelope {
  const phase = still ? STILL_PHASE_SEC : wrapPhaseSec(phaseSec)
  const attack = Math.min(1, phase / 0.34)
  const rawDecay = Math.max(0, 1 - Math.max(0, phase - 0.6) / 1.45)
  // Keep a serene glowing indigo star field between crests (never turns completely dead while active)
  const floor = 0.36
  const wave = attack * (floor + (1 - floor) * rawDecay)
  const strength = still ? 0.44 : Math.max(phase < 0.08 ? attack * 0.4 : floor * 0.85, wave)
  const hueNorm = mapHueForTheme(HUE_CREST - Math.min(1, phase / 1.45) * 0.42, theme)
  return {
    phase,
    attack,
    decay: rawDecay,
    strength,
    hueNorm,
    hueDeg: hueNorm * 360,
  }
}

/**
 * Per-theme light recipe. `glowAlpha` is the peak opacity of the under-glow,
 * `wingOffset` are the hue degrees added to the main hue for the two side
 * glows, and `star` is the HSL tone of the star lights.
 */
export type PulseTone = {
  glowAlpha: number
  glowSat: number
  glowLight: number
  wingOffset: [number, number]
  wingScale: [number, number]
  starSat: number
  starLight: number
  starAlpha: number
  underStarAlpha: number
}

export const PULSE_TONE: Record<PulseTheme, PulseTone> = {
  light: {
    glowAlpha: 0.16,
    glowSat: 68,
    glowLight: 60,
    wingOffset: [210, 38],
    wingScale: [0.68, 0.62],
    starSat: 56,
    starLight: 50,
    starAlpha: 0.4,
    underStarAlpha: 0.5,
  },
  dark: {
    glowAlpha: 0.27,
    glowSat: 76,
    glowLight: 64,
    wingOffset: [210, 38],
    wingScale: [0.68, 0.62],
    starSat: 76,
    starLight: 68,
    starAlpha: 0.92,
    underStarAlpha: 1,
  },
  soft: {
    glowAlpha: 0.24,
    glowSat: 56,
    glowLight: 66,
    wingOffset: [-22, 26],
    wingScale: [0.6, 0.58],
    starSat: 58,
    starLight: 72,
    starAlpha: 0.8,
    underStarAlpha: 0.9,
  },
}

export function resolvePulseTheme(body: { hasAttribute: (name: string) => boolean }): PulseTheme {
  if (body.hasAttribute('data-ds-soft-theme')) return 'soft'
  return body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
}

/**
 * Canvas geometry in CSS pixels. `capsuleTop` / `capsuleBottom` are the
 * composer capsule's edges measured from the canvas top; everything the
 * pulse draws is anchored to them.
 */
export type PulseGeometry = {
  width: number
  height: number
  capsuleTop: number
  capsuleBottom: number
  clipLeft: number
  clipRight: number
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

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value))
const smoothstep = (t: number): number => t * t * (3 - 2 * t)

/** Vertical extent (px) of the star halo above the capsule and the under-band below it. */
export const HALO_HEIGHT = 150
export const UNDER_HEIGHT = 52

/**
 * Stars for one grid cell. The halo band sits just above the capsule top
 * (ridge ~38px up, gaussian falloff) and the under-band sits beneath the
 * capsule bottom edge; both feather to nothing at their outer edge and at
 * the canvas borders, so no hard cut is ever visible.
 */
export function sampleStarCell(
  x: number,
  y: number,
  geometry: PulseGeometry,
  envelope: PulseEnvelope,
  scale: number,
  tone: PulseTone
): StarCell | null {
  const { width, height, capsuleTop, capsuleBottom } = geometry
  if (width <= 0 || height <= 0 || envelope.strength <= 0.005) {
    return null
  }
  if (y > capsuleTop && y < capsuleBottom) {
    return null
  }
  const unitX = x / width
  // Smooth organic multi-harmonic ridge so the halo breathes instead of forming a straight line
  const ridgeOffset = (0.1 * Math.cos(unitX * Math.PI * 4) + 0.06 * Math.cos(unitX * Math.PI * 2)) * 34
  let bandEnv: number
  let bandAlpha: number
  if (y <= capsuleTop) {
    const distance = (capsuleTop - 38 + ridgeOffset - y) / Math.max(78 * scale, 54)
    bandEnv = Math.exp(-distance * distance * 0.6)
    const outer = clamp01((capsuleTop - y) / HALO_HEIGHT)
    bandEnv *= 1 - smoothstep(outer)
    bandAlpha = tone.starAlpha
  } else {
    const distance = (y - capsuleBottom - 16) / Math.max(26 * scale, 20)
    bandEnv = Math.exp(-distance * distance * 0.7)
    const outer = clamp01((y - capsuleBottom) / UNDER_HEIGHT)
    bandEnv *= 1 - smoothstep(outer)
    bandAlpha = tone.underStarAlpha
  }
  if (bandEnv <= 0.004) {
    return null
  }
  const lobe = 0.68 + 0.32 * Math.pow(Math.sin(clamp01(unitX) * Math.PI), 2)
  const edgeX = Math.sin(clamp01(unitX) * Math.PI)
  const horizontalFeather = Math.pow(edgeX, 0.9)
  // Feather at the canvas top/bottom borders so the field never shows a cut edge
  const borderFeather =
    smoothstep(clamp01(y / 28)) * smoothstep(clamp01((height - y) / 28))

  const opacity = envelope.strength * bandEnv * lobe * horizontalFeather * borderFeather * bandAlpha
  if (opacity <= 0.008) {
    return null
  }

  const radius = (0.7 + bandEnv * lobe * 1.45) * Math.max(0.9, Math.min(1.26, scale))
  const vertical = clamp01(1 - Math.abs(y - capsuleBottom) / HALO_HEIGHT)
  const hueNorm = normalizeUnitHue(envelope.hueNorm - vertical * 0.12)
  return {
    opacity: Math.min(1, opacity),
    radius,
    hueDeg: hueNorm * 360,
  }
}

export type GlowPool = { cx: number; cy: number; rx: number; ry: number; hueDeg: number; alpha: number }

/**
 * The three light pools of the pulse, all anchored to the capsule:
 *  - `under`: the hero pool — a wide flat ellipse centred a few pixels below
 *    the capsule's bottom edge so the box reads as sitting on a light source.
 *  - `wingLeft` / `wingRight`: softer side glows flanking the capsule's lower
 *    half, tinted by the theme wing offsets.
 */
export function computeGlowPools(
  geometry: PulseGeometry,
  envelope: PulseEnvelope,
  tone: PulseTone
): { under: GlowPool; wingLeft: GlowPool; wingRight: GlowPool } {
  const visibleW = Math.max(1, geometry.clipRight - geometry.clipLeft)
  const centerX = geometry.clipLeft + visibleW / 2
  const scale = Math.max(0.75, Math.min(1.35, visibleW / 560))
  const underRx = Math.min(visibleW * 0.46, 640)
  const underRy = Math.max(48, 62 * scale)
  const under: GlowPool = {
    cx: centerX,
    cy: geometry.capsuleBottom + 8,
    rx: underRx,
    ry: underRy,
    hueDeg: envelope.hueDeg,
    alpha: tone.glowAlpha * (0.55 + envelope.strength * 0.45),
  }
  const wingOffset = Math.min(visibleW * 0.3, 320)
  const wing: GlowPool = {
    cx: centerX - wingOffset,
    cy: geometry.capsuleBottom - 6,
    rx: Math.max(90, Math.min(visibleW * 0.2, wingOffset * 0.8)),
    ry: Math.max(44, 56 * scale),
    hueDeg: (envelope.hueDeg + tone.wingOffset[0]) % 360,
    alpha: under.alpha * tone.wingScale[0],
  }
  return {
    under,
    wingLeft: wing,
    wingRight: { ...wing, cx: centerX + wingOffset, hueDeg: (envelope.hueDeg + tone.wingOffset[1]) % 360, alpha: under.alpha * tone.wingScale[1] },
  }
}

/** Append one four-point star outline to the current path (no fill). */
export function addFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
): void {
  const c = radius * 0.24
  ctx.moveTo(x, y - radius)
  ctx.quadraticCurveTo(x + c, y - c, x + radius, y)
  ctx.quadraticCurveTo(x + c, y + c, x, y + radius)
  ctx.quadraticCurveTo(x - c, y + c, x - radius, y)
  ctx.quadraticCurveTo(x - c, y - c, x, y - radius)
  ctx.closePath()
}

export function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
): void {
  ctx.beginPath()
  addFourPointStar(ctx, x, y, radius)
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
  return smoothstep(leftT) * smoothstep(rightT)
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

/**
 * Compact signature of everything the pulse render depends on from `<body>`.
 * The pulse only re-measures and redraws when this signature changes, so
 * unrelated body class toggles (modals, palettes, density…) no longer force
 * a synchronous layout on every mutation.
 */
export function computeBodySignature(body: {
  hasAttribute: (name: string) => boolean
  classList: { contains: (name: string) => boolean }
}, reduceMotion: boolean): string {
  const theme = resolvePulseTheme(body)
  const motion = reduceMotion || body.classList.contains('motion-off') ? 'still' : 'live'
  return `${theme}|${motion}`
}
