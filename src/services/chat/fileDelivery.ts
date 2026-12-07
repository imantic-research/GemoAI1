/**
 * 文件交付（Claude Code 风格）：从助手回复的 Markdown 中识别带文件名的代码块，
 * 支持逐个下载、打包 ZIP（fflate）、HTML/SVG 预览。全部为真实文件操作，不产生假链接。
 */

import { zipSync, strToU8 } from 'fflate'

export type DeliveryFile = {
  /** 文件名（来自代码围栏信息串或上文行） */
  name: string
  /** 语言（来自围栏信息串） */
  language: string
  code: string
  /** 字节大小（UTF-8） */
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

/** 从围栏信息串提取语言与文件名：```tsx src/app.tsx / title="app.tsx" */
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
  // 第二个 token 若形如路径/文件名则作为文件名
  const maybeFile = tokens[1]
  if (maybeFile && /[.\\/]/.test(maybeFile) && !maybeFile.includes('=')) {
    return { language, filename: maybeFile.replace(/^\.?\//, '') }
  }
  return { language, filename: null }
}

/** 上文行是否是文件名标注：**`index.html`** / `index.html`: / ### index.html / File: index.html；返回最后一个匹配 */
const FILENAME_LINE = /(?:^|\n)[ \t]*(?:#{1,4}\s+|(?:\*\*|__)?`?)([\w./@ -]+\.[a-zA-Z0-9]{1,8})`?(?:\*\*|__)?[ \t]*:?[ \t]*(?:\n|$)/g

const matchFilenameLine = (before: string): string | null => {
  let last: string | null = null
  FILENAME_LINE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FILENAME_LINE.exec(before)) !== null) {
    const name = match[1].trim()
    // 排除句子里的普通单词（如 "e.g."）与过长文本
    if (name.length > 80 || /\s{2,}/.test(name)) {
      continue
    }
    last = name
  }
  return last
}

/** 解析 Markdown 中的代码块并识别文件名；同一名字去重（保留最后一个）。
 *  Mermaid 图表块不算交付文件（它是画在聊天里的图形，不是产物）。 */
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
    // 图表代码块（mermaid）不进入文件交付面板
    if (info.trim().toLowerCase() === 'mermaid') {
      continue
    }
    const { language, filename } = parseInfostring(info)
    // 没有文件名时看围栏前的最后一行是否是文件名标注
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

/**
 * 从消息内容块里提取「真实交付」的文件（仅 isDelivery 标记块：write_file / web_download 产物）。
 * 普通聊天里的代码块永远不会自动变成文件卡片 —— 只有智能体真正通过工具交付的才算。
 */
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

/** 触发浏览器下载单个文件 */
export const downloadFile = (file: DeliveryFile) => {
  const blob = new Blob([file.code], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  // v1.1.0：Safari 在同步 revoke 下会中断下载导航 —— 延迟回收对象 URL
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** 打包为 ZIP 并下载（fflate，真实压缩） */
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
  // v1.1.0：Safari 在同步 revoke 下会中断下载导航 —— 延迟回收对象 URL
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

/** 文件语言对应的展示类型 */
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
