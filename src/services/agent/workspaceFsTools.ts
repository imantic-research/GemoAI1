/**
 * Workspace FS Tools（v9.7.0 · 真实路径式工作区文件系统）：
 * 在 workspaceFs（OPFS）之上提供嵌套目录 + 完整文件操作（编辑 / 删除 / 移动 /
 * 复制 / 建目录 / 元数据 / 内容检索 / 遍历），供扩展工具（edit_file / delete_file /
 * move_file / copy_file / create_directory / file_metadata / search_files /
 * code_analysis / apply_patch）使用。
 *
 * 安全（用户规格）：
 * - 所有路径先过 sanitizeWorkspacePath：去掉前导 /、拒绝 ".."、"."、空段、
 *   反斜杠与控制字符 —— Path Traversal 一律被拒（返回错误而不是静默改写）；
 * - 每会话独立目录（与既有 workspaceFs 相同边界）；体积 / 数量限额沿旧层。
 *
 * 兼容：旧层把 "src/app.tsx" 扁平化成 "src__app.tsx"。本层读写嵌套真实路径，
 * 读取时回落旧扁平名（既有会话数据不丢），写入嵌套路径时顺手清掉旧扁平残留。
 */

import { WORKSPACE_LIMITS } from './workspaceFs.js'

const ROOT_DIR = 'gemocode-workspaces'

let rootHandle: FileSystemDirectoryHandle | null = null
let rootFailed = false

const getRoot = async (): Promise<FileSystemDirectoryHandle | null> => {
  if (rootHandle) {
    return rootHandle
  }
  if (rootFailed || typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    return null
  }
  try {
    rootHandle = await navigator.storage.getDirectory()
    return rootHandle
  } catch {
    rootFailed = true
    return null
  }
}

const sessionRoot = async (sessionId: string): Promise<FileSystemDirectoryHandle | null> => {
  const root = await getRoot()
  if (!root) {
    return null
  }
  try {
    const workspaces = await root.getDirectoryHandle(ROOT_DIR, { create: true })
    return await workspaces.getDirectoryHandle(sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120), { create: true })
  } catch {
    return null
  }
}

/** v1.14.0：会话根目录句柄（workspaceImport.ts 的 ZIP 导入用同一安全边界 ——
 *  同一 OPFS 根、同一会话目录名清洗规则，绝不另开一套路径世界） */
export { sessionRoot }

/** v1.14.0：会话删除时递归清掉该会话的整个 OPFS 工作区目录 ——
 *  旧实现只删 IndexedDB 会话记录：write_file 写过的文件、ZIP 导入的项目
 *  （单个会话现在可达 256MB 预算）永久滞留为孤儿目录。删除即真删。 */
export const deleteWorkspaceSession = async (sessionId: string): Promise<boolean> => {
  const root = await getRoot()
  if (!root) {
    return false
  }
  try {
    const workspaces = await root.getDirectoryHandle(ROOT_DIR)
    await workspaces.removeEntry(
      sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
      { recursive: true }
    )
    return true
  } catch {
    // 目录不存在 = 已清理；其它错误按不可用处理，不阻塞会话删除主流程
    return false
  }
}

// ---------- 路径安全 ----------

export type SanitizedPath = { ok: true; segments: string[]; clean: string } | { ok: false; error: string }

/** 清洗相对路径：拒绝遍历（..）、绝对路径、反斜杠、控制字符、空段与过长段 */
export const sanitizeWorkspacePath = (raw: string): SanitizedPath => {
  const input = (raw ?? '').toString()
  if (!input.trim()) {
    return { ok: false, error: 'path is empty' }
  }
  // v1.18.4.1 (P0 أمني): المسار المطلق يُرفض صراحةً — قديمًا كان split(/[\\/]+)/)
  // يسقط الجزء الفارغ فيتحول '/etc/passwd' إلى 'etc/passwd' داخل الجذر بلا إنذار
  // (إعادة تفسير صامتة لمسار خارجي إلى ملف داخل مساحة العمل). الرفض الصريح أصدق
  // للنموذج وللمستخدم: أدوات مساحة العمل تعمل بمسارات نسبية فقط.
  if (/^[\\/]/.test(input)) {
    return { ok: false, error: 'absolute paths are not allowed — workspace tools accept relative paths only' }
  }
  const hasControlChar = Array.from(input).some((ch) => {
    const code = ch.charCodeAt(0)
    return (code < 0x20) || code === 0x7f
  })
  if (hasControlChar) {
    return { ok: false, error: 'path contains control characters' }
  }
  const parts = input.split(/[\\/]+/).filter((part) => part.length > 0)
  const segments: string[] = []
  for (const part of parts) {
    if (part === '.') {
      continue
    }
    if (part === '..') {
      return { ok: false, error: 'path traversal ("..") is not allowed' }
    }
    if (part.length > 120) {
      return { ok: false, error: `path segment too long (max 120 chars): "${part.slice(0, 24)}…"` }
    }
    segments.push(part)
  }
  if (segments.length === 0) {
    return { ok: false, error: 'path resolves to nothing' }
  }
  // v1.14.0：12 → 24 —— ZIP 导入允许 24 级真实项目嵌套（node_modules）后，
  // 读 / 编辑工具必须用同一深度口径，否则「导入了却读不了」是分裂的两个世界。
  if (segments.length > 24) {
    return { ok: false, error: 'path too deep (max 24 levels)' }
  }
  return { ok: true, segments, clean: segments.join('/') }
}

/** 旧层扁平名（读写回落用） */
const legacyFlatName = (segments: string[]) => segments.join('__')

// ---------- v1.18.2：可用性与缺失的诚实区分 ----------
//
// Phase 2 要求：区分「文件不存在」与「存储不可用 / 权限失败」。
// 旧实现 listWorkspaceTree 对两者都返回 [] —— 调用方只能把「OPFS 不可用」
// 报成「工作区为空 / 文件不存在」（误导性错误归因）。本谓词是唯一真源：
// OPFS 入口拿不到根句柄 = 存储不可用（浏览器隐私模式 / 存储被禁用 / 配额封禁）。

/** 工作区存储是否可用（OPFS 根可打开；不可用 = 读写一律拒绝的运行时边界） */
export const isWorkspaceAvailable = async (): Promise<boolean> => {
  const root = await getRoot()
  return root !== null
}

// ---------- 句柄解析 ----------

type Resolved =
  | { ok: true; parent: FileSystemDirectoryHandle; name: string }
  | { ok: false; error: string }

const resolveParent = async (
  sessionId: string,
  segments: string[],
  options?: { createParents?: boolean }
): Promise<Resolved> => {
  const root = await sessionRoot(sessionId)
  if (!root) {
    return { ok: false, error: 'workspace unavailable (OPFS not accessible)' }
  }
  // v1.1.0 根因修复：旧实现读路径也用 { create: true } 打开父目录 ——
  // readWorkspaceEntry / statWorkspaceEntry / deleteWorkspaceEntry 对不存在的
  // 嵌套路径会静默创建整串目录（垃圾目录累积 + 「目录存在」的假象）。
  // 现在目录创建只发生在写入路径（write / mkdir / move / copy 目标）。
  const create = options?.createParents === true
  let dir = root
  for (const segment of segments.slice(0, -1)) {
    try {
      dir = await dir.getDirectoryHandle(segment, { create })
    } catch {
      return { ok: false, error: `cannot open directory "${segment}"` }
    }
  }
  return { ok: true, parent: dir, name: segments[segments.length - 1] }
}

const fileText = async (handle: FileSystemFileHandle): Promise<string> => {
  const file = await handle.getFile()
  return file.text()
}

// ---------- 读 / 写（二进制安全 + 旧名回落） ----------

export type WorkspaceEntry = {
  path: string
  bytes: number
  modifiedAt: number
}

/** 读取文件（文本）；不存在时回落旧扁平名 —— 都没有返回 null */
export const readWorkspaceEntry = async (sessionId: string, path: string): Promise<string | null> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return null
  }
  const resolved = await resolveParent(sessionId, clean.segments)
  if (!resolved.ok) {
    return null
  }
  try {
    return await fileText(await resolved.parent.getFileHandle(resolved.name))
  } catch {
    /* 试旧扁平名 */
  }
  if (clean.segments.length > 1) {
    try {
      const root = await sessionRoot(sessionId)
      if (root) {
        return await fileText(await root.getFileHandle(legacyFlatName(clean.segments)))
      }
    } catch {
      /* 旧名也不存在 */
    }
  }
  return null
}

/** 读取文件（二进制） */
export const readWorkspaceEntryBytes = async (sessionId: string, path: string): Promise<Uint8Array | null> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return null
  }
  const resolved = await resolveParent(sessionId, clean.segments)
  if (!resolved.ok) {
    return null
  }
  try {
    const file = await (await resolved.parent.getFileHandle(resolved.name)).getFile()
    return new Uint8Array(await file.arrayBuffer())
  } catch {
    return null
  }
}

export type WriteResult = { ok: true; bytes: number; migrated: boolean } | { ok: false; error: string }

/** 写入文件（文本）；嵌套路径落盘 + 清理旧扁平残留（迁移） */
export const writeWorkspaceEntry = async (
  sessionId: string,
  path: string,
  content: string
): Promise<WriteResult> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return { ok: false, error: clean.error }
  }
  const bytes = new TextEncoder().encode(content).byteLength
  if (bytes > WORKSPACE_LIMITS.maxFileBytes) {
    return { ok: false, error: `file exceeds the ${Math.round(WORKSPACE_LIMITS.maxFileBytes / 1000)}KB workspace limit` }
  }
  const resolved = await resolveParent(sessionId, clean.segments, { createParents: true })
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  try {
    const handle = await resolved.parent.getFileHandle(resolved.name, { create: true })
    const writable = await (handle as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable()
    await writable.write(content)
    await writable.close()
  } catch {
    return { ok: false, error: 'write failed' }
  }
  // 迁移：删掉旧扁平名残留（写成功才删，失败不追究）
  let migrated = false
  if (clean.segments.length > 1) {
    try {
      const root = await sessionRoot(sessionId)
      if (root) {
        await root.removeEntry(legacyFlatName(clean.segments))
        migrated = true
      }
    } catch {
      /* 无旧残留 */
    }
  }
  return { ok: true, bytes, migrated }
}

/** 写入二进制文件（gif_export 等） */
export const writeWorkspaceEntryBytes = async (
  sessionId: string,
  path: string,
  bytes: Uint8Array
): Promise<WriteResult> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return { ok: false, error: clean.error }
  }
  if (bytes.byteLength > WORKSPACE_LIMITS.maxFileBytes) {
    return { ok: false, error: `file exceeds the ${Math.round(WORKSPACE_LIMITS.maxFileBytes / 1000)}KB workspace limit` }
  }
  const resolved = await resolveParent(sessionId, clean.segments, { createParents: true })
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  try {
    const handle = await resolved.parent.getFileHandle(resolved.name, { create: true })
    const writable = await (handle as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable()
    await writable.write(bytes as BlobPart)
    await writable.close()
  } catch {
    return { ok: false, error: 'write failed' }
  }
  return { ok: true, bytes: bytes.byteLength, migrated: false }
}

// ---------- 删除 / 移动 / 复制 / 建目录 ----------

export type SimpleResult = { ok: boolean; error?: string }

export const deleteWorkspaceEntry = async (sessionId: string, path: string): Promise<SimpleResult> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return { ok: false, error: clean.error }
  }
  const resolved = await resolveParent(sessionId, clean.segments)
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  try {
    await resolved.parent.removeEntry(resolved.name, { recursive: true })
    return { ok: true }
  } catch {
    /* 旧扁平名回落 */
    if (clean.segments.length > 1) {
      try {
        const root = await sessionRoot(sessionId)
        if (root) {
          await root.removeEntry(legacyFlatName(clean.segments))
          return { ok: true }
        }
      } catch {
        /* 真不存在 */
      }
    }
    return { ok: false, error: 'not found' }
  }
}

/** 内部：复制（文件或目录递归；二进制安全） */
const copyEntry = async (from: FileSystemHandle, toDir: FileSystemDirectoryHandle, name: string): Promise<void> => {
  if (from.kind === 'file') {
    const file = await (from as FileSystemFileHandle).getFile()
    const dest = await toDir.getFileHandle(name, { create: true })
    const writable = await (dest as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable()
    await writable.write(file)
    await writable.close()
    return
  }
  const srcDir = from as FileSystemDirectoryHandle
  const destDir = await toDir.getDirectoryHandle(name, { create: true })
  for await (const [childName, child] of srcDir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    await copyEntry(child, destDir, childName)
  }
}

const getHandleAt = async (
  sessionId: string,
  segments: string[]
): Promise<FileSystemHandle | null> => {
  const root = await sessionRoot(sessionId)
  if (!root) {
    return null
  }
  let dir: FileSystemDirectoryHandle = root
  for (let i = 0; i < segments.length - 1; i += 1) {
    try {
      dir = await dir.getDirectoryHandle(segments[i])
    } catch {
      // v1.1.0：目录段打不开时试旧扁平名（旧版 write_file 写的 src__app.tsx）——
      // move / copy / file_metadata 对旧会话文件不再报「不存在」（与
      // readWorkspaceEntry 的旧名回落同一口径）。
      if (segments.length > 1) {
        try {
          return await root.getFileHandle(legacyFlatName(segments))
        } catch {
          /* 旧名也不存在 */
        }
      }
      return null
    }
  }
  const last = segments[segments.length - 1]
  try {
    return await dir.getFileHandle(last)
  } catch {
    /* 不是文件 → 试目录 */
  }
  try {
    return await dir.getDirectoryHandle(last)
  } catch {
    if (segments.length > 1) {
      try {
        return await root.getFileHandle(legacyFlatName(segments))
      } catch {
        /* 旧名也不存在 */
      }
    }
    return null
  }
}

/** 移动 / 重命名（copy + delete；二进制安全，目录递归） */
export const moveWorkspaceEntry = async (sessionId: string, from: string, to: string): Promise<SimpleResult> => {
  const fromClean = sanitizeWorkspacePath(from)
  const toClean = sanitizeWorkspacePath(to)
  if (!fromClean.ok) {
    return { ok: false, error: fromClean.error }
  }
  if (!toClean.ok) {
    return { ok: false, error: toClean.error }
  }
  if (fromClean.clean === toClean.clean) {
    return { ok: false, error: 'source and destination are the same' }
  }
  // v1.1.0：把目录移进它自己的子路径 = 无限自拷贝（copyEntry 边遍历边往源里写）。
  // 拒绝「目标是源路径的后代」这一类调用。
  if (toClean.clean.startsWith(`${fromClean.clean}/`)) {
    return { ok: false, error: 'cannot move a directory inside itself' }
  }
  const source = await getHandleAt(sessionId, fromClean.segments)
  if (!source) {
    return { ok: false, error: `"${from}" not found` }
  }
  const dest = await resolveParent(sessionId, toClean.segments, { createParents: true })
  if (!dest.ok) {
    return { ok: false, error: dest.error }
  }
  // v1.1.0：目标已存在时如实拒绝（move 静默覆盖 = 未声明的破坏性行为）。
  try {
    await dest.parent.getFileHandle(dest.name)
    return { ok: false, error: `"${to}" already exists` }
  } catch {
    /* 目标不存在 —— 继续 */
  }
  try {
    await copyEntry(source, dest.parent, dest.name)
    await deleteWorkspaceEntry(sessionId, from)
    return { ok: true }
  } catch {
    return { ok: false, error: 'move failed' }
  }
}

/** 复制（源必须存在；目标若存在则覆盖） */
export const copyWorkspaceEntry = async (sessionId: string, from: string, to: string): Promise<SimpleResult> => {
  const fromClean = sanitizeWorkspacePath(from)
  const toClean = sanitizeWorkspacePath(to)
  if (!fromClean.ok) {
    return { ok: false, error: fromClean.error }
  }
  if (!toClean.ok) {
    return { ok: false, error: toClean.error }
  }
  const source = await getHandleAt(sessionId, fromClean.segments)
  if (!source) {
    return { ok: false, error: `"${from}" not found` }
  }
  const dest = await resolveParent(sessionId, toClean.segments, { createParents: true })
  if (!dest.ok) {
    return { ok: false, error: dest.error }
  }
  try {
    await copyEntry(source, dest.parent, dest.name)
    return { ok: true }
  } catch {
    return { ok: false, error: 'copy failed' }
  }
}

/** 建目录（真实 OPFS 目录 + .gitkeep 占位使其在文件列表可见 —— 惯例非伪造） */
export const createWorkspaceDirectory = async (sessionId: string, path: string): Promise<SimpleResult> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return { ok: false, error: clean.error }
  }
  const resolved = await resolveParent(sessionId, [...clean.segments, '.gitkeep'], { createParents: true })
  if (!resolved.ok) {
    return { ok: false, error: resolved.error }
  }
  try {
    const handle = await resolved.parent.getFileHandle(resolved.name, { create: true })
    const writable = await (handle as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable()
    await writable.write('')
    await writable.close()
    return { ok: true }
  } catch {
    return { ok: false, error: 'mkdir failed' }
  }
}

// ---------- 元数据 / 遍历 / 检索 ----------

export type EntryStat = {
  path: string
  kind: 'file' | 'directory'
  bytes?: number
  modifiedAt?: number
  childCount?: number
}

export const statWorkspaceEntry = async (sessionId: string, path: string): Promise<EntryStat | null> => {
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return null
  }
  const handle = await getHandleAt(sessionId, clean.segments)
  if (!handle) {
    return null
  }
  if (handle.kind === 'file') {
    const file = await (handle as FileSystemFileHandle).getFile()
    return { path: clean.clean, kind: 'file', bytes: file.size, modifiedAt: file.lastModified }
  }
  let childCount = 0
  for await (const _ of handle as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    childCount += 1
  }
  return { path: clean.clean, kind: 'directory', childCount }
}

/** 递归列出全部文件（相对路径；包含旧扁平名文件） */
export const listWorkspaceTree = async (sessionId: string): Promise<WorkspaceEntry[]> => {
  const root = await sessionRoot(sessionId)
  if (!root) {
    return []
  }
  const files: WorkspaceEntry[] = []
  const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
    try {
      for await (const [name, handle] of dir as unknown as AsyncIterable<[string, FileSystemHandle]>) {
        if (handle.kind === 'file') {
          const file = await (handle as FileSystemFileHandle).getFile()
          files.push({ path: prefix ? `${prefix}/${name}` : name, bytes: file.size, modifiedAt: file.lastModified })
        } else {
          await walk(handle as FileSystemDirectoryHandle, prefix ? `${prefix}/${name}` : name)
        }
      }
    } catch {
      /* 目录读取失败跳过 */
    }
  }
  await walk(root, '')
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

export type SearchHit = {
  path: string
  line: number
  text: string
}

export type SearchFilesResult = {
  filesScanned: number
  hits: SearchHit[]
  truncated: boolean
  /** v1.1.0：非法正则如实上抛（旧实现吞掉编译错误 → 报「无匹配」的假成功） */
  invalidPattern?: string
}

const TEXT_EXT_RE = /\.(txt|md|markdown|json|jsonc|csv|tsv|log|yml|yaml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rb|rs|go|java|kt|kts|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|lua|dart|vue|svelte|r|m|svg|gitkeep)$/i
const SKIP_FILE_RE = /(^|\/)\.gitkeep$/i

/** 内容检索（真实逐行匹配；正则或字面量；大小写可选） */
export const searchWorkspaceFiles = async (
  sessionId: string,
  options: { pattern: string; isRegex?: boolean; caseSensitive?: boolean; glob?: string; maxHits?: number }
): Promise<SearchFilesResult> => {
  const { pattern, isRegex = false, caseSensitive = false, glob } = options
  // v1.1.0：max_hits 夹紧到 1–200（旧实现放任模型传 1e6 → 无界命中堆积）
  const maxHits = Math.max(1, Math.min(200, Math.floor(options.maxHits ?? 60) || 60))
  const files = await listWorkspaceTree(sessionId)
  const globRe = glob
    ? new RegExp(
        `^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\uFFFF').replace(/\*/g, '[^/]*').replace(/\?/g, '.').replace(/\uFFFF/g, '.*')}$`,
        caseSensitive ? '' : 'i'
      )
    : null
  let regex: RegExp
  try {
    regex = new RegExp(isRegex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'g' : 'gi')
  } catch (error) {
    // v1.1.0：编译失败如实报告（调用方按失败呈现），绝不再伪装成「无匹配」
    return {
      filesScanned: 0,
      hits: [],
      truncated: false,
      invalidPattern: error instanceof Error ? error.message : 'invalid pattern',
    }
  }
  const hits: SearchHit[] = []
  let scanned = 0
  let truncated = false
  for (const file of files) {
    if (truncated) {
      break
    }
    if (globRe && !globRe.test(file.path)) {
      continue
    }
    if (!TEXT_EXT_RE.test(file.path) || file.bytes > 1_500_000) {
      continue
    }
    if (SKIP_FILE_RE.test(file.path)) {
      continue
    }
    const content = await readWorkspaceEntry(sessionId, file.path)
    if (content === null) {
      continue
    }
    scanned += 1
    const lines = content.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      regex.lastIndex = 0
      if (regex.test(lines[index])) {
        hits.push({ path: file.path, line: index + 1, text: lines[index].slice(0, 200) })
        if (hits.length >= maxHits) {
          // v1.1.0：只有当工作区里还有未扫描文件、或本文件还有未检行时才算截断
          const moreLinesInFile = index < lines.length - 1
          const fileIndex = files.indexOf(file)
          const moreFiles = fileIndex >= 0 && fileIndex < files.length - 1
          truncated = moreLinesInFile || moreFiles
          break
        }
      }
    }
  }
  return { filesScanned: scanned, hits, truncated }
}
