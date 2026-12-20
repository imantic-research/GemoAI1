import { create } from 'zustand'

export type FilePreviewSource = {
  name: string
  size?: number
  mime?: string
  file?: File
  blobUrl?: string
  text?: string
  language?: string
}

type FilePreviewState = {
  source: FilePreviewSource | null
}

export const useFilePreview = create<FilePreviewState>(() => ({ source: null }))

export const openFilePreview = (source: FilePreviewSource) =>
  useFilePreview.setState({ source })

export const closeFilePreview = () => useFilePreview.setState({ source: null })

const IMAGE_EXT = /\.(png|apng|jpe?g|jfif|pjpeg|gif|webp|avif|bmp|dib|ico|tiff?|svgz)$/i
const SVG_EXT = /\.svg$/i
const PDF_EXT = /\.pdf$/i
const MODEL3D_EXT = /\.(glb|gltf|obj|stl)$/i

const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|ecmascript|x-yaml|x-sh|toml\+json))/i
const TEXT_EXT =
 /\.(txt|md|markdown|json|jsonc|csv|tsv|log|yml|yaml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rb|rs|go|java|kt|kts|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|lua|dart|vue|svelte|r|m|gradle|properties|gitignore|dockerfile)$/i

export type PreviewKind = 'image' | 'svg' | 'pdf' | 'html' | 'markdown' | 'code' | 'text' | 'model3d' | 'unsupported'

export const detectPreviewKind = (name: string, mime?: string): PreviewKind => {
  const lower = name.toLowerCase()
  if (MODEL3D_EXT.test(lower)) {
    return 'model3d'
  }
  if (SVG_EXT.test(lower)) {
    return 'svg'
  }
  if (PDF_EXT.test(lower) || mime === 'application/pdf') {
    return 'pdf'
  }
  if (/\.(html?|htm)$/.test(lower)) {
    return 'html'
  }
  if (/\.(md|markdown)$/.test(lower)) {
    return 'markdown'
  }
  if (IMAGE_EXT.test(lower) || (mime ?? '').startsWith('image/')) {
    return 'image'
  }
  if ((mime && TEXT_MIME.test(mime)) || TEXT_EXT.test(lower)) {
    if (/\.(txt|log|ini|cfg|conf|env|properties)$/i.test(lower)) {
      return 'text'
    }
    return 'code'
  }
  if (mime?.startsWith('text/')) {
    return 'text'
  }
  return 'unsupported'
}

export const PREVIEW_TEXT_LIMIT = 2_000_000

export const PREVIEW_MODEL_LIMIT = 64 * 1024 * 1024

/* v2.18 — one preview surface: the file preview modal (HTML/SVG/Markdown/code).
   The side artifacts panel and the live web-project panel are removed. */
export const openFileView = async (source: FilePreviewSource & { entry?: string }): Promise<void> => {
  openFilePreview(source)
}
