export type LoadedImage = {
  width: number
  height: number
  source: HTMLCanvasElement
}

const canvasOf = (width: number, height: number): HTMLCanvasElement => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

export const loadImageFromUrl = (url: string, signal?: AbortSignal): Promise<LoadedImage> =>
  new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('canvas unavailable'))
      return
    }
    if (!/^(data:image\/|https?:\/\/)/i.test(url)) {
      reject(new Error('unsupported image URL (expected data: or http(s))'))
      return
    }
    const image = new Image()
    image.crossOrigin = 'anonymous'
    const onAbort = () => {
      cleanup()
      image.src = ''
      reject(new Error('aborted'))
    }
    const cleanup = () => {
      image.onload = null
      image.onerror = null
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    image.onload = () => {
      cleanup()
      if (signal?.aborted) {
        reject(new Error('aborted'))
        return
      }
      const source = canvasOf(image.naturalWidth, image.naturalHeight)
      const ctx = source.getContext('2d', { willReadFrequently: true })
      if (!ctx) {
        reject(new Error('canvas 2d unavailable'))
        return
      }
      ctx.drawImage(image, 0, 0)
      resolve({ width: source.width, height: source.height, source })
    }
    image.onerror = () => {
      cleanup()
      if (signal?.aborted) {
        reject(new Error('aborted'))
        return
      }
      reject(new Error('could not load image (bad URL, CORS-blocked, or not an image)'))
    }
    image.src = url
  })

const HISTORY_KEY = 'chat-demo:generated-images'
const MAX_REMEMBERED = 12
const HISTORY_PERSISTED = 9

type GeneratedImageRecord = { url: string; prompt: string }

const readPersistedHistory = (): GeneratedImageRecord[] => {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) {
      return []
    }
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return []
    }
    return value.filter(
      (item): item is GeneratedImageRecord =>
        typeof item === 'object' && item !== null && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)
    )
  } catch {
    return []
  }
}

const writePersistedHistory = (items: GeneratedImageRecord[]) => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, HISTORY_PERSISTED)))
  } catch {
  }
}

const generatedImages: GeneratedImageRecord[] = readPersistedHistory()

export const rememberGeneratedImage = (url: string, prompt = '') => {
  generatedImages.unshift({ url, prompt })
  if (generatedImages.length > MAX_REMEMBERED) {
    generatedImages.length = MAX_REMEMBERED
  }
  const persistable = generatedImages.filter((item) => /^https?:\/\//i.test(item.url))
  writePersistedHistory(persistable)
}

export const getLastGeneratedImage = (): GeneratedImageRecord | null =>
  generatedImages[0] ?? null

export const listGeneratedImages = (): readonly GeneratedImageRecord[] => generatedImages

export const resolveImageSource = async (
  source: string | undefined,
  signal?: AbortSignal
): Promise<{ image: LoadedImage; url: string }> => {
  const raw = (source ?? '').trim()
  if (!raw || raw === 'latest' || raw === 'last') {
    const last = getLastGeneratedImage()
    if (!last) {
      throw new Error('no image available yet — generate one with image_generate first, or pass an explicit image URL')
    }
    return { image: await loadImageFromUrl(last.url, signal), url: last.url }
  }
  if (/^\d{1,2}$/.test(raw)) {
    const index = Number(raw) - 1
    const record = generatedImages[index]
    if (!record) {
      throw new Error(`no generated image at history position ${raw} — positions 1..${generatedImages.length} exist (1 = most recent)`)
    }
    return { image: await loadImageFromUrl(record.url, signal), url: record.url }
  }
  return { image: await loadImageFromUrl(raw, signal), url: raw }
}

export type ImageOps = {
  resize?: { width?: number; height?: number; fit?: 'cover' | 'contain' | 'stretch' }
  crop?: { x: number; y: number; width: number; height: number }
  rotate?: number
  flipH?: boolean
  flipV?: boolean
  background?: string
  filters?: {
    brightness?: number
    contrast?: number
    saturate?: number
    grayscale?: boolean
    sepia?: boolean
    invert?: boolean
    hue?: number
    blur?: number
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const filterString = (filters: NonNullable<ImageOps['filters']>): string => {
  const parts: string[] = []
  if (filters.brightness !== undefined) parts.push(`brightness(${clamp(filters.brightness, 0, 4)})`)
  if (filters.contrast !== undefined) parts.push(`contrast(${clamp(filters.contrast, 0, 4)})`)
  if (filters.saturate !== undefined) parts.push(`saturate(${clamp(filters.saturate, 0, 4)})`)
  if (filters.grayscale) parts.push('grayscale(1)')
  if (filters.sepia) parts.push('sepia(1)')
  if (filters.invert) parts.push('invert(1)')
  if (filters.hue !== undefined) parts.push(`hue-rotate(${clamp(filters.hue, -360, 360)}deg)`)
  if (filters.blur !== undefined && filters.blur > 0) parts.push(`blur(${clamp(filters.blur, 0, 40)}px)`)
  return parts.join(' ')
}

export const applyImageOps = (image: LoadedImage, ops: ImageOps): HTMLCanvasElement => {
  let working = image.source
  let width = image.width
  let height = image.height

  if (ops.crop) {
    const cx = clamp(Math.round(ops.crop.x), 0, Math.max(0, width - 1))
    const cy = clamp(Math.round(ops.crop.y), 0, Math.max(0, height - 1))
    const cw = clamp(Math.round(ops.crop.width), 1, width - cx)
    const ch = clamp(Math.round(ops.crop.height), 1, height - cy)
    const cropped = canvasOf(cw, ch)
    cropped.getContext('2d')!.drawImage(working, cx, cy, cw, ch, 0, 0, cw, ch)
    working = cropped
    width = cw
    height = ch
  }

  if (ops.rotate) {
    const deg = ((ops.rotate % 360) + 360) % 360
    if (deg !== 0) {
      const swap = deg === 90 || deg === 270
      const rotated = canvasOf(swap ? height : width, swap ? width : height)
      const ctx = rotated.getContext('2d', { willReadFrequently: true })!
      ctx.translate(rotated.width / 2, rotated.height / 2)
      ctx.rotate((deg * Math.PI) / 180)
      ctx.drawImage(working, -width / 2, -height / 2)
      working = rotated
      width = rotated.width
      height = rotated.height
    }
  }

  if (ops.resize && (ops.resize.width || ops.resize.height)) {
    const targetW = Math.round(clamp(ops.resize.width || (ops.resize.height! * width) / height, 1, 4096))
    const targetH = Math.round(clamp(ops.resize.height || (ops.resize.width! * height) / width, 1, 4096))
    const fit = ops.resize.fit ?? 'stretch'
    let finalW = targetW
    let finalH = targetH
    let drawW = targetW
    let drawH = targetH
    if (fit !== 'stretch') {
      const scale =
        fit === 'cover'
          ? Math.max(targetW / width, targetH / height)
          : Math.min(targetW / width, targetH / height)
      drawW = Math.round(width * scale)
      drawH = Math.round(height * scale)
      if (fit === 'contain') {
        finalW = targetW
        finalH = targetH
      }
    }
    const resized = canvasOf(finalW, finalH)
    const ctx = resized.getContext('2d', { willReadFrequently: true })!
    if (ops.background) {
      ctx.fillStyle = ops.background
      ctx.fillRect(0, 0, finalW, finalH)
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(working, Math.round((finalW - drawW) / 2), Math.round((finalH - drawH) / 2), drawW, drawH)
    working = resized
    width = finalW
    height = finalH
  }

  if (ops.flipH || ops.flipV) {
    const flipped = canvasOf(width, height)
    const ctx = flipped.getContext('2d', { willReadFrequently: true })!
    ctx.translate(ops.flipH ? width : 0, ops.flipV ? height : 0)
    ctx.scale(ops.flipH ? -1 : 1, ops.flipV ? -1 : 1)
    ctx.drawImage(working, 0, 0)
    working = flipped
  }

  if (ops.filters) {
    const filter = filterString(ops.filters)
    if (filter) {
      const filtered = canvasOf(width, height)
      const ctx = filtered.getContext('2d', { willReadFrequently: true })!
      ctx.filter = filter
      ctx.drawImage(working, 0, 0)
      working = filtered
    }
  }

  return working
}

export type ImageAnalysis = {
  width: number
  height: number
  aspectRatio: string
  megapixels: number
  transparentRatio: number
  dominantColors: { hex: string; ratio: number }[]
}

export const analyzeImage = (image: LoadedImage): ImageAnalysis => {
  const ctx = image.source.getContext('2d', { willReadFrequently: true })!
  const { width, height } = image
  const data = ctx.getImageData(0, 0, width, height).data
  const step = Math.max(1, Math.floor((width * height) / 12_000))
  let transparent = 0
  let sampled = 0
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>()
  for (let i = 0; i < data.length; i += 4 * step) {
    const a = data[i + 3]!
    sampled += 1
    if (a < 128) {
      transparent += 1
      continue
    }
    const r = data[i]!
    const g = data[i + 1]!
    const b = data[i + 2]!
    const key = `${r >> 4},${g >> 4},${b >> 4}`
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 }
    bucket.count += 1
    bucket.r += r
    bucket.g += g
    bucket.b += b
    buckets.set(key, bucket)
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const divisor = gcd(width, height) || 1
  const dominant = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((bucket) => {
      const r = Math.round(bucket.r / bucket.count)
      const g = Math.round(bucket.g / bucket.count)
      const b = Math.round(bucket.b / bucket.count)
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
      return { hex, ratio: Math.round((bucket.count / Math.max(1, sampled)) * 100) / 100 }
    })
  return {
    width,
    height,
    aspectRatio: `${Math.round(width / divisor)}:${Math.round(height / divisor)}`,
    megapixels: Math.round(((width * height) / 1_000_000) * 100) / 100,
    transparentRatio: Math.round((transparent / Math.max(1, sampled)) * 100) / 100,
    dominantColors: dominant,
  }
}

export const upscaleImage = (image: LoadedImage, factor: number): HTMLCanvasElement => {
  const safeFactor = clamp(factor, 1.1, 4)
  let working = image.source
  let width = image.width
  let height = image.height
  const targetW = Math.round(width * safeFactor)
  const targetH = Math.round(height * safeFactor)
  while (width * 2 < targetW) {
    const next = canvasOf(width * 2, height * 2)
    const ctx = next.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(working, 0, 0, next.width, next.height)
    working = next
    width = next.width
    height = next.height
  }
  const final = canvasOf(targetW, targetH)
  const ctx = final.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(working, 0, 0, targetW, targetH)
  return final
}

const hashString = (text: string): number => {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export const varyImage = (image: LoadedImage, seed: string): HTMLCanvasElement => {
  const h = hashString(seed || String(Date.now()))
  return applyImageOps(image, {
    flipH: (h & 0x01) === 1,
    resize: {
      width: image.width,
      height: image.height,
      fit: 'cover',
    },
    crop: {
      x: 0,
      y: 0,
      width: Math.round(image.width * (0.94 + ((h >> 3) & 0x07) / 100)),
      height: Math.round(image.height * (0.94 + ((h >> 6) & 0x07) / 100)),
    },
    filters: {
      hue: ((h >> 9) & 0x1f) - 16,
      brightness: 1 + (((h >> 14) & 0x0f) - 8) / 100,
      saturate: 1 + (((h >> 18) & 0x0f) - 8) / 100,
    },
  })
}

export type ImageExportFormat = 'png' | 'jpeg' | 'webp'

export const canvasToDataUrl = (
  canvas: HTMLCanvasElement,
  format: ImageExportFormat = 'png',
  quality = 0.92
): string => {
  const mime = `image/${format}`
  const url = canvas.toDataURL(mime, quality)
  if (!url.startsWith(`data:${mime}`)) {
    return canvas.toDataURL('image/png')
  }
  return url
}

