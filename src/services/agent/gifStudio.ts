/**
 * GIF Studio（v9.7.0 · gif_generate 的真实动画渲染器，浏览器 canvas）：
 * 由结构化动画规格（preset + 参数）逐帧绘制 canvas —— 产出真实逐帧 RGBA，
 * 交给 gifEngine.encodeGif 编码成真 GIF89a 动画（不是静态图改名）。
 *
 * 预设（每个都是真实的参数化逐帧绘制）：
 * - bounce：落地反弹的小球（重力轨迹 + 挤压变形）
 * - pulse：呼吸脉冲的圆环
 * - orbit：轨道环绕的点阵
 * - wave：正弦波带
 * - typing：逐字打字机文本
 * - spinner：加载旋转弧
 * - countdown：倒计时数字（n..1）
 * - progress：进度条推进
 * - particles：粒子漂浮
 * - marquee：循环滚动的文字带
 */

import { frameFromCanvas, type GifEncodeFrame } from './gifEngine.js'

export type AnimationSpec = {
  preset:
    | 'bounce'
    | 'pulse'
    | 'orbit'
    | 'wave'
    | 'typing'
    | 'spinner'
    | 'countdown'
    | 'progress'
    | 'particles'
    | 'marquee'
  width?: number
  height?: number
  fps?: number
  /** 总时长（毫秒） */
  durationMs?: number
  text?: string
  colors?: { background?: string; primary?: string; secondary?: string; text?: string }
  /** 预设参数（粒子数 / 字号 / 半径…），各预设自行取用 */
  options?: Record<string, number>
}

const clampSize = (value: number | undefined, fallback: number, max = 800) =>
  Math.round(Math.min(max, Math.max(64, value ?? fallback)))

const hexWithFallback = (color: string | undefined, fallback: string) =>
  typeof color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fallback

export type RenderedAnimation = {
  frames: GifEncodeFrame[]
  width: number
  height: number
  fps: number
  frameCount: number
}

/** 渲染动画规格 → 编码帧（真实逐帧 canvas 绘制） */
export const renderAnimation = (spec: AnimationSpec): RenderedAnimation => {
  if (typeof document === 'undefined') {
    throw new Error('canvas unavailable')
  }
  const width = clampSize(spec.width, 320)
  const height = clampSize(spec.height, 240)
  const fps = Math.round(Math.min(30, Math.max(2, spec.fps ?? 12)))
  const durationMs = Math.round(Math.min(15_000, Math.max(200, spec.durationMs ?? 1600)))
  const frameCount = Math.max(2, Math.min(240, Math.round((durationMs / 1000) * fps)))
  const delayMs = Math.round(durationMs / frameCount)
  const background = hexWithFallback(spec.colors?.background, '#0f1220')
  const primary = hexWithFallback(spec.colors?.primary, '#5b8cff')
  const secondary = hexWithFallback(spec.colors?.secondary, '#22d3a7')
  const textColor = hexWithFallback(spec.colors?.text, '#f5f7ff')
  const text = (spec.text ?? '').slice(0, 40)
  const opt = spec.options ?? {}

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!

  const clear = () => {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, width, height)
  }

  const frames: GifEncodeFrame[] = []
  for (let index = 0; index < frameCount; index += 1) {
    const t = index / frameCount // 0..1（循环动画用）
    clear()
    switch (spec.preset) {
      case 'bounce': {
        // 抛物线弹跳 + 落地挤压
        const bounces = Math.max(1, Math.round(opt.bounces ?? 2))
        const cycle = (t * bounces) % 1
        const x = 40 + (width - 80) * ((t * bounces) / bounces)
        const yBase = height - 30
        const h = Math.abs(Math.sin(Math.PI * cycle)) * (height * 0.55)
        const squash = cycle < 0.08 || cycle > 0.92 ? 0.72 : 1
        const radius = Math.max(8, opt.size ?? Math.min(width, height) * 0.11)
        ctx.fillStyle = primary
        ctx.beginPath()
        ctx.ellipse(x, yBase - h - radius, radius / squash, radius * squash, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = `${secondary}33`
        ctx.beginPath()
        ctx.ellipse(x, yBase, radius * 1.1, radius * 0.28, 0, 0, Math.PI * 2)
        ctx.fill()
        break
      }
      case 'pulse': {
        const cx = width / 2
        const cy = height / 2
        const base = Math.min(width, height) * 0.18
        const r = base + Math.abs(Math.sin(Math.PI * 2 * t)) * base * 0.9
        ctx.strokeStyle = primary
        ctx.lineWidth = Math.max(3, (Math.min(width, height) * 0.05) | 0)
        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        ctx.stroke()
        ctx.fillStyle = secondary
        ctx.beginPath()
        ctx.arc(cx, cy, base * 0.55, 0, Math.PI * 2)
        ctx.fill()
        if (text) {
          ctx.fillStyle = textColor
          ctx.font = `600 ${Math.round(Math.min(width, height) * 0.1)}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'bottom'
          ctx.fillText(text, cx, height - 14)
        }
        break
      }
      case 'orbit': {
        const cx = width / 2
        const cy = height / 2
        const orbitR = Math.min(width, height) * 0.32
        ctx.fillStyle = `${primary}22`
        ctx.beginPath()
        ctx.arc(cx, cy, orbitR, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = secondary
        ctx.beginPath()
        ctx.arc(cx, cy, Math.min(width, height) * 0.09, 0, Math.PI * 2)
        ctx.fill()
        const satellites = Math.max(1, Math.round(opt.count ?? 3))
        for (let s = 0; s < satellites; s += 1) {
          const angle = t * Math.PI * 2 + (s / satellites) * Math.PI * 2
          ctx.fillStyle = primary
          ctx.beginPath()
          ctx.arc(cx + Math.cos(angle) * orbitR, cy + Math.sin(angle) * orbitR, Math.min(width, height) * 0.045, 0, Math.PI * 2)
          ctx.fill()
        }
        break
      }
      case 'wave': {
        ctx.strokeStyle = primary
        ctx.lineWidth = Math.max(3, (height * 0.05) | 0)
        ctx.beginPath()
        const amplitude = height * (opt.amplitude ?? 0.18)
        const cycles = Math.max(1, opt.cycles ?? 2)
        for (let x = 0; x <= width; x += 4) {
          const y = height / 2 + Math.sin((x / width) * Math.PI * 2 * cycles + t * Math.PI * 2) * amplitude
          if (x === 0) {
            ctx.moveTo(x, y)
          } else {
            ctx.lineTo(x, y)
          }
        }
        ctx.stroke()
        ctx.strokeStyle = secondary
        ctx.lineWidth = Math.max(2, (height * 0.03) | 0)
        ctx.beginPath()
        for (let x = 0; x <= width; x += 4) {
          const y = height / 2 + Math.sin((x / width) * Math.PI * 2 * cycles + t * Math.PI * 2 + Math.PI / 2) * amplitude * 0.6
          if (x === 0) {
            ctx.moveTo(x, y)
          } else {
            ctx.lineTo(x, y)
          }
        }
        ctx.stroke()
        break
      }
      case 'typing': {
        const content = text || 'Gemo Agent'
        const shown = Math.round(((t * 1.15) % 1.001) * content.length)
        const fontSize = Math.round(Math.min(width / Math.max(4, content.length * 0.62), height * 0.3))
        ctx.fillStyle = textColor
        ctx.font = `600 ${fontSize}px ui-monospace, monospace`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(content.slice(0, shown), 18, height / 2)
        // 光标闪烁
        const cursorX = 18 + ctx.measureText(content.slice(0, shown)).width + 4
        if (Math.floor(index / Math.max(1, Math.round(fps / 4))) % 2 === 0) {
          ctx.fillStyle = secondary
          ctx.fillRect(cursorX, height / 2 - fontSize * 0.5, Math.max(2, fontSize * 0.08), fontSize)
        }
        break
      }
      case 'spinner': {
        const cx = width / 2
        const cy = height / 2
        const r = Math.min(width, height) * 0.28
        ctx.strokeStyle = `${primary}33`
        ctx.lineWidth = Math.max(4, (Math.min(width, height) * 0.07) | 0)
        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        ctx.stroke()
        ctx.strokeStyle = primary
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.arc(cx, cy, r, t * Math.PI * 2, t * Math.PI * 2 + Math.PI * 1.2)
        ctx.stroke()
        if (text) {
          ctx.fillStyle = textColor
          ctx.font = `500 ${Math.round(height * 0.09)}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'top'
          ctx.fillText(text, cx, cy + r + 12)
        }
        break
      }
      case 'countdown': {
        const from = Math.max(1, Math.min(60, Math.round(opt.from ?? 3)))
        const remaining = Math.max(1, Math.ceil(from * (1 - t)))
        const fontSize = Math.round(Math.min(width, height) * 0.5)
        ctx.fillStyle = textColor
        ctx.font = `700 ${fontSize}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        const scale = 1 + 0.08 * (1 - (from * (1 - t)) % 1)
        ctx.save()
        ctx.translate(width / 2, height / 2)
        ctx.scale(scale, scale)
        ctx.fillText(String(remaining), 0, 0)
        ctx.restore()
        ctx.fillStyle = secondary
        ctx.fillRect(0, height - 6, width * t, 6)
        break
      }
      case 'progress': {
        const pct = Math.round(((t * 1.001) % 1.001) * 100)
        const barHeight = Math.max(10, (height * 0.16) | 0)
        const barY = height / 2 - barHeight / 2
        const inset = Math.round(width * 0.08)
        ctx.fillStyle = `${primary}26`
        ctx.beginPath()
        ctx.roundRect(inset, barY, width - inset * 2, barHeight, barHeight / 2)
        ctx.fill()
        ctx.fillStyle = primary
        ctx.beginPath()
        ctx.roundRect(inset, barY, Math.max(barHeight, (width - inset * 2) * (pct / 100)), barHeight, barHeight / 2)
        ctx.fill()
        ctx.fillStyle = textColor
        ctx.font = `600 ${Math.round(barHeight * 0.8)}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(text ? `${text} ${pct}%` : `${pct}%`, width / 2, barY - barHeight * 0.7)
        break
      }
      case 'particles': {
        const count = Math.max(4, Math.min(60, Math.round(opt.count ?? 18)))
        for (let p = 0; p < count; p += 1) {
          const seedA = (p * 9301 + 49297) % 233280
          const randA = seedA / 233280
          const randB = ((p * 4933) % 7919) / 7919
          const speed = 0.2 + randB * 0.8
          const x = ((randA + t * speed * 0.4) % 1) * width
          const y = ((randB + 1 - ((t * speed) % 1)) % 1) * height
          const r = 1.5 + randB * (Math.min(width, height) * 0.035)
          ctx.fillStyle = p % 3 === 0 ? secondary : primary
          ctx.globalAlpha = 0.35 + randB * 0.6
          ctx.beginPath()
          ctx.arc(x, y, r, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalAlpha = 1
        break
      }
      case 'marquee': {
        const content = text || 'Gemo · Agent Tools · GIF Engine'
        const fontSize = Math.round(Math.min(height * 0.3, width / 6))
        ctx.fillStyle = textColor
        ctx.font = `600 ${fontSize}px system-ui, sans-serif`
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'left'
        const textWidth = ctx.measureText(content).width
        const x = width - ((t * (textWidth + width)) % (textWidth + width))
        ctx.fillText(content, x, height / 2)
        ctx.fillText(content, x + textWidth + fontSize, height / 2)
        break
      }
    }
    frames.push(frameFromCanvas(canvas, delayMs))
  }
  return { frames, width, height, fps, frameCount: frames.length }
}
