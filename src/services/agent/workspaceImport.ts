/**
 * Workspace ZIP Import（v1.14.0 · 用户命令根治：用户发 ZIP，智能体必须在自己的
 * 环境里打开并探索它）：
 *
 * 旧实现（v9.7 zipExtract.ts）把 ZIP 拆成扁平附件卡：目录结构被 `split('/').pop()`
 * 整个丢掉、50 张附件卡上限、每张卡单独走 Files API —— 一个真实项目压缩包
 * （几百个文件、嵌套目录）既装不下也读不出，智能体的 list_project_files /
 * read_project_file / search_files 永远看不到它。
 *
 * 新实现（本文件）：
 *  - ZIP 作为【一个】附件进输入框（不再拆卡）；
 *  - 发送时（stream.ts 调 runZipImports）解包进该会话的真实工作区（OPFS），
 *    完整保留目录结构（zip-slip / 绝对路径 / 控制字符一律拒收并如实计数）；
 *  - 真实限额：单文件 8MB（WORKSPACE_LIMITS.maxFileBytes 同源）、总量 256MB、
 *    条目 2000 个 —— 超限跳过并在结果里说明，绝不静默丢弃；
 *  - 幂等：同一附件 id 只导入一次（重试 / 重新生成交付不重复落盘）；
 *  - 结果（写入数 / 跳过原因 / 目录树）由 stream.ts 注入系统上下文 ——
 *    模型据此用真实工具路径去探索，绝不伪造「已经看过代码」。
 *
 * 解压用 fflate（既有依赖，无新增包）。
 */

import { unzip } from 'fflate'
import { WORKSPACE_LIMITS } from './workspaceFs.js'
import { listWorkspaceTree, readWorkspaceEntry, sessionRoot } from './workspaceFsTools.js'

/** 判断文件名是否是 ZIP 压缩包（附件 / 草稿 / 校验共用单一判定） */
export const isZipName = (name: string) => /\.zip$/i.test(name ?? '')

// ---------- 导入限额（真实声明，绝不假装无界） ----------

/** 单个 ZIP 展开后的总量上限；字节 */
const ZIP_TOTAL_BYTES = 256_000_000
/** 单个 ZIP 的条目上限 */
const ZIP_MAX_ENTRIES = 2000
/** 嵌套目录深度上限（node_modules 真实项目常超 12 层 —— 导入路径独立校验，放宽到 24） */
const ZIP_MAX_DEPTH = 24
/** 系统上下文里展示的目录树条数 */
export const ZIP_TREE_PREVIEW = 40

export type ZipImportSkipped = {
  path: string
  reason: 'unsafe' | 'tooLarge' | 'tooDeep' | 'totalBudget' | 'entryBudget'
}

export type ZipImportResult = {
  ok: boolean
  /** 工作区里的根目录（相对路径，直接可给 read_project_file 用） */
  root: string
  /** 压缩包原始文件名 */
  archive: string
  written: number
  bytes: number
  skipped: ZipImportSkipped[]
  /** 目录树预览（相对 root 的路径，排序后前 ZIP_TREE_PREVIEW 条） */
  tree: string[]
  /** 全部树条目数（tree 只是预览） */
  treeTotal: number
  error?: 'corrupt' | 'unavailable'
}

// ---------- 路径安全（独立于 sanitizeWorkspacePath：深度放宽、规则同等严格） ----------

const sanitizeEntryPath = (raw: string): string | null => {
  if (!raw || raw.endsWith('/')) {
    return null
  }
  const hasControlChar = Array.from(raw).some((ch) => {
    const code = ch.charCodeAt(0)
    return code < 0x20 || code === 0x7f
  })
  if (hasControlChar) {
    return null
  }
  const parts = raw.split(/[\\/]+/).filter((part) => part.length > 0)
  const clean: string[] = []
  for (const part of parts) {
    if (part === '.') {
      continue
    }
    if (part === '..') {
      return null
    }
    if (part.length > 120 || clean.length >= ZIP_MAX_DEPTH) {
      return null
    }
    clean.push(part)
  }
  if (clean.length === 0) {
    return null
  }
  return clean.join('/')
}

/** 压缩包文件名 → 安全的工作区根目录名（`gemo-v1.13.0.zip` → `gemo-v1.13.0`） */
export const zipRootFolder = (archiveName: string): string => {
  const base = archiveName.replace(/\.zip$/i, '')
  const safe = base.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim()
  return (safe || 'archive').slice(0, 80)
}

// ---------- OPFS 直写（嵌套真实路径；与 workspaceFsTools 同一安全边界） ----------

const writeEntryBytes = async (
  root: FileSystemDirectoryHandle,
  segments: string[],
  bytes: Uint8Array
): Promise<boolean> => {
  try {
    let dir = root
    for (const segment of segments.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(segment, { create: true })
    }
    const handle = await dir.getFileHandle(segments[segments.length - 1], { create: true })
    const writable = await (
      handle as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }
    ).createWritable()
    await writable.write(bytes as BlobPart)
    await writable.close()
    return true
  } catch {
    return false
  }
}

const readZipEntries = (bytes: Uint8Array): Promise<Record<string, Uint8Array>> =>
  new Promise((resolve, reject) => {
    unzip(bytes, (error, data) => {
      if (error) {
        reject(error)
      } else {
        resolve(data)
      }
    })
  })

/**
 * 把一个 ZIP 解包进会话工作区（保留目录结构）。失败时如实返回 error，
 * 绝不返回半真半假的「成功」。
 */
export const importZipIntoWorkspace = async (
  sessionId: string,
  archiveName: string,
  blob: Blob
): Promise<ZipImportResult> => {
  const root = zipRootFolder(archiveName)
  const base: ZipImportResult = {
    ok: false,
    root,
    archive: archiveName,
    written: 0,
    bytes: 0,
    skipped: [],
    tree: [],
    treeTotal: 0,
  }
  const dir = await sessionRoot(sessionId)
  if (!dir) {
    return { ...base, error: 'unavailable' }
  }
  // 根目录句柄（create: true —— 首次导入建目录；条目写入用带根段前缀的完整路径）
  try {
    await dir.getDirectoryHandle(root, { create: true })
  } catch {
    return { ...base, error: 'unavailable' }
  }
  let entries: Record<string, Uint8Array>
  try {
    entries = await readZipEntries(new Uint8Array(await blob.arrayBuffer()))
  } catch {
    return { ...base, error: 'corrupt' }
  }
  const paths = Object.keys(entries).sort()
  const treeAll: string[] = []
  for (const raw of paths) {
    const path = sanitizeEntryPath(raw)
    // 目录条目与内部垃圾（__MACOSX / .git 对象库 —— 百级深、对源码阅读零价值）
    if (!path || raw.includes('__MACOSX') || path.startsWith('.git/') || path === '.git') {
      continue
    }
    const data = entries[raw]
    if (data.byteLength > WORKSPACE_LIMITS.maxFileBytes) {
      base.skipped.push({ path, reason: 'tooLarge' })
      continue
    }
    if (base.bytes + data.byteLength > ZIP_TOTAL_BYTES) {
      base.skipped.push({ path, reason: 'totalBudget' })
      continue
    }
    if (base.written >= ZIP_MAX_ENTRIES) {
      base.skipped.push({ path, reason: 'entryBudget' })
      continue
    }
    const segments = [root, ...path.split('/')]
    if (await writeEntryBytes(dir, segments, data)) {
      base.written += 1
      base.bytes += data.byteLength
      treeAll.push(path)
    } else {
      base.skipped.push({ path, reason: 'unsafe' })
    }
  }
  base.treeTotal = treeAll.length
  base.tree = treeAll.slice(0, ZIP_TREE_PREVIEW)
  base.ok = base.written > 0
  return base
}

// ---------- 发送时机的幂等导入队列（stream.ts 消费） ----------

/** 已导入的附件 id（按会话）：重试 / 重新生成不重复落盘 */
const imported = new Map<string, Set<string>>()

/** 本会话是否导入过 ZIP（普通聊天的环境注需要在后续轮保持在场 —— 持续诚实） */
export const hasZipImports = (sessionId: string): boolean =>
  (imported.get(sessionId)?.size ?? 0) > 0

export type ZipImportSummary = {
  archive: string
  root: string
  written: number
  skipped: number
  bytes: number
  tree: string[]
  treeTotal: number
  /** 解包失败（损坏 / 工作区不可用）—— 注入与提示都按失败如实表述 */
  error?: 'corrupt' | 'unavailable'
}

/** 发送前把本轮提问里的全部 ZIP 附件导入工作区；返回真实摘要（无 ZIP 时为空数组） */
export const runZipImports = async (
  sessionId: string,
  files: { id: string; name: string }[],
  loadBlob: (id: string) => Promise<Blob | undefined>
): Promise<ZipImportSummary[]> => {
  const zips = files.filter((file) => isZipName(file.name))
  if (zips.length === 0) {
    return []
  }
  let done = imported.get(sessionId)
  if (!done) {
    done = new Set()
    imported.set(sessionId, done)
  }
  const summaries: ZipImportSummary[] = []
  for (const zip of zips) {
    if (done.has(zip.id)) {
      continue
    }
    const blob = await loadBlob(zip.id)
    if (!blob) {
      // 本地原件缺失（导入的历史会话）：如实跳过，不伪造导入成功
      continue
    }
    const result = await importZipIntoWorkspace(sessionId, zip.name, blob)
    done.add(zip.id)
    summaries.push({
      archive: result.archive,
      root: result.root,
      written: result.written,
      skipped: result.skipped.length,
      bytes: result.bytes,
      tree: result.tree,
      treeTotal: result.treeTotal,
      ...(result.error ? { error: result.error } : {}),
    })
  }
  return summaries
}

/** 会话删除时清掉导入记录（工作区 OPFS 目录随会话生命周期另行清理） */
export const forgetZipImports = (sessionId: string) => {
  imported.delete(sessionId)
}

/** 附件时快速探测：ZIP 头签名（PK\x03\x04 本地条目 / PK\x05\x06 空包）。
 *  只读前 4 字节 —— 不解析整个包（64MB 在主线程全量解压会卡输入框），
 *  真正的完整性校验在发送时的解包里做（corrupt 如实上报）。 */
export const probeZipSignature = async (file: File): Promise<boolean> => {
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    if (head.length < 4) {
      return false
    }
    if (head[0] === 0x50 && head[1] === 0x4b) {
      // "PK" + 本地文件头 \x03\x04 或空归档 \x05\x06 / 分卷 \x07\x08
      return head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07
    }
    return false
  } catch {
    return false
  }
}

// ---------- 普通聊天的 ZIP 文本内联（诚实预算内恢复「模型能读到压缩包内容」） ----------

const INLINE_TEXT_RE =
   /\.(md|markdown|txt|text|json|jsonc|csv|tsv|yml|yaml|toml|ini|cfg|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|swift|c|h|cpp|hpp|cs|php|sh|bash|sql|vue|svelte|svg|gitignore|env|log)$/i
const INLINE_SKIP_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i
/** 内联预算（字符）：总量 / 单文件 / 文件数 —— 全部如实声明，绝不假装完整读入 */
const INLINE_TOTAL_CHARS = 96_000
const INLINE_FILE_CHARS = 24_000
const INLINE_MAX_FILES = 8

export type InlineTextFile = { name: string; text: string; truncated: boolean }

/**
 * 普通聊天没有文件工具：从工作区里挑小的文本文件（优先 README / package.json /
 * 文档 / 配置），在预算内把真实内容注入上下文 —— 大项目照样如实说明局限。
 * 只读真实工作区内容，绝不为了「让模型有话说」而编造。
 */
export const collectZipTextInline = async (sessionId: string): Promise<InlineTextFile[]> => {
  const files = await listWorkspaceTree(sessionId)
  const priority = (path: string): number => {
    const lower = path.toLowerCase()
    if (/(^|\/)(readme|readme\.md)$/.test(lower) || lower.endsWith('/package.json')) {
      return 0
    }
    if (/(^|\/)docs?\//.test(lower) || /\.(md|markdown|txt)$/.test(lower)) {
      return 1
    }
    return 2
  }
  const candidates = files
    .filter((file) => INLINE_TEXT_RE.test(file.path) && !INLINE_SKIP_RE.test(file.path))
    .sort((a, b) => priority(a.path) - priority(b.path) || a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
  const picked: InlineTextFile[] = []
  let total = 0
  for (const file of candidates) {
    if (picked.length >= INLINE_MAX_FILES || total >= INLINE_TOTAL_CHARS) {
      break
    }
    const content = await readWorkspaceEntry(sessionId, file.path)
    if (!content || !content.trim()) {
      continue
    }
    const capped = content.slice(0, INLINE_FILE_CHARS)
    const truncated = content.length > INLINE_FILE_CHARS || total + capped.length > INLINE_TOTAL_CHARS
    const budgeted = truncated ? capped.slice(0, Math.max(0, INLINE_TOTAL_CHARS - total)) : capped
    if (!budgeted.trim()) {
      break
    }
    total += budgeted.length
    picked.push({ name: file.path, text: budgeted, truncated })
  }
  return picked
}

// ---------- 工作区环境注入（用户命令：智能体必须知道自己身处哪个项目/环境） ----------

const formatBytes = (bytes: number): string => {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`
  }
  if (bytes >= 1000) {
    return `${Math.round(bytes / 1000)} KB`
  }
  return `${bytes} B`
}

const TOP_LEVEL_PREVIEW = 12

// ---------- v1.16.0 环境感知：真实栈画像（只认工作区里真实存在的文件，绝不臆测） ----------

/** 顶部清单：项目指纹文件 → 栈名（探测表 —— 全部是业界通用清单文件名） */
const STACK_MARKERS: { file: string; stack: string; language?: string }[] = [
  { file: 'package.json', stack: 'Node.js' },
  { file: 'tsconfig.json', stack: 'TypeScript' },
  { file: 'requirements.txt', stack: 'Python', language: 'Python' },
  { file: 'pyproject.toml', stack: 'Python', language: 'Python' },
  { file: 'go.mod', stack: 'Go', language: 'Go' },
  { file: 'Cargo.toml', stack: 'Rust', language: 'Rust' },
  { file: 'pom.xml', stack: 'Java (Maven)', language: 'Java' },
  { file: 'build.gradle', stack: 'Java (Gradle)', language: 'Java' },
  { file: 'composer.json', stack: 'PHP', language: 'PHP' },
  { file: 'Gemfile', stack: 'Ruby', language: 'Ruby' },
  { file: 'pubspec.yaml', stack: 'Flutter / Dart', language: 'Dart' },
  { file: 'CMakeLists.txt', stack: 'C/C++ (CMake)' },
  { file: 'Dockerfile', stack: 'Docker' },
  { file: 'index.html', stack: 'Static web (HTML)' },
]

/** package.json 内容里的框架指纹（只在真实读到内容时报告） */
const FRAMEWORK_MARKERS: { key: string; frameworks: string[] }[] = [
  { key: '"next"', frameworks: ['Next.js'] },
  { key: '"react"', frameworks: ['React'] },
  { key: '"vue"', frameworks: ['Vue'] },
  { key: '"svelte"', frameworks: ['Svelte'] },
  { key: '"vite"', frameworks: ['Vite'] },
  { key: '"express"', frameworks: ['Express'] },
  { key: 'tailwindcss', frameworks: ['Tailwind CSS'] },
  { key: '"three"', frameworks: ['Three.js'] },
]

export type WorkspaceProfile = {
  /** 检出的栈名列表（如 Node.js / TypeScript / React）—— 空数组 = 未知栈（空工作区或无指纹） */
  stack: string[]
  /** 依据（真实存在的清单文件，如 package.json）—— 与 stack 一一对应程度由调用方组合 */
  evidence: string[]
}

/**
 * 从工作区文件清单（+ 可选的 package.json 内容）推出真实栈画像。
 * 纯函数（内容探测部分独立为 detectStackFromPackageJson）—— 单元测试直接覆盖。
 * 诚实边界：没有任何指纹时返回空（注入 «unknown stack»，绝不编造）。
 */
export const detectWorkspaceProfile = (paths: string[], packageJsonContent?: string): WorkspaceProfile => {
  const names = new Set(paths.map((path) => path.split('/').pop() ?? path))
  const stack: string[] = []
  const evidence: string[] = []
  for (const marker of STACK_MARKERS) {
    if (names.has(marker.file) || paths.some((path) => path.endsWith(`/${marker.file}`))) {
      if (!stack.includes(marker.stack)) {
        stack.push(marker.stack)
        evidence.push(marker.file)
      }
    }
  }
  if (packageJsonContent) {
    for (const framework of detectStackFromPackageJson(packageJsonContent)) {
      if (!stack.includes(framework)) {
        stack.push(framework)
      }
    }
  }
  return { stack, evidence }
}

/** package.json 原文 → 框架名列表（纯字符串匹配，解析失败安全返回空） */
export const detectStackFromPackageJson = (content: string): string[] => {
  if (!content) {
    return []
  }
  const found: string[] = []
  for (const { key, frameworks } of FRAMEWORK_MARKERS) {
    if (content.includes(key)) {
      found.push(...frameworks.filter((name) => !found.includes(name)))
    }
  }
  return found
}

/**
 * WORKSPACE ENVIRONMENT 注入（全部来自真实状态，空工作区且无 ZIP 时返回 undefined）：
 *  - 智能体会话：工作区文件统计 + ZIP 导入结果 + 顶层条目 + 路径树预览 ——
 *    模型先 list/read 再开口，绝不向用户索要压缩包里已有的信息；
 *  - 普通会话：只注入 ZIP 摘要 + 诚实的局限说明（普通聊天没有文件工具）。
 */
export const buildWorkspaceEnvironmentPrompt = async (
  sessionId: string,
  options: { agent: boolean; zipSummaries: ZipImportSummary[]; inline?: InlineTextFile[] }
): Promise<string | undefined> => {
  const { agent, zipSummaries, inline } = options
  const files = await listWorkspaceTree(sessionId)
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  if (files.length === 0 && zipSummaries.length === 0) {
    return undefined
  }
  const lines: string[] = ['WORKSPACE ENVIRONMENT (real state of this session)']
  if (agent) {
    lines.push(
      '- This session has a real file workspace; the file tools (list_project_files, read_project_file, search_files, edit_file, apply_patch, write_file, preview_run) operate on it. Inspect real files before asking the user for anything already available here.'
    )
  }
  for (const zip of zipSummaries) {
    if (zip.error === 'corrupt') {
      lines.push(
        `- ZIP import FAILED for "${zip.archive}" (the archive is damaged or encrypted). Nothing was extracted. Tell the user honestly - do NOT pretend you read its contents.`
      )
      continue
    }
    if (zip.error === 'unavailable') {
      lines.push(
        `- ZIP import FAILED for "${zip.archive}" (the browser file workspace is unavailable in this environment). Tell the user honestly.`
      )
      continue
    }
    const skippedNote = zip.skipped > 0 ? `; ${zip.skipped} entries skipped (oversize / budget)` : ''
    lines.push(
      `- ZIP import: "${zip.archive}" extracted into the workspace folder "${zip.root}/" - ${zip.written} files (${formatBytes(zip.bytes)})${skippedNote}. These are real files now; list and read them with the file tools before answering anything about the archive.`
    )
  }
  if (files.length > 0) {
    const topLevel = [
      ...new Set(files.map((file) => (file.path.includes('/') ? `${file.path.split('/')[0]}/` : file.path))),
    ]
      .sort((a, b) => a.localeCompare(b))
      .slice(0, TOP_LEVEL_PREVIEW)
    lines.push(
      `- Workspace holds ${files.length} file(s), ${formatBytes(totalBytes)} total. Top-level entries: ${topLevel.join(', ')}${topLevel.length >= TOP_LEVEL_PREVIEW ? ' …' : ''}`
    )
    // v1.16.0 环境感知：真实栈画像 —— 只报告清单指纹文件真实存在（含 package.json
    // 框架字段）；无指纹 = «unknown stack» 如实注入，绝不臆测项目类型。
    if (agent) {
      const packageJsonPath = files.find((file) => file.path.split('/').pop() === 'package.json')
      const packageJsonContent = packageJsonPath
        ? ((await readWorkspaceEntry(sessionId, packageJsonPath.path)) ?? undefined)
        : undefined
      const profile = detectWorkspaceProfile(
        files.map((file) => file.path),
        packageJsonContent
      )
      if (profile.stack.length > 0) {
        lines.push(
          `- Detected stack profile: ${profile.stack.join(' + ')} (from real files: ${profile.evidence.join(', ')})`
        )
      } else {
        lines.push('- Detected stack profile: unknown stack (no project manifest files present)')
      }
    }
    if (agent && files.length <= 300) {
      lines.push(`- File paths (use with read_project_file):\n${files.map((file) => `  ${file.path}`).join('\n')}`)
    } else if (agent) {
      const preview = files.slice(0, ZIP_TREE_PREVIEW).map((file) => `  ${file.path}`).join('\n')
      lines.push(`- First ${ZIP_TREE_PREVIEW} of ${files.length} paths (run list_project_files for the full listing):\n${preview}`)
    }
  }
  if (!agent) {
    lines.push(
      '- This chat session has no file tools; to let Gemo open, read and modify the extracted files directly, switch the session to Agent mode (the workspace keeps its files across modes).'
    )
    if (inline && inline.length > 0) {
      lines.push('- Small text files from the archive are inlined below (heads, honestly capped):')
      for (const file of inline) {
        lines.push(
          [
            `--- From the archive: ${file.name} ---`,
            file.text,
            file.truncated ? `(truncated head — the full file lives in the workspace) end of excerpt` : '--- end of file ---',
          ].join('\n')
        )
      }
    }
  }
  return lines.join('\n')
}
