import { listWorkspaceTree, readWorkspaceEntry, type WorkspaceEntry } from './workspaceFsTools.js'

const FEATURE_DIMS = 256
const CHUNK_LINES = 60
const CHUNK_OVERLAP = 10
const MAX_INDEX_FILES = 40
const MAX_FILE_BYTES = 120_000
const MAX_INDEX_TOTAL_BYTES = 1_200_000
const INDEXABLE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'html', 'htm', 'css', 'scss', 'less', 'json', 'md',
  'py', 'rs', 'go', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'rb',
  'sh', 'sql', 'yml', 'yaml', 'toml', 'xml', 'svg', 'vue', 'svelte', 'txt',
])

const STOPWORDS = new Set([
  'the', 'and', 'for', 'you', 'your', 'with', 'this', 'that', 'from', 'have', 'was', 'are',
  'use', 'const', 'let', 'var', 'function', 'return', 'import', 'export', 'default',
  '的', '了', '是', '在', '我', '你', '和', '用', '这', '有', '不', '要',
])

export type CodeChunk = {
  file: string
  startLine: number
  endLine: number
  text: string
  vector: Float32Array
}

export type CodeIndex = {
  chunks: CodeChunk[]
  idf: Map<string, number>
  signature: string
}

export type CodeMatch = {
  file: string
  startLine: number
  endLine: number
  score: number
  snippet: string
}

const normalizeText = (text: string): string =>
  text.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim()

const hashToken = (token: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % FEATURE_DIMS
}

const featureTokens = (text: string): Map<string, number> => {
  const tokens = new Map<string, number>()
  const bump = (token: string, weight: number) => {
    tokens.set(token, (tokens.get(token) ?? 0) + weight)
  }
  for (const word of normalizeText(text).split(' ')) {
    if (word.length > 2 && !STOPWORDS.has(word)) {
      bump(`w:${word}`, 1)
      if (word.length >= 5 && /[^\p{ASCII}]/u.test(word)) {
        for (let i = 0; i + 3 <= word.length; i += 1) {
          bump(`t:${word.slice(i, i + 3)}`, 0.35)
        }
      }
      const parts = word.split(/(?=[A-Z])/).filter((part) => part.length > 2)
      if (parts.length > 1) {
        for (const part of parts) {
          bump(`w:${part.toLowerCase()}`, 0.5)
        }
      }
    }
  }
  return tokens
}

const toVector = (tokens: Map<string, number>, idf: Map<string, number>): Float32Array => {
  const vector = new Float32Array(FEATURE_DIMS)
  let norm = 0
  for (const [token, weight] of tokens) {
    const w = weight * (idf.get(token) ?? 1)
    vector[hashToken(token)] += w
    norm += w * w
  }
  if (norm > 0) {
    const inv = 1 / Math.sqrt(norm)
    for (let i = 0; i < FEATURE_DIMS; i += 1) {
      vector[i] *= inv
    }
  }
  return vector
}

const cosine = (a: Float32Array, b: Float32Array): number => {
  let dot = 0
  for (let i = 0; i < FEATURE_DIMS; i += 1) {
    dot += a[i] * b[i]
  }
  return dot
}

const buildIdf = (chunks: { text: string }[]): Map<string, number> => {
  const docFreq = new Map<string, number>()
  for (const chunk of chunks) {
    for (const token of featureTokens(chunk.text).keys()) {
      docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
    }
  }
  const idf = new Map<string, number>()
  const total = Math.max(1, chunks.length)
  for (const [token, freq] of docFreq) {
    idf.set(token, Math.log(1 + total / (1 + freq)))
  }
  return idf
}

type IndexCacheEntry = { index: CodeIndex; at: number }
const indexCache = new Map<string, IndexCacheEntry>()
const INDEX_TTL_MS = 30_000

const chunkFile = (name: string, content: string): CodeChunk[] => {
  const lines = content.split('\n')
  const chunks: CodeChunk[] = []
  for (let start = 0; start < lines.length; start += CHUNK_LINES - CHUNK_OVERLAP) {
    const slice = lines.slice(start, start + CHUNK_LINES)
    if (slice.length === 0) {
      break
    }
    const text = slice.join('\n')
    chunks.push({
      file: name,
      startLine: start + 1,
      endLine: start + slice.length,
      text,
      vector: new Float32Array(FEATURE_DIMS),
    })
    if (start + CHUNK_LINES >= lines.length) {
      break
    }
  }
  return chunks
}

const selectIndexableFiles = (files: WorkspaceEntry[]): WorkspaceEntry[] =>
  files
    .filter((file) => {
      const ext = file.path.split('.').pop()?.toLowerCase() ?? ''
      return INDEXABLE_EXT.has(ext) && file.bytes <= MAX_FILE_BYTES
    })
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .reduce<WorkspaceEntry[]>(
      (acc, file) => {
        const used = acc.reduce((sum, item) => sum + item.bytes, 0)
        if (acc.length < MAX_INDEX_FILES && used + file.bytes <= MAX_INDEX_TOTAL_BYTES) {
          acc.push(file)
        }
        return acc
      },
      []
    )

const listingSignature = async (sessionId: string): Promise<string> =>
  selectIndexableFiles(await listWorkspaceTree(sessionId))
    .map((file) => `${file.path}:${file.bytes}:${file.modifiedAt}`)
    .join('|')

export const buildCodeIndex = async (sessionId: string): Promise<CodeIndex> => {
  const cached = indexCache.get(sessionId)
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) {
    return cached.index
  }
  if (cached) {
    try {
      const current = await listingSignature(sessionId)
      if (current === cached.index.signature) {
        cached.at = Date.now()
        return cached.index
      }
    } catch {
    }
  }
  const files = await listWorkspaceTree(sessionId)
  const indexable = selectIndexableFiles(files)
  const chunks: CodeChunk[] = []
  for (const file of indexable) {
    const content = await readWorkspaceEntry(sessionId, file.path)
    if (content) {
      chunks.push(...chunkFile(file.path, content))
    }
  }
  const idf = buildIdf(chunks)
  for (const chunk of chunks) {
    chunk.vector = toVector(featureTokens(chunk.text), idf)
  }
  const signature = indexable.map((file) => `${file.path}:${file.bytes}:${file.modifiedAt}`).join('|')
  const index: CodeIndex = { chunks, idf, signature }
  indexCache.set(sessionId, { index, at: Date.now() })
  return index
}

export const invalidateCodeIndex = (sessionId?: string) => {
  if (sessionId) {
    indexCache.delete(sessionId)
  } else {
    indexCache.clear()
  }
}

const clipSnippet = (text: string): string => {
  const lines = text.split('\n')
  if (lines.length <= 14) {
    return text.slice(0, 900)
  }
  return `${lines.slice(0, 14).join('\n').slice(0, 900)}\n… (${lines.length - 14} more lines)`
}

export const searchCodeIndex = (index: CodeIndex, query: string, limit = 5): CodeMatch[] => {
  const queryVector = toVector(featureTokens(query), index.idf)
  const queryWords = new Set(
    normalizeText(query)
      .split(' ')
      .filter((word) => word.length > 2 && !STOPWORDS.has(word))
  )
  const matches: CodeMatch[] = []
  for (const chunk of index.chunks) {
    const semantic = cosine(queryVector, chunk.vector)
    const chunkWords = new Set(
      normalizeText(chunk.text)
        .split(' ')
        .filter((word) => word.length > 2)
    )
    let overlap = 0
    for (const word of queryWords) {
      if (chunkWords.has(word)) {
        overlap += 1
      }
    }
    const keyword = queryWords.size > 0 ? overlap / queryWords.size : 0
    const score = semantic * 0.6 + keyword * 0.4
    if (score >= 0.04) {
      matches.push({
        file: chunk.file,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        score,
        snippet: clipSnippet(chunk.text),
      })
    }
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit)
}

export const searchFilesSnapshot = (
  files: { name: string; content: string }[],
  query: string,
  limit = 5
): CodeMatch[] => {
  const indexable = files
    .filter((file) => {
      const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
      return INDEXABLE_EXT.has(ext) && file.content.length <= MAX_FILE_BYTES
    })
    .slice(0, MAX_INDEX_FILES)
  const chunks: CodeChunk[] = []
  for (const file of indexable) {
    chunks.push(...chunkFile(file.name, file.content))
  }
  if (chunks.length === 0) {
    return []
  }
  const idf = buildIdf(chunks)
  for (const chunk of chunks) {
    chunk.vector = toVector(featureTokens(chunk.text), idf)
  }
  return searchCodeIndex({ chunks, idf, signature: 'snapshot' }, query, limit)
}

export const buildSemanticContextPrompt = async (
  sessionId: string,
  question: string
): Promise<string | null> => {
  if (question.trim().length < 10) {
    return null
  }
  try {
    const index = await buildCodeIndex(sessionId)
    if (index.chunks.length < 2) {
      return null
    }
    const matches = searchCodeIndex(index, question, 3).filter((match) => match.score >= 0.08)
    if (matches.length === 0) {
      return null
    }
    const blocks = matches.map(
      (match, position) =>
        `[${position + 1}] ${match.file} (lines ${match.startLine}-${match.endLine}, semantic relevance ${match.score.toFixed(2)}):\n${match.snippet}`
    )
    return [
      'RELATED PROJECT FILES (semantic matches for the current request, retrieved automatically from the workspace):',
      ...blocks,
      'Use these excerpts to stay consistent with existing code. Read the full file with read_project_file before editing it.',
    ].join('\n\n')
  } catch {
    return null
  }
}
