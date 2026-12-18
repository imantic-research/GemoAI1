export const MAX_SIDE = 2048
export const MAX_PIXELS = 4_200_000
export const SMALL_BYPASS_BYTES = 256 * 1024
export const TARGET_BYTES = 600 * 1024

export type ImageDims = { width: number; height: number }

export const imageDims = new Map<string, ImageDims>()

export const planDimensions = (width: number, height: number): ImageDims => {
  if (width <= 0 || height <= 0) {
    return { width, height }
  }
  const scale = Math.min(
    1,
    MAX_SIDE / width,
    MAX_SIDE / height,
    Math.sqrt(MAX_PIXELS / (width * height))
  )
  if (scale >= 1) {
    return { width, height }
  }
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export const needsCompression = (
  width: number,
  height: number,
  bytes: number,
  _mime: string
): boolean =>
  !(width <= MAX_SIDE && height <= MAX_SIDE && bytes <= SMALL_BYPASS_BYTES)

export const chooseMime = (hasAlpha: boolean, isPng: boolean, bytes = 0): string => {
  if (hasAlpha) {
    return 'image/webp'
  }
  if (isPng && bytes <= TARGET_BYTES) {
    return 'image/png'
  }
  return 'image/jpeg'
}

export const estimateImageTokens = (width: number, height: number): number =>
  Math.max(184, Math.round((width * height) / 3147))

const toDataUrl = (blob: Blob, mimeType: string) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('read file failed'))
    reader.readAsDataURL(mimeType ? new Blob([blob], { type: mimeType }) : blob)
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
    return canvas.convertToBlob({ type: mime, quality })
  }
  return new Promise((resolve) => {
    ;(canvas as HTMLCanvasElement).toBlob((blob) => resolve(blob), mime, quality)
  })
}

const detectAlpha = (bitmap: ImageBitmap): boolean => {
  const size = 32
  const canvas = makeCanvas(size, size)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return false
  }
  ctx.drawImage(bitmap, 0, 0, size, size)
  const data = ctx.getImageData(0, 0, size, size).data
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) {
      return true
    }
  }
  return false
}

let warned = false

export type CompressedImage = {
  dataUrl: string
  width: number
  height: number
}

export const compressForVision = async (
  blob: Blob,
  mimeType: string
): Promise<CompressedImage> => {
  const original = await toDataUrl(blob, mimeType)
  if (typeof createImageBitmap !== 'function') {
    return { dataUrl: original, width: 0, height: 0 }
  }
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    const width = bitmap.width
    const height = bitmap.height
    if (width <= 0 || height <= 0) {
      return { dataUrl: original, width: 0, height: 0 }
    }
    if (!needsCompression(width, height, blob.size, mimeType)) {
      return { dataUrl: original, width, height }
    }
    const target = planDimensions(width, height)
    const hasAlpha = detectAlpha(bitmap)
    const isPng = mimeType.toLowerCase().includes('png')
    const mime = chooseMime(hasAlpha, isPng, blob.size)
    let source: CanvasImageSource = bitmap
    let currentWidth = width
    let currentHeight = height
    while (
      Math.floor(currentWidth / 2) >= target.width &&
      Math.floor(currentHeight / 2) >= target.height
    ) {
      const nextWidth = Math.max(1, Math.floor(currentWidth / 2))
      const nextHeight = Math.max(1, Math.floor(currentHeight / 2))
      const step = makeCanvas(nextWidth, nextHeight)
      const stepCtx = step.getContext('2d')
      if (!stepCtx) {
        return { dataUrl: original, width, height }
      }
      stepCtx.drawImage(source, 0, 0, nextWidth, nextHeight)
      source = step
      currentWidth = nextWidth
      currentHeight = nextHeight
    }
    const out = makeCanvas(target.width, target.height)
    const outCtx = out.getContext('2d')
    if (!outCtx) {
      return { dataUrl: original, width, height }
    }
    if (mime === 'image/jpeg') {
      outCtx.fillStyle = '#ffffff'
      outCtx.fillRect(0, 0, target.width, target.height)
    }
    outCtx.drawImage(source, 0, 0, target.width, target.height)
    let quality = 0.92
    let encoded: Blob | null = null
    for (;;) {
      encoded = await canvasToBlob(out, mime, quality)
      if (!encoded || encoded.size <= TARGET_BYTES || quality <= 0.7) {
        break
      }
      quality = Math.max(0.7, Math.round((quality - 0.1) * 100) / 100)
    }
    if (!encoded) {
      return { dataUrl: original, width, height }
    }
    const dataUrl = await toDataUrl(encoded, mime)
    return { dataUrl, width: target.width, height: target.height }
  } catch (error) {
    if (!warned) {
      warned = true
      console.warn('image compression failed; sending original image', error)
    }
    return { dataUrl: original, width: 0, height: 0 }
  } finally {
    bitmap?.close()
  }
}
