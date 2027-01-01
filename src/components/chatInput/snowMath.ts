/**
 * Pure deterministic falling snow particle simulation for the composer card
 * while the inline Effort slider is open.
 */

export type Snowflake = {
  x: number
  y: number
  radius: number
  speedY: number
  swayAmp: number
  swayFreq: number
  phase: number
  opacity: number
  /** True for crisp tiny 6-point/4-point ice crystals; false for soft snow orbs */
  crystal: boolean
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

export function createSnowflakes(
  count: number,
  width: number,
  height: number
): Snowflake[] {
  const w = Math.max(120, width)
  const h = Math.max(80, height)
  const flakes: Snowflake[] = []
  for (let i = 0; i < count; i += 1) {
    const r0 = seededUnit(i * 3 + 1)
    const r1 = seededUnit(i * 3 + 2)
    const r2 = seededUnit(i * 3 + 3)
    const r3 = seededUnit(i * 5 + 7)
    const r4 = seededUnit(i * 7 + 11)
    // Depth-coupled size, fall speed, and opacity for natural parallax
    const depth = 0.35 + r2 * 0.65
    flakes.push({
      x: r0 * w,
      y: r1 * h,
      radius: 0.9 + depth * 1.9,
      speedY: 16 + depth * 28,
      swayAmp: 6 + r3 * 12,
      swayFreq: 0.65 + r4 * 1.1,
      phase: r1 * Math.PI * 2,
      opacity: 0.28 + depth * 0.56,
      crystal: i % 4 === 0,
    })
  }
  return flakes
}

export function stepSnowflakes(
  flakes: Snowflake[],
  dtSec: number,
  width: number,
  height: number,
  elapsedSec: number
): void {
  const clampedDt = Math.max(0, Math.min(0.08, dtSec))
  const w = Math.max(120, width)
  const h = Math.max(80, height)

  for (let i = 0; i < flakes.length; i += 1) {
    const f = flakes[i]!
    f.y += f.speedY * clampedDt
    f.x += Math.sin(elapsedSec * f.swayFreq + f.phase) * f.swayAmp * clampedDt

    if (f.y > h + 6) {
      f.y = -6 - seededUnit(i * 13 + elapsedSec) * 14
      f.x = seededUnit(i * 17 + elapsedSec * 1.7) * w
    }
    if (f.x < -8) {
      f.x = w + 8
    } else if (f.x > w + 8) {
      f.x = -8
    }
  }
}

export function drawCrystalFlake(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
): void {
  ctx.beginPath()
  ctx.moveTo(x - radius, y)
  ctx.lineTo(x + radius, y)
  ctx.moveTo(x, y - radius)
  ctx.lineTo(x, y + radius)
  const d = radius * 0.68
  ctx.moveTo(x - d, y - d)
  ctx.lineTo(x + d, y + d)
  ctx.moveTo(x + d, y - d)
  ctx.lineTo(x - d, y + d)
  ctx.stroke()
}
