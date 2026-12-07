import { zipSync, strToU8 } from 'fflate'

export type DeliveryFile = {
  name: string
  language: string
  code: string
  bytes: number
}

const EXT_BY_LANG: Record<string, string> = {
  typescript: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  jsx: 'jsx',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  md: 'md',
  markdown: 'md',
  python: 'py',
  py: 'py',
  rust: 'rs',
  go: 'go',
  java: 'java',
  kotlin: 'kt',
  swift: 'swift',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  'c#': 'cs',
  csharp: 'cs',
  php: 'php',
  ruby: 'rb',
  shell: 'sh',
  bash: 'sh',
  sh: 'sh',
  sql: 'sql',
  yaml: 'yml',
  yml: 'yml',
  toml: 'toml',
  xml: 'xml',
  svg: 'svg',
  vue: 'vue',
  svelte: 'svelte',
  dart: 'dart',
  lua: 'lua',
  r: 'r',
}

const parseInfostring = (info: string): { language: string; filename: string | null } => {
  const raw = info.trim()
  if (!raw) {
    return { language: '', filename: null }
  }
  const titleMatch = raw.match(/title=["']([^"']+)["']/i)
  if (titleMatch) {
    const language = raw.split(/\s+/)[0]?.toLowerCase() ?? ''
    return { language, filename: titleMatch[1] }
  }
  const tokens = raw.split(/\s+/)
  const language = tokens[0]?.toLowerCase() ?? ''
  const maybeFile = tokens[1]
  if (maybeFile && /[.\\/]/.test(maybeFile) && !maybeFile.includes('=')) {
    return { language, filename: maybeFile.replace(/^\.?\//, '') }
  }
  return { language, filename: null }
}

const FILENAME_LINE = /(?:^|\n)[ \t]*(?:#{1,4}\s+|(?:\*\*|__)?`?)([\w./@ -]+\.[a-zA-Z0-9]{1,8})`?(?:\*\*|__)?[ \t]*:?[ \t]*(?:\n|$)/g

const matchFilenameLine = (before: string): string | null => {
  let last: string | null = null
  FILENAME_LINE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FILENAME_LINE.exec(before)) !== null) {
    const name = match[1].trim()
    if (name.length > 80 || /\s{2,}/.test(name)) {
      continue
    }
    last = name
  }
  return last
}

export const extractDeliveryFiles = (markdown: string): DeliveryFile[] => {
  if (!markdown.includes('```')) {
    return []
  }
  const files = new Map<string, DeliveryFile>()
  const fence = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g
  let match: RegExpExecArray | null
  let index = 0
  while ((match = fence.exec(markdown)) !== null) {
    const info = match[1] ?? ''
    const code = (match[2] ?? '').replace(/\n$/, '')
    if (!code.trim()) {
      continue
    }
    if (info.trim().toLowerCase() === 'mermaid') {
      continue
    }
    const { language, filename } = parseInfostring(info)
    const name =
      filename ?? matchFilenameLine(markdown.slice(0, match.index)) ?? null
    const ext =
      name && name.includes('.')
        ? ''
        : (EXT_BY_LANG[language] ?? (language ? language.replace(/[^a-z0-9]/g, '') : 'txt'))
    const finalName =
      name ?? `snippet-${++index}.${ext || 'txt'}`
    files.set(finalName, {
      name: finalName,
      language: language || (finalName.split('.').pop() ?? ''),
      code,
      bytes: new TextEncoder().encode(code).length,
    })
  }
  return [...files.values()]
}

export const extractDeliveredFilesFromMessage = (
  blocks: { type: string; text?: string; isDelivery?: boolean }[]
): DeliveryFile[] => {
  const delivered = blocks.filter(
    (block) => block.type === 'text' && block.isDelivery === true && typeof block.text === 'string'
  )
  if (delivered.length === 0) {
    return []
  }
  const files = new Map<string, DeliveryFile>()
  for (const block of delivered) {
    for (const file of extractDeliveryFiles(block.text as string)) {
      files.set(file.name, file)
    }
  }
  return [...files.values()]
}

export const downloadFile = (file: DeliveryFile) => {
  const blob = new Blob([file.code], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export const downloadProjectZip = (files: DeliveryFile[], projectName: string) => {
  const entries: Record<string, Uint8Array> = {}
  for (const file of files) {
    entries[file.name] = strToU8(file.code)
  }
  const zipped = zipSync(entries, { level: 6 })
  const blob = new Blob([zipped as BlobPart], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  const safeName = (projectName || 'gemocode-project').replace(/[\\/:*?"<>|]/g, '-')
  link.download = `${safeName}.zip`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export const formatBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`
  }
  return `${bytes} B`
}

export const fileKind = (file: DeliveryFile): 'html' | 'svg' | 'code' | 'text' => {
  const lang = file.language.toLowerCase()
  const name = file.name.toLowerCase()
  if (lang === 'html' || lang === 'htm' || name.endsWith('.html') || name.endsWith('.htm')) {
    return 'html'
  }
  if (lang === 'svg' || name.endsWith('.svg')) {
    return 'svg'
  }
  if (lang === 'md' || lang === 'markdown' || name.endsWith('.md')) {
    return 'text'
  }
  return 'code'
}
