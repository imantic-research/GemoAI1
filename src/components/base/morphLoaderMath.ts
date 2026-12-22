/**
 * Pure polar-contour morph math for the Google Gemini-inspired loader sequence
 * (Open UI shots/1876).
 *
 * Single geometric anchor morphing continuously across 4 distinct shapes:
 *   0. Yellow/amber four-point sparkle
 *   1. Green rounded triangle
 *   2. Blue scalloped gear-star
 *   3. Multi-colored rounded hexagon
 */

export type RgbColor = readonly [number, number, number]

export type MorphStage = {
  id: 'sparkle' | 'triangle' | 'gear' | 'hexagon'
  label: string
  rotationDeg: number
  colors: readonly [RgbColor, RgbColor, RgbColor]
}

export const MORPH_STAGES: readonly MorphStage[] = [
  {
    id: 'sparkle',
    label: 'sparkle',
    rotationDeg: 0,
    colors: [
      [251, 191, 36], // warm amber
      [249, 115, 22], // coral orange
      [234, 88, 12], // deep tangerine
    ],
  },
  {
    id: 'triangle',
    label: 'triangle',
    rotationDeg: 90,
    colors: [
      [52, 211, 153], // emerald mint
      [16, 185, 129], // green
      [5, 150, 105], // deep jade
    ],
  },
  {
    id: 'gear',
    label: 'gear',
    rotationDeg: 205,
    colors: [
      [96, 165, 250], // sky blue
      [59, 130, 246], // blue
      [37, 99, 235], // cobalt
    ],
  },
  {
    id: 'hexagon',
    label: 'hexagon',
    rotationDeg: 360,
    colors: [
      [66, 133, 244], // blue
      [155, 114, 203], // violet
      [217, 101, 112], // rose
    ],
  },
] as const

export const INTRO_DURATION_MS = 2200
export const LOOP_DURATION_MS = 3200

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function easeInOutCubic(t: number): number {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

/** Normalized polar radius (0.35..1.0) for each silhouette at angle theta */
export function radiusForStage(stageIndex: number, theta: number): number {
  if (stageIndex === 0) {
    // Crisp concave four-point sparkle (Gemini star)
    const c = Math.abs(Math.cos(2 * theta))
    return 0.36 + 0.64 * Math.pow(c, 2.2)
  }
  if (stageIndex === 1) {
    // Smooth rounded Reuleaux-style triangle pointing softly upward
    const phase = theta + Math.PI / 2
    const wave = Math.cos(3 * phase)
    return 0.72 + 0.24 * Math.sign(wave) * Math.pow(Math.abs(wave), 0.75)
  }
  if (stageIndex === 2) {
    // Blue scalloped 8-lobe gear-like star
    return 0.74 + 0.2 * Math.cos(8 * theta)
  }
  // Rounded hexagon
  const sector = Math.PI / 3
  const local = ((theta % sector) + sector) % sector - sector / 2
  const hexR = Math.cos(sector / 2) / Math.max(0.5, Math.cos(local))
  // Soften the 6 corners slightly for friendly modern feel
  return 0.8 + (hexR - 0.86) * 0.52
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function lerpRgbToCss(a: RgbColor, b: RgbColor, t: number): string {
  const r = Math.round(lerp(a[0], b[0], t))
  const g = Math.round(lerp(a[1], b[1], t))
  const bl = Math.round(lerp(a[2], b[2], t))
  return `rgb(${r}, ${g}, ${bl})`
}

export type MorphFrame = {
  d: string
  rotationDeg: number
  scale: number
  stageIndex: number
  stops: [string, string, string]
}

/**
 * Sample a smooth morphing SVG path for progress in [0, 1].
 * Holds briefly at each stage peak so every shape reads crisply before morphing.
 */
export function sampleMorphFrame(
  progress: number,
  size: number = 64,
  samples: number = 96
): MorphFrame {
  const p = clamp01(progress)
  const segments = MORPH_STAGES.length - 1
  const scaled = p * segments
  const fromIdx = Math.min(segments - 1, Math.floor(scaled))
  const toIdx = fromIdx + 1
  const rawLocal = scaled - fromIdx

  // Brief hold window around each silhouette (0..0.14 and 0.86..1.0)
  const easedLocal =
    rawLocal < 0.14
      ? 0
      : rawLocal > 0.86
        ? 1
        : easeInOutCubic((rawLocal - 0.14) / 0.72)

  const fromStage = MORPH_STAGES[fromIdx]!
  const toStage = MORPH_STAGES[toIdx]!
  const cx = size / 2
  const cy = size / 2
  const maxR = size * 0.44

  let d = ''
  for (let i = 0; i < samples; i += 1) {
    const theta = (i / samples) * Math.PI * 2
    const r0 = radiusForStage(fromIdx, theta)
    const r1 = radiusForStage(toIdx, theta)
    const r = lerp(r0, r1, easedLocal) * maxR
    const x = cx + Math.cos(theta) * r
    const y = cy + Math.sin(theta) * r
    d += i === 0 ? `M${x.toFixed(2)},${y.toFixed(2)}` : ` L${x.toFixed(2)},${y.toFixed(2)}`
  }
  d += ' Z'

  const rotationDeg = lerp(fromStage.rotationDeg, toStage.rotationDeg, easedLocal)
  // Gentle breathing scale dip mid-morph for organic kinetic weight
  const midMorph = Math.sin(easedLocal * Math.PI)
  const scale = 1 - midMorph * 0.08 + (p > 0.92 ? (1 - (p - 0.92) / 0.08) * 0.03 : 0)

  return {
    d,
    rotationDeg,
    scale,
    stageIndex: easedLocal < 0.5 ? fromIdx : toIdx,
    stops: [
      lerpRgbToCss(fromStage.colors[0], toStage.colors[0], easedLocal),
      lerpRgbToCss(fromStage.colors[1], toStage.colors[1], easedLocal),
      lerpRgbToCss(fromStage.colors[2], toStage.colors[2], easedLocal),
    ],
  }
}
