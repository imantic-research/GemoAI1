/**
 * Semantic Code Index（v9.7.2 · 项目文件语义检索）：
 * 把记忆系统的 256 维哈希向量机制（词 + 词内 trigram + IDF + 余弦，零依赖）
 * 应用到工作区代码文件上 —— 智能体按「意思」找代码，而不只是关键字匹配。
 *
 * - buildCodeIndex：工作区文本文件 → 按行切块（60 行 / 10 行重叠）→ 每块一个向量；
 * - searchCodeIndex：查询 → 语义 + 关键词融合评分 → top-k（文件 + 行号范围 + 片段）；
 * - 工具层 semantic_search 走这里；引擎层每轮自动注入相关文件块（buildSemanticContextPrompt）。
 *
 * 索引为内存态（按 sessionId 缓存 + 文件集签名失效），重建成本极低（数百 KB 文本）。
 */

import { listWorkspaceTree, readWorkspaceEntry, type WorkspaceEntry } from './workspaceFsTools.js'

const FEATURE_DIMS = 256
const CHUNK_LINES = 60
const CHUNK_OVERLAP = 10
const MAX_INDEX_FILES = 40
const MAX_FILE_BYTES = 120_000
/** v1.1.0：索引总字节预算 —— 候选超过件数上限时按「新近优先」装满预算为止，
 *  旧实现按目录罗列序硬切 40 件（100 文件的工作区里后 60 个对语义检索不可见）。 */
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

// ---------- 向量机制（与 memory/store.ts 同族实现，独立副本避免互相牵连） ----------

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
      // 中英阿之外的形态变化兜底：词内 trigram 通道（对代码标识符 camelCase 同样有效）
      if (word.length >= 5 && /[^\p{ASCII}]/u.test(word)) {
        for (let i = 0; i + 3 <= word.length; i += 1) {
          bump(`t:${word.slice(i, i + 3)}`, 0.35)
        }
      }
      // 代码标识符切分：myCoolFunction → my + cool + function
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

// ---------- 索引构建与缓存 ----------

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

/** 可索引候选的单一选取口径（v1.1.0 修复）：扩展名/单文件字节过滤 → 新近优先 →
 *  件数 + 总字节预算。旧实现把它只写进 listingSignature —— 实际建索引路径仍按目录序
 *  硬切 40 件（广告里的「100 文件工作区后 60 个不可见」问题原样存在），且两条路径的
 *  选取不一致导致签名与实际索引集几乎永不相同（签名感知缓存从未命中 —— 每 30s
 *  全量重建的回归正是 v1.0.9 声称已修的）。现在一份选取函数两处共用。 */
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

/** 工作区文件清单的轻量签名（只列目录，不读内容 —— 用于缓存新鲜度判定） */
const listingSignature = async (sessionId: string): Promise<string> =>
  selectIndexableFiles(await listWorkspaceTree(sessionId))
    .map((file) => `${file.path}:${file.bytes}:${file.modifiedAt}`)
    .join('|')

/** 工作区 → 语义索引（文本文件全量切块；含缓存与签名）。
 *  v1.0.9 签名感知缓存：旧实 6 秒 TTL 一到就全量重建（最多 40 文件 × 120KB 读取 +
 *  全部分块向量化），即使工作区一个字都没变 —— 智能体任务里每轮注入语义上下文都要
 *  白付一次重建。现在过期后先取轻量目录签名（零内容读取），未变则直接续用缓存；
 *  只有签名变化才真正重建。 */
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
      // 目录不可用时照旧全量重建（内部自带兜底）
    }
  }
  // v1.1.0 修复：与 tools.ts 的 read_project_file / list_project_files 同一嵌套层
  // （旧扁平 list 不递归、旧扁平 read 只认扁平名 —— edit_file 写过 src/… 的文件对
  // 语义检索完全不可见，semantic_search 对磁盘上真实存在的文件报“无匹配”）。
  // listWorkspaceTree 递归含子目录；旧扁平文件就在会话根目录下，天然仍在树里。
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
  // v1.1.0 修复：签名与 listingSignature 同一选取、同一字段口径（path/bytes/modifiedAt）
  // —— 旧签名按目录序构建而 listingSignature 按新近序，两者几乎永不相等，缓存
  // 有效性检查形同虚设（每 TTL 全量重建）。现在同一函数产出，未变即命中。
  const signature = indexable.map((file) => `${file.path}:${file.bytes}:${file.modifiedAt}`).join('|')
  const index: CodeIndex = { chunks, idf, signature }
  indexCache.set(sessionId, { index, at: Date.now() })
  return index
}

/** 手动让某会话索引失效（文件写入工具调用后触发，保证下一轮新鲜） */
export const invalidateCodeIndex = (sessionId?: string) => {
  if (sessionId) {
    indexCache.delete(sessionId)
  } else {
    indexCache.clear()
  }
}

// ---------- 检索 ----------

const clipSnippet = (text: string): string => {
  const lines = text.split('\n')
  if (lines.length <= 14) {
    return text.slice(0, 900)
  }
  return `${lines.slice(0, 14).join('\n').slice(0, 900)}\n… (${lines.length - 14} more lines)`
}

/** 语义检索：余弦 + 关键词重合融合，top-k 文件块 */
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

/** 无工作区时的快照检索：交付文件数组 → 即席建块 → 检索（同一评分口径） */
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

/**
 * 每轮自动注入的相关项目文件块（引擎调用）：问题 → top-3 块 → 紧凑上下文。
 * 文件不足 2 个、或无相关命中时返回 null（不注入噪音）。
 */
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
