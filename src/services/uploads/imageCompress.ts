export const MAX_SIDE = 2048
export const MAX_PIXELS = 4_200_000
export const SMALL_BYPASS_BYTES = 256 * 1024
export const TARGET_BYTES = 600 * 1024

export type ImageDims = { width: number; height: number }

export const imageDims = new Map<string, ImageDims>()

const EXOTIC_IMAGE_MIME_RE = /^image\/(?:bmp|x-ms-bmp|tiff|x-tiff|avif|heic|heif|jxl|x-icon|vnd\.microsoft\.icon)$/i

/** Formats that many vision APIs reject directly and should always be transcoded. */
export const isExoticImageMime = (mime: string): boolean =>
  EXOTIC_IMAGE_MIME_RE.test((mime ?? '').trim())

export const planDimensions = (
  width: number,
  height: number,
  maxSide = MAX_SIDE,
  maxPixels = MAX_PIXELS
): ImageDims => {
  if (width <= 0 || height <= 0) {
    return { width, height }
  }
  const scale = Math.min(
    1,
    maxSide / width,
    maxSide / height,
    Math.sqrt(maxPixels / (width * height))
  )
  if (scale >= 1) {
    return { width, height }
  }
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export const computeResizeStep = (width: number, height: number, scale = 0.82): ImageDims => ({
  width: Math.max(1, Math.round(width * scale)),
  height: Math.max(1, Math.round(height * scale)),
})

export const needsCompression = (
  width: number,
  height: number,
  bytes: number,
  mime: string
): boolean => {
  if (isExoticImageMime(mime)) {
    return true
  }
  return !(width <= MAX_SIDE && height <= MAX_SIDE && bytes <= SMALL_BYPASS_BYTES)
}

export const chooseMime = (
  hasAlpha: boolean,
  isPng: boolean,
  bytes = 0,
  supportsWebp = true
): string => {
  if (hasAlpha) {
    return supportsWebp ? 'image/webp' : 'image/png'
  }
  if (isPng && bytes <= TARGET_BYTES) {
    return 'image/png'
  }
  return supportsWebp && bytes > TARGET_BYTES * 1.5 ? 'image/webp' : 'image/jpeg'
}

/* One shared estimator lives in src/engine/context/tokenEstimate.ts. */
export { estimateImageTokens } from '../../engine/context/tokenEstimate.js'

const toDataUrl = (blob: Blob, mimeType: string) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('read file failed'))
    const payload = mimeType && blob.type !== mimeType ? new Blob([blob], { type: mimeType }) : blob
    reader.readAsDataURL(payload)
  })

const makeCanvas = (width: number, height: number): HTMLCanvasElement | OffscreenCanvas => {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  return document.createElement('canvas')
}

const canvasToBlob = (
  canvas: HTMLCanvasElement | OffscreenCanvas,
  mime: string,
  quality: number
): Promise<Blob | null> => {
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type: mime, quality }).catch(() => null)
  }
  return new Promise((resolve) => {
    try {
      ;(canvas as HTMLCanvasElement).toBlob((blob) => resolve(blob), mime, quality)
    } catch {
      resolve(null)
    }
  })
}

let cachedWebpSupport: boolean | null = null

/** Probe whether the current browser can actually encode image/webp blobs. */
export const supportsWebpEncoding = async (): Promise<boolean> => {
  if (cachedWebpSupport !== null) {
    return cachedWebpSupport
  }
  try {
    const canvas = makeCanvas(2, 2)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      cachedWebpSupport = false
      return false
    }
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, 2, 2)
    const blob = await canvasToBlob(canvas, 'image/webp', 0.8)
    cachedWebpSupport = Boolean(blob && blob.type === 'image/webp')
  } catch {
    cachedWebpSupport = false
  }
  return cachedWebpSupport
}

const detectAlpha = (bitmap: ImageBitmap): boolean => {
  const size = 64
  const canvas = makeCanvas(size, size)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return false
  }
  ctx.drawImage(bitmap, 0, 0, size, size)
  const data = ctx.getImageData(0, 0, size, size).data
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] < 250) {
      return true
    }
  }
  return false
}

const drawScaled = (
  bitmap: ImageBitmap,
  target: ImageDims,
  mime: string
): HTMLCanvasElement | OffscreenCanvas | null => {
  let source: CanvasImageSource = bitmap
  let currentWidth = bitmap.width
  let currentHeight = bitmap.height
  while (
    Math.floor(currentWidth / 2) >= target.width &&
    Math.floor(currentHeight / 2) >= target.height
  ) {
    const nextWidth = Math.max(1, Math.floor(currentWidth / 2))
    const nextHeight = Math.max(1, Math.floor(currentHeight / 2))
    const step = makeCanvas(nextWidth, nextHeight)
    const stepCtx = step.getContext('2d')
    if (!stepCtx) {
      return null
    }
    stepCtx.imageSmoothingEnabled = true
    stepCtx.imageSmoothingQuality = 'high'
    stepCtx.drawImage(source, 0, 0, nextWidth, nextHeight)
    source = step
    currentWidth = nextWidth
    currentHeight = nextHeight
  }
  const out = makeCanvas(target.width, target.height)
  const outCtx = out.getContext('2d')
  if (!outCtx) {
    return null
  }
  outCtx.imageSmoothingEnabled = true
  outCtx.imageSmoothingQuality = 'high'
  if (mime === 'image/jpeg') {
    outCtx.fillStyle = '#ffffff'
    outCtx.fillRect(0, 0, target.width, target.height)
  }
  outCtx.drawImage(source, 0, 0, target.width, target.height)
  return out
}

let warned = false

export type CompressedImage = {
  dataUrl: string
  width: number
  height: number
  originalWidth?: number
  originalHeight?: number
  originalBytes?: number
  compressedBytes?: number
  mimeType?: string
  compressed?: boolean
  ratio?: number
}

export const compressForVision = async (
  blob: Blob,
  mimeType: string
): Promise<CompressedImage> => {
  let original: string | null = null
  const originalDataUrl = async (): Promise<string> => {
    if (original === null) {
      original = await toDataUrl(blob, mimeType)
    }
    return original
  }
  const passOriginal = async (width: number, height: number): Promise<CompressedImage> => ({
    dataUrl: await originalDataUrl(),
    width,
    height,
    originalWidth: width,
    originalHeight: height,
    originalBytes: blob.size,
    compressedBytes: blob.size,
    mimeType,
    compressed: false,
    ratio: 1,
  })

  if (typeof createImageBitmap !== 'function') {
    return passOriginal(0, 0)
  }
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    const width = bitmap.width
    const height = bitmap.height
    if (width <= 0 || height <= 0) {
      return passOriginal(0, 0)
    }
    if (!needsCompression(width, height, blob.size, mimeType)) {
      return passOriginal(width, height)
    }
    const exotic = isExoticImageMime(mimeType)
    const initialTarget = planDimensions(width, height)
    const hasAlpha = detectAlpha(bitmap)
    const isPng = mimeType.toLowerCase().includes('png')
    const webpOk = await supportsWebpEncoding()
    const mime = chooseMime(hasAlpha, isPng, blob.size, webpOk)

    let target = initialTarget
    let bestBlob: Blob | null = null
    let bestTarget = target
    let bestMime = mime

    // Stage 1: adaptive quality ladder down to 0.58; Stage 2: shrink dimensions if still over budget.
    for (let scalePass = 0; scalePass < 4; scalePass += 1) {
      const canvas = drawScaled(bitmap, target, mime)
      if (!canvas) {
        return passOriginal(width, height)
      }
      let quality = 0.9
      let encoded: Blob | null = null
      for (;;) {
        encoded = await canvasToBlob(canvas, mime, quality)
        if (!encoded && mime === 'image/webp') {
          bestMime = hasAlpha ? 'image/png' : 'image/jpeg'
          const fallbackCanvas = drawScaled(bitmap, target, bestMime)
          encoded = fallbackCanvas ? await canvasToBlob(fallbackCanvas, bestMime, quality) : null
        }
        if (!encoded || encoded.size <= TARGET_BYTES || quality <= 0.58) {
          break
        }
        quality = Math.max(0.58, Math.round((quality - 0.08) * 100) / 100)
      }
      if (encoded && (!bestBlob || encoded.size < bestBlob.size)) {
        bestBlob = encoded
        bestTarget = target
      }
      if (encoded && encoded.size <= TARGET_BYTES) {
        break
      }
      if (mime === 'image/png' && scalePass >= 1) {
        break
      }
      const next = computeResizeStep(target.width, target.height, 0.8)
      if (next.width < 640 && next.height < 640) {
        break
      }
      target = next
    }

    if (!bestBlob) {
      return passOriginal(width, height)
    }

    const resized = bestTarget.width !== width || bestTarget.height !== height
    // Keep original when re-encoding made a standard-format, unresized image larger.
    if (!exotic && !resized && bestBlob.size >= blob.size) {
      return passOriginal(width, height)
    }

    const finalMime = bestBlob.type || bestMime
    const dataUrl = await toDataUrl(bestBlob, finalMime)
    return {
      dataUrl,
      width: bestTarget.width,
      height: bestTarget.height,
      originalWidth: width,
      originalHeight: height,
      originalBytes: blob.size,
      compressedBytes: bestBlob.size,
      mimeType: finalMime,
      compressed: true,
      ratio: blob.size > 0 ? Math.round((bestBlob.size / blob.size) * 1000) / 1000 : 1,
    }
  } catch (error) {
    if (!warned) {
      warned = true
      console.warn('image compression failed; sending original image', error)
    }
    return passOriginal(0, 0)
  } finally {
    bitmap?.close()
  }
}
