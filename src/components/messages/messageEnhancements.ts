/**
 * Pure, dependency-free helpers for chat ergonomics & Google AI 2026 polish:
 * - Turn Scrubber extraction (#13)
 * - Auto-fold thresholds for long user messages (#17)
 * - Huge-paste → attachment detection & file creation (#20)
 * - Live queued send draft preview formatting (#22)
 */

export const TURN_SCRUBBER_MIN = 3
export const TURN_PREVIEW_MAX_CHARS = 68

export const LONG_USER_MSG_LINES = 12
export const LONG_USER_MSG_CHARS = 720

export const PASTE_TO_FILE_LINES = 150
export const PASTE_TO_FILE_CHARS = 12_000

export type TurnMarker = {
  id: string
  index: number
  label: string
}

const collapseWhitespace = (input: string): string =>
  input.replace(/\s+/g, ' ').trim()

export const truncateLabel = (input: string, max = TURN_PREVIEW_MAX_CHARS): string => {
  const clean = collapseWhitespace(input)
  if (clean.length <= max) {
    return clean
  }
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export const extractUserTurns = (
  messages: ReadonlyArray<{ id: string; role: string; content?: string; files?: ReadonlyArray<{ name?: string }> }>
): TurnMarker[] => {
  const turns: TurnMarker[] = []
  let index = 0
  for (const message of messages) {
    if (message.role !== 'user') {
      continue
    }
    index += 1
    const raw = (message.content ?? '').trim()
    const fileLabel = message.files && message.files.length > 0
      ? message.files.length === 1
        ? message.files[0]?.name || 'Attachment'
        : `${message.files.length} attachments`
      : ''
    const label = truncateLabel(raw || fileLabel || `Turn ${index}`)
    turns.push({ id: message.id, index, label })
  }
  return turns
}

export const countLines = (text: string): number => {
  if (!text) {
    return 0
  }
  let count = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      count += 1
    }
  }
  return count
}

export const shouldFoldUserMessage = (content: string): boolean => {
  if (!content) {
    return false
  }
  if (content.length >= LONG_USER_MSG_CHARS) {
    return true
  }
  return countLines(content) >= LONG_USER_MSG_LINES
}

export const shouldConvertPasteToFile = (text: string): boolean => {
  if (!text) {
    return false
  }
  if (text.length >= PASTE_TO_FILE_CHARS) {
    return true
  }
  return countLines(text) >= PASTE_TO_FILE_LINES
}

export const detectPastedFileMeta = (text: string): { ext: string; mime: string } => {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed)
      return { ext: 'json', mime: 'application/json' }
    } catch {
      // fall through
    }
  }
  if (/^(<!doctype\s+html|<html[\s>])/i.test(trimmed)) {
    return { ext: 'html', mime: 'text/html' }
  }
  if (/^(def\s+\w+\(|class\s+\w+[:(]|from\s+\w+\s+import\s+|import\s+\w+\s*$)/m.test(trimmed)) {
    return { ext: 'py', mime: 'text/x-python' }
  }
  if (/\b(interface\s+\w+|type\s+\w+\s*=|:\s*(string|number|boolean|unknown)\b)/.test(trimmed)) {
    return { ext: 'ts', mime: 'text/plain' }
  }
  if (/^(import\s+.+\s+from\s+|export\s+(default|const|function|class)\b|const\s+\w+\s*=)/m.test(trimmed)) {
    return { ext: 'js', mime: 'text/javascript' }
  }
  if (/^#{1,6}\s+\S/m.test(trimmed) && /\n\n/.test(trimmed)) {
    return { ext: 'md', mime: 'text/markdown' }
  }
  return { ext: 'txt', mime: 'text/plain' }
}

export const createPastedTextFile = (text: string, now = Date.now()): { file: File; name: string; lines: number } => {
  const { ext, mime } = detectPastedFileMeta(text)
  const stamp = new Date(now).toISOString().slice(11, 19).replace(/:/g, '-')
  const name = `pasted-${stamp}.${ext}`
  const file = new File([text], name, { type: mime, lastModified: now })
  return { file, name, lines: countLines(text) }
}

export const previewQueuedDraft = (text: string, fileCount: number, max = 72): string => {
  const clean = collapseWhitespace(text)
  if (clean && fileCount > 0) {
    return truncateLabel(`${clean} · +${fileCount}`, max)
  }
  if (clean) {
    return truncateLabel(clean, max)
  }
  if (fileCount === 1) {
    return '1 attachment'
  }
  if (fileCount > 1) {
    return `${fileCount} attachments`
  }
  return ''
}
