/**
 * GIF Engine（v9.7.0 · 真实 GIF89a 编解码器，零依赖纯 TypeScript）：
 * - encodeGif：RGBA 帧 → GIF89a 字节（全局色板 median-cut 量化 + LZW 压缩 +
 *   NETSCAPE2.0 循环扩展 + 每帧 Graphic Control 延时）—— 真实动画，不是静态图改名；
 * - decodeGif：GIF87a/89a → RGBA 帧（自研 LZW 解码 + 4-pass 解交织 + 局部色板 +
 *   透明索引 + 画布合成 / disposal 处理），Node 与浏览器同源可用（单测做编解码往返验证）；
 * - LZW 变长码规则与经典实现（Weiner / GIFCOMPR / 浏览器解码器）逐位对齐：
 *   写入码后检查 next_code ≥ 2^codeSize 再升位 —— 与解码器的「加表后检查」严格同步。
 * - 全部在内存与 canvas 中完成，不引入任何 npm 依赖。
 */

// ---------- 类型 ----------

export type GifEncodeFrame = {
  width: number
  height: number
  /** RGBA，长度必须为 width * height * 4 */
  rgba: Uint8ClampedArray | Uint8Array
  /** 帧延时（毫秒；GIF 以 10ms 为单位存储） */
  delayMs: number
  /** 帧内透明（alpha < 阈值的像素写入透明索引） */
  transparent?: boolean
}

export type GifEncodeOptions = {
  /** 循环次数；0 = 无限循环（默认） */
  loop?: number
  /** 最大色板容量（2..256，默认 256；调小可显著压缩体积） */
  maxColors?: number
  /** 透明判定阈值（默认 128） */
  alphaThreshold?: number
}

export type GifDecodeFrame = {
  width: number
  height: number
  rgba: Uint8ClampedArray
  delayMs: number
  disposal: number
}

// ---------- Median-Cut 量化 ----------

type ColorBox = { pixels: number[][]; rMin: number; rMax: number; gMin: number; gMax: number; bMin: number; bMax: number }

const boxFrom = (pixels: number[][]): ColorBox => {
  let rMin = 255
  let rMax = 0
  let gMin = 255
  let gMax = 0
  let bMin = 255
  let bMax = 0
  for (const [r, g, b] of pixels) {
    if (r! < rMin) rMin = r!
    if (r! > rMax) rMax = r!
    if (g! < gMin) gMin = g!
    if (g! > gMax) gMax = g!
    if (b! < bMin) bMin = b!
    if (b! > bMax) bMax = b!
  }
  return { pixels, rMin, rMax, gMin, gMax, bMin, bMax }
}

/** 对所有帧的采样像素做 median-cut，产出 ≤maxColors 的调色板 */
export const buildPalette = (frames: GifEncodeFrame[], maxColors: number): number[][] => {
  const target = Math.max(2, Math.min(256, maxColors))
  const totalPixels = frames.reduce((total, frame) => total + frame.width * frame.height, 0)
  const step = Math.max(1, Math.floor(totalPixels / 20_000))
  const pixels: number[][] = []
  for (const frame of frames) {
    for (let i = 0; i < frame.rgba.length; i += 4 * step) {
      if (frame.rgba[i + 3]! >= 128) {
        pixels.push([frame.rgba[i]!, frame.rgba[i + 1]!, frame.rgba[i + 2]!])
      }
    }
  }
  if (pixels.length === 0) {
    return [[0, 0, 0]]
  }
  let boxes: ColorBox[] = [boxFrom(pixels)]
  while (boxes.length < target) {
    let widest = -1
    let widestRange = -1
    boxes.forEach((box, index) => {
      const range = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin)
      if (box.pixels.length > 1 && range > widestRange) {
        widestRange = range
        widest = index
      }
    })
    if (widest < 0 || widestRange <= 0) {
      break
    }
    const box = boxes[widest]!
    const rangeR = box.rMax - box.rMin
    const rangeG = box.gMax - box.gMin
    const rangeB = box.bMax - box.bMin
    const channel = rangeR >= rangeG && rangeR >= rangeB ? 0 : rangeG >= rangeB ? 1 : 2
    const sorted = [...box.pixels].sort((a, b) => a[channel]! - b[channel]!)
    const mid = Math.floor(sorted.length / 2)
    boxes = [
      ...boxes.slice(0, widest),
      boxFrom(sorted.slice(0, mid)),
      boxFrom(sorted.slice(mid)),
      ...boxes.slice(widest + 1),
    ]
  }
  return boxes.map((box) => {
    let r = 0
    let g = 0
    let b = 0
    for (const p of box.pixels) {
      r += p[0]!
      g += p[1]!
      b += p[2]!
    }
    const count = box.pixels.length
    return [Math.round(r / count), Math.round(g / count), Math.round(b / count)]
  })
}

/** 最近色索引（线性查找 —— 色板 ≤256，规模可控） */
const nearestIndex = (palette: number[][], r: number, g: number, b: number): number => {
  let best = 0
  let bestDist = Number.MAX_SAFE_INTEGER
  for (let i = 0; i < palette.length; i += 1) {
    const [pr, pg, pb] = palette[i]!
    const dr = pr! - r
    const dg = pg! - g
    const db = pb! - b
    const dist = dr * dr + dg * dg + db * db
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

// ---------- 字节写出 ----------

class ByteWriter {
  private bytes: number[] = []
  push(...values: number[]) {
    for (const value of values) {
      this.bytes.push(value & 0xff)
    }
  }
  toUint8Array(): Uint8Array {
    return new Uint8Array(this.bytes)
  }
}

// ---------- LZW 编码（GIF 变体） ----------

/** LZW 压缩索引数据；变长码规则与 Weiner/GIFCOMPR 经典实现对齐（单测往返验证） */
export const lzwEncodeIndices = (indices: Uint8Array, minCodeSize: number): Uint8Array => {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const writer = new ByteWriter()
  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  let dict = new Map<string, number>()

  let bitBuffer = 0
  let bitCount = 0
  /** 写一个码；写出后按 Weiner 规则检查是否需要为「下一个码」升位 */
  const writeCode = (code: number) => {
    bitBuffer |= code << bitCount
    bitCount += codeSize
    while (bitCount >= 8) {
      writer.push(bitBuffer)
      bitBuffer >>= 8
      bitCount -= 8
    }
    if (nextCode >= 1 << codeSize && codeSize < 12) {
      codeSize += 1
    }
  }
  const resetDict = () => {
    dict = new Map()
    nextCode = eoiCode + 1
    codeSize = minCodeSize + 1
  }

  resetDict()
  writeCode(clearCode)
  if (indices.length === 0) {
    writeCode(eoiCode)
    if (bitCount > 0) {
      writer.push(bitBuffer)
    }
    return writer.toUint8Array()
  }
  let prefix = String(indices[0]!)
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i]!
    const key = `${prefix},${k}`
    if (dict.has(key)) {
      prefix = key
      continue
    }
    writeCode(prefix.includes(',') ? dict.get(prefix)! : Number(prefix))
    if (nextCode < 4096) {
      dict.set(key, nextCode)
      nextCode += 1
      if (nextCode > 4095) {
        // 码表满（已到 4095）：发 Clear 重建，后续码回到初始位宽
        writeCode(clearCode)
        resetDict()
      }
    } else {
      writeCode(clearCode)
      resetDict()
    }
    prefix = String(k)
  }
  writeCode(prefix.includes(',') ? dict.get(prefix)! : Number(prefix))
  writeCode(eoiCode)
  if (bitCount > 0) {
    writer.push(bitBuffer)
  }
  return writer.toUint8Array()
}

/** 打包为 ≤255 字节的子块序列（带 0 终止子块） */
const toSubBlocks = (data: Uint8Array): number[] => {
  const out: number[] = []
  for (let i = 0; i < data.length; i += 255) {
    const size = Math.min(255, data.length - i)
    out.push(size, ...data.subarray(i, i + size))
  }
  out.push(0)
  return out
}

// ---------- 编码主流程 ----------

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export const gifToDataUrl = (bytes: Uint8Array): string => `data:image/gif;base64,${bytesToBase64(bytes)}`

/** RGBA 帧 → GIF89a 字节流（真实编码） */
export const encodeGif = (frames: GifEncodeFrame[], options: GifEncodeOptions = {}): Uint8Array => {
  if (frames.length === 0) {
    throw new Error('no frames')
  }
  const width = frames[0]!.width
  const height = frames[0]!.height
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) {
      throw new Error('all frames must share the same size (resize first)')
    }
    if (frame.rgba.length !== width * height * 4) {
      throw new Error('rgba length mismatch')
    }
  }
  const loop = Math.max(0, Math.min(0xffff, options.loop ?? 0))
  const alphaThreshold = options.alphaThreshold ?? 128
  // v1.1.0 修复：透明索引预留在调色板里 —— 旧实现事后 push（仅当 <256），
  // maxColors=256 且颜色饱满时透明槽不存在，transparentIndex=255 别名到真实颜色
  // （GCE 声明该色透明，画面被随机“掏空”）。先决定透明性，再从目标色数里预留一格。
  const useTransparency = frames.some((frame) => frame.transparent)
  const palette = buildPalette(frames, Math.max(2, (options.maxColors ?? 256) - (useTransparency ? 1 : 0)))
  if (useTransparency) {
    palette.push([0, 0, 0]) // 最后一格作透明索引（已预留，永不别名）
  }
  const transparentIndex = useTransparency ? palette.length - 1 : 0

  let colorBits = 1
  while (1 << colorBits < palette.length) {
    colorBits += 1
  }
  const paletteSize = 1 << colorBits
  const minCodeSize = Math.max(2, colorBits)

  const w = new ByteWriter()
  // Header + Logical Screen Descriptor
  w.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61) // "GIF89a"
  w.push(width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff)
  w.push(0x80 | ((colorBits - 1) << 4) | (colorBits - 1)) // GCT flag + size
  w.push(0) // background
  w.push(0) // aspect
  for (let i = 0; i < paletteSize; i += 1) {
    const [r, g, b] = palette[i] ?? [0, 0, 0]
    w.push(r!, g!, b!)
  }
  // NETSCAPE2.0 循环扩展
  w.push(0x21, 0xff, 0x0b)
  for (const ch of 'NETSCAPE2.0') {
    w.push(ch.charCodeAt(0))
  }
  w.push(0x03, 0x01, loop & 0xff, (loop >> 8) & 0xff, 0)
  // 帧
  for (const frame of frames) {
    const delay = Math.max(0, Math.round(frame.delayMs / 10))
    w.push(0x21, 0xf9, 0x04)
    const flags = (useTransparency && frame.transparent ? 1 : 0) | (2 << 2) // disposal=2
    w.push(flags, delay & 0xff, (delay >> 8) & 0xff, useTransparency && frame.transparent ? transparentIndex : 0)
    w.push(0)
    w.push(0x2c) // Image Descriptor
    w.push(0, 0, 0, 0) // left/top
    w.push(width & 0xff, (width >> 8) & 0xff, height & 0xff, (height >> 8) & 0xff)
    w.push(0) // no local table, not interlaced
    const indices = new Uint8Array(width * height)
    for (let p = 0; p < width * height; p += 1) {
      const alpha = frame.rgba[p * 4 + 3]!
      if (useTransparency && frame.transparent && alpha < alphaThreshold) {
        indices[p] = transparentIndex
      } else {
        indices[p] = nearestIndex(palette, frame.rgba[p * 4]!, frame.rgba[p * 4 + 1]!, frame.rgba[p * 4 + 2]!)
      }
    }
    w.push(minCodeSize)
    // v1.1.0 修复：逐字节写入，不再 `w.push(...toSubBlocks(...))` —— LZW 输出约等于
    // 像素数（图像帧 1024×1024 ≈ 百万字节），展开进函数实参超过 V8 的 ~65,535
    // 参数上限直接 RangeError（图像 GIF 一发即崩）；toSubBlocks 返回平面字节序列。
    for (const byte of toSubBlocks(lzwEncodeIndices(indices, minCodeSize))) {
      w.push(byte)
    }
  }
  w.push(0x3b) // trailer
  return w.toUint8Array()
}

// ---------- 解码（gif_extract_frames + 单测往返） ----------

class ByteReader {
  private pos = 0
  constructor(private readonly bytes: Uint8Array) {}
  get position() {
    return this.pos
  }
  get remaining() {
    return this.bytes.length - this.pos
  }
  u8(): number {
    return this.bytes[this.pos++] ?? 0
  }
  u16(): number {
    return this.u8() | (this.u8() << 8)
  }
  /** 读完一个「子块序列」（≤255 数据段 + 0 终止） */
  subBlock(): Uint8Array {
    const parts: number[] = []
    for (;;) {
      const size = this.u8()
      if (size === 0) {
        break
      }
      for (let i = 0; i < size; i += 1) {
        parts.push(this.u8())
      }
    }
    return new Uint8Array(parts)
  }
}

/** GIF LZW 解压（含 KwKwK 情形与码表满处理） */
export const lzwDecodeIndices = (data: Uint8Array, minCodeSize: number, pixelCount: number): Uint8Array => {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const out = new Uint8Array(pixelCount)
  let outPos = 0
  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  const table: number[][] = []
  const resetTable = () => {
    table.length = 0
    for (let i = 0; i < clearCode; i += 1) {
      table.push([i])
    }
    table.push([]) // clear
    table.push([]) // eoi
    codeSize = minCodeSize + 1
    nextCode = eoiCode + 1
  }
  let bitBuffer = 0
  let bitCount = 0
  let bytePos = 0
  let prev: number[] | null = null
  const readCode = (): number => {
    while (bitCount < codeSize) {
      if (bytePos >= data.length) {
        return -1
      }
      bitBuffer |= (data[bytePos++] ?? 0) << bitCount
      bitCount += 8
    }
    const code = bitBuffer & ((1 << codeSize) - 1)
    bitBuffer >>= codeSize
    bitCount -= codeSize
    return code
  }
  resetTable()
  for (;;) {
    const code = readCode()
    if (code < 0) {
      break
    }
    if (code === clearCode) {
      resetTable()
      prev = null
      continue
    }
    if (code === eoiCode) {
      break
    }
    let entry: number[]
    if (code < table.length && table[code]!.length > 0) {
      entry = table[code]!
    } else if (prev !== null) {
      entry = [...prev, prev[0]!]
    } else {
      break
    }
    for (const value of entry) {
      if (outPos < pixelCount) {
        out[outPos++] = value
      }
    }
    if (prev !== null && nextCode < 4096) {
      table.push([...prev, entry[0]!])
      nextCode += 1
      if (nextCode >= 1 << codeSize && codeSize < 12) {
        codeSize += 1
      }
    }
    prev = entry
  }
  return out
}

const INTERLACE_PASSES = [
  { start: 0, step: 8 },
  { start: 4, step: 8 },
  { start: 2, step: 4 },
  { start: 1, step: 2 },
]

/** GIF 字节 → 合成后的 RGBA 帧（87a/89a；局部色板 / 透明 / 交织 / disposal 0-2） */
export const decodeGif = (bytes: Uint8Array): { width: number; height: number; frames: GifDecodeFrame[] } => {
  if (bytes.length < 13) {
    throw new Error('not a GIF (too short)')
  }
  if (String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!) !== 'GIF') {
    throw new Error('not a GIF (bad signature)')
  }
  const reader = new ByteReader(bytes.subarray(6))
  const width = reader.u16()
  const height = reader.u16()
  if (width <= 0 || height <= 0) {
    throw new Error('invalid GIF dimensions')
  }
  const packed = reader.u8()
  reader.u8() // bg
  reader.u8() // aspect
  let gct: number[][] | null = null
  if (packed & 0x80) {
    const size = 2 << (packed & 0x07)
    gct = []
    for (let i = 0; i < size; i += 1) {
      gct.push([reader.u8(), reader.u8(), reader.u8()])
    }
  }
  const frames: GifDecodeFrame[] = []
  let pendingDelay = 0
  let pendingTransparent = -1
  let pendingDisposal = 0
  /** 画布（上一帧保留的合成状态） */
  let canvas = new Uint8ClampedArray(width * height * 4)
  let canvasValid = false

  while (reader.remaining > 0) {
    const block = reader.u8()
    if (block === 0x3b) {
      break
    }
    if (block === 0x21) {
      const label = reader.u8()
      if (label === 0xf9) {
        reader.u8() // block size (4)
        const flags = reader.u8()
        pendingDelay = reader.u16()
        pendingTransparent = reader.u8()
        if (!(flags & 0x01)) {
          pendingTransparent = -1
        }
        pendingDisposal = (flags >> 2) & 0x07
        reader.u8() // terminator
      } else {
        reader.subBlock()
      }
      continue
    }
    if (block === 0x2c) {
      const left = reader.u16()
      const top = reader.u16()
      const frameWidth = reader.u16()
      const frameHeight = reader.u16()
      const framePacked = reader.u8()
      let lct: number[][] | null = null
      if (framePacked & 0x80) {
        const size = 2 << (framePacked & 0x07)
        lct = []
        for (let i = 0; i < size; i += 1) {
          lct.push([reader.u8(), reader.u8(), reader.u8()])
        }
      }
      const interlaced = (framePacked & 0x40) !== 0
      const minCodeSize = reader.u8()
      const data = reader.subBlock()
      const palette = lct ?? gct
      if (!palette) {
        throw new Error('GIF has no color table')
      }
      const indices = lzwDecodeIndices(data, minCodeSize, frameWidth * frameHeight)
      // 帧像素 → RGBA
      const frameRgba = new Uint8ClampedArray(frameWidth * frameHeight * 4)
      const paintRow = (row: number) => {
        for (let x = 0; x < frameWidth; x += 1) {
          const idx = indices[row * frameWidth + x] ?? 0
          const target = (row * frameWidth + x) * 4
          if (idx === pendingTransparent) {
            frameRgba[target] = 0
            frameRgba[target + 1] = 0
            frameRgba[target + 2] = 0
            frameRgba[target + 3] = 0
          } else {
            const [r, g, b] = palette[idx] ?? [0, 0, 0]
            frameRgba[target] = r!
            frameRgba[target + 1] = g!
            frameRgba[target + 2] = b!
            frameRgba[target + 3] = 255
          }
        }
      }
      if (interlaced) {
        for (const pass of INTERLACE_PASSES) {
          for (let y = pass.start; y < frameHeight; y += pass.step) {
            paintRow(y)
          }
        }
      } else {
        for (let y = 0; y < frameHeight; y += 1) {
          paintRow(y)
        }
      }
      // 画布合成：把帧贴到画布上（裁到画布边界内）
      const snapshot = pendingDisposal === 3 ? new Uint8ClampedArray(canvas) : null
      for (let y = 0; y < frameHeight; y += 1) {
        const canvasY = top + y
        if (canvasY < 0 || canvasY >= height) {
          continue
        }
        for (let x = 0; x < frameWidth; x += 1) {
          const canvasX = left + x
          if (canvasX < 0 || canvasX >= width) {
            continue
          }
          const src = (y * frameWidth + x) * 4
          const dst = (canvasY * width + canvasX) * 4
          if (frameRgba[src + 3]! === 0 && pendingTransparent >= 0) {
            if (!canvasValid) {
              canvas[dst] = 0
              canvas[dst + 1] = 0
              canvas[dst + 2] = 0
              canvas[dst + 3] = 0
            }
            continue
          }
          canvas[dst] = frameRgba[src]!
          canvas[dst + 1] = frameRgba[src + 1]!
          canvas[dst + 2] = frameRgba[src + 2]!
          canvas[dst + 3] = frameRgba[src + 3]!
        }
      }
      canvasValid = true
      frames.push({
        width,
        height,
        rgba: new Uint8ClampedArray(canvas),
        delayMs: pendingDelay * 10,
        disposal: pendingDisposal,
      })
      // disposal 2：帧区域清背景（透明）；3：还原上一画布（少见表项，如实支持）
      if (pendingDisposal === 2) {
        for (let y = 0; y < frameHeight; y += 1) {
          const canvasY = top + y
          if (canvasY < 0 || canvasY >= height) {
            continue
          }
          for (let x = 0; x < frameWidth; x += 1) {
            const canvasX = left + x
            if (canvasX < 0 || canvasX >= width) {
              continue
            }
            const dst = (canvasY * width + canvasX) * 4
            canvas[dst] = 0
            canvas[dst + 1] = 0
            canvas[dst + 2] = 0
            canvas[dst + 3] = 0
          }
        }
      } else if (pendingDisposal === 3 && snapshot) {
        canvas = snapshot
      }
      pendingDelay = 0
      pendingTransparent = -1
      pendingDisposal = 0
      continue
    }
    // 未知块：防御性停止
    break
  }
  if (frames.length === 0) {
    throw new Error('GIF contains no frames')
  }
  return { width, height, frames }
}

// ---------- canvas 帧渲染（浏览器专用） ----------

/** canvas → 编码帧（读取真实像素） */
export const frameFromCanvas = (canvas: HTMLCanvasElement, delayMs: number, transparent = false): GifEncodeFrame => ({
  width: canvas.width,
  height: canvas.height,
  rgba: canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data,
  delayMs,
  transparent,
})

/** RGBA 缩放（canvas 高质量插值） */
export const resizeRgba = (
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  targetWidth: number,
  targetHeight: number
): { rgba: Uint8ClampedArray; width: number; height: number } => {
  if (typeof document === 'undefined') {
    throw new Error('canvas unavailable')
  }
  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  source.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  const target = document.createElement('canvas')
  target.width = targetWidth
  target.height = targetHeight
  const ctx = target.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight)
  return { rgba: ctx.getImageData(0, 0, targetWidth, targetHeight).data, width: targetWidth, height: targetHeight }
}

/** RGBA → PNG data URL（帧导出） */
export const rgbaToPngDataUrl = (rgba: Uint8ClampedArray, width: number, height: number): string => {
  if (typeof document === 'undefined') {
    throw new Error('canvas unavailable')
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  return canvas.toDataURL('image/png')
}
