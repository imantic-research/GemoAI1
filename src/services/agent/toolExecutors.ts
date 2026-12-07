/**
 * Tool Executors（v9.7.0 · 扩展工具执行层，26 个真实工具）：
 * tools.ts 的 executeAgentTool 在 default 分支前把未匹配的新工具交给本层执行。
 * 每个工具都是真实实现（OPFS 文件系统 / canvas 图像 / GIF89a 编解码 /
 * 记忆库 / fetch），错误如实返回 —— 绝不假装成功。
 *
 * 与 tools.ts 的既有 13 个工具同一返回契约（ToolExecuteResult），
 * 并扩展 imageBlocks（内联图片结果 → 聊天图片卡）。
 */

import type { AgentReason } from './types.js'
import type { ToolContext, ToolExecuteResult } from './tools.js'
import {
  copyWorkspaceEntry,
  createWorkspaceDirectory,
  deleteWorkspaceEntry,
  listWorkspaceTree,
  moveWorkspaceEntry,
  readWorkspaceEntry,
  readWorkspaceEntryBytes,
  sanitizeWorkspacePath,
  searchWorkspaceFiles,
  statWorkspaceEntry,
  writeWorkspaceEntry,
  writeWorkspaceEntryBytes,
} from './workspaceFsTools.js'
import { runJsSandboxed } from './jsSandbox.js'
import { recordFileDelete, recordFileMove, recordFileWrite } from './fileTracker.js'
// v1.1.0 修复：工作区变更工具与 tools.ts 的 write_file / web_download 同步失效语义索引
// —— 旧实现 edit_file / apply_patch / delete_file / move_file / copy_file / mkdir /
// image_export / gif_export 落盘后索引不失效，TTL 30s 内 semantic_search 与每轮
// 自动注入的语义上下文仍返回改动前的旧内容（edit→search→patch 空转循环的根源）。
import { invalidateCodeIndex } from './semanticIndex.js'
import { addMemory, retrieveRelevantMemories, type MemoryCategory } from '../memory/store.js'
import { listSkills, saveSkill } from './skills.js'
import { useEngineSettings } from './engineSettings.js'
import {
  analyzeImage,
  applyImageOps,
  canvasToDataUrl,
  getLastGeneratedImage,
  rememberGeneratedImage,
  resolveImageSource,
  upscaleImage,
  varyImage,
  type ImageExportFormat,
} from './imageOps.js'
import { decodeGif, encodeGif, gifToDataUrl, resizeRgba, rgbaToPngDataUrl, type GifEncodeFrame } from './gifEngine.js'
import { renderAnimation } from './gifStudio.js'
import type { OpenAIChatMessage } from '../api/openai.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const fail = (summary: string, output: string, reason: AgentReason = 'aborted'): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason,
})

const formatBytes = (bytes: number): string =>
  bytes < 1024
    ? `${bytes}B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)}KB`
      : `${(bytes / 1024 / 1024).toFixed(1)}MB`

/** v9.7.5：行级增删统计（Diff 摘要 —— edit_file / apply_patch 的步骤卡如实展示改动量） */
const diffLineStats = (before: string, after: string): { added: number; removed: number } => {
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  // 多重集合差：after 中不在 before 余量里的行 = 新增；before 中不在 after 余量里的行 = 删除
  const beforeSet = new Map<string, number>()
  for (const line of beforeLines) {
    beforeSet.set(line, (beforeSet.get(line) ?? 0) + 1)
  }
  let added = 0
  for (const line of afterLines) {
    const left = beforeSet.get(line) ?? 0
    if (left > 0) {
      beforeSet.set(line, left - 1)
    } else {
      added += 1
    }
  }
  const afterSet = new Map<string, number>()
  for (const line of afterLines) {
    afterSet.set(line, (afterSet.get(line) ?? 0) + 1)
  }
  let removed = 0
  for (const line of beforeLines) {
    const left = afterSet.get(line) ?? 0
    if (left > 0) {
      afterSet.set(line, left - 1)
    } else {
      removed += 1
    }
  }
  return { added, removed }
}

/**
 * v1.0.3 智能统一 Diff（用户指令：「diff 更智能更复杂」）：
 * 基于 LCS（最长公共子序列）计算真实行级对齐，输出 git 风格统一 diff ——
 * hunk 头（@@ -a,b +c,d @@）+ 上下文行 + '+'/'−' 前缀，与之前按集合差拼的
 * 伪预览不同：改动顺序、位置、上下文全部真实，插入/删除交替也不会乱序。
 * 大文件（> 1500 行）防御性回退到集合差预览，避免 LCS 表格超预算。
 */
const LCS_LINE_CAP = 1500

const lcsUnifiedDiff = (before: string, after: string, context = 2, maxHunks = 3, maxLines = 16): string => {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length > LCS_LINE_CAP || b.length > LCS_LINE_CAP) {
    return simpleDiffPreview(before, after, maxLines)
  }
  // LCS 表（滚动数组不需要 —— 尺寸已封顶）
  const table: number[][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  // 回溯出操作序列：'=' 公共 / '-' 删除 / '+' 插入
  type Op = { kind: '=' | '-' | '+'; text: string }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: '=', text: a[i]! })
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      ops.push({ kind: '-', text: a[i]! })
      i += 1
    } else {
      ops.push({ kind: '+', text: b[j]! })
      j += 1
    }
  }
  while (i < a.length) {
    ops.push({ kind: '-', text: a[i]! })
    i += 1
  }
  while (j < b.length) {
    ops.push({ kind: '+', text: b[j]! })
    j += 1
  }
  // 分组 hunk：改动区 ± context 上下文；只保留前 maxHunks 个 hunk
  const hunks: { aStart: number; bStart: number; lines: { kind: '=' | '-' | '+'; text: string }[] }[] = []
  let index = 0
  while (index < ops.length) {
    if (ops[index]!.kind === '=') {
      index += 1
      continue
    }
    // 找出连续改动区（中间夹的 '=' 少于 2*context+2 视作同一 hunk）
    const start = Math.max(0, index - context)
    let end = index
    let run = index
    while (run < ops.length) {
      if (ops[run]!.kind !== '=') {
        end = run + 1
        run += 1
        continue
      }
      // 向前看连续 '=' 的个数
      let equals = 0
      let probe = run
      while (probe < ops.length && ops[probe]!.kind === '=') {
        equals += 1
        probe += 1
      }
      if (equals >= 2 * context + 2) {
        break
      }
      run = probe
    }
    end = Math.min(ops.length, end + context)
    const slice = ops.slice(start, end)
    // 计算 hunk 在两侧文件的起始行（1 基）
    let aStart = 1
    let bStart = 1
    for (let k = 0; k < start; k += 1) {
      const op = ops[k]!
      if (op.kind === '=' || op.kind === '-') {
        aStart += 1
      }
      if (op.kind === '=' || op.kind === '+') {
        bStart += 1
      }
    }
    hunks.push({ aStart, bStart, lines: slice })
    if (hunks.length >= maxHunks) {
      break
    }
    index = end
  }
  if (hunks.length === 0) {
    return ''
  }
  const body: string[] = []
  let emitted = 0
  // v1.1.0：记录是否真的还有未展示的变更（旧实现用「index < ops.length」判断 ——
  // 但 maxHunks 断点发生在 index=end 赋值之前，index 停在最后一个 hunk 的开头，
  // 条件几乎恒真 → 3 个 hunk 就是文件全部变更时也拖着一条假「⋯」）。
  let lastEnd = 0
  hunks.forEach((hunk, hunkIndex) => {
    if (emitted < maxLines) {
      const aCount = hunk.lines.filter((line) => line.kind !== '+').length
      const bCount = hunk.lines.filter((line) => line.kind !== '-').length
      body.push(`@@ -${hunk.aStart}${aCount > 1 ? `,${aCount}` : ''} +${hunk.bStart}${bCount > 1 ? `,${bCount}` : ''} @@`)
      for (const line of hunk.lines) {
        if (emitted >= maxLines) {
          break
        }
        const prefix = line.kind === '+' ? '+' : line.kind === '-' ? '-' : ' '
        const text = line.text.length > 92 ? `${line.text.slice(0, 92)}…` : line.text
        body.push(`${prefix}${text}`)
        emitted += 1
      }
      if (hunkIndex < hunks.length - 1 && emitted < maxLines) {
        body.push('⋯')
      }
    }
  })
  // 行预算截断：已发行数 < hunk 总行数 = 有变更没展示
  const totalHunkLines = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
  const linesLeftUnshown = emitted < totalHunkLines
  // hunk 预算截断：最后一个 hunk 的消费终点之后还有非 '=' 操作
  if (hunks.length > 0) {
    const lastHunk = hunks[hunks.length - 1]!
    const lastLine = lastHunk.lines[lastHunk.lines.length - 1]!
    lastEnd = ops.indexOf(lastLine, lastEnd) + 1
  }
  const moreChanges = lastEnd < ops.length && ops.slice(lastEnd).some((op) => op.kind !== '=')
  if (moreChanges || linesLeftUnshown) {
    body.push('⋯')
  }
  return `\n${body.join('\n')}`
}

/** 紧凑 Diff 预览（最多 maxLines 行：− 旧 / + 新，供时间线步骤卡直读） */
const simpleDiffPreview = (before: string, after: string, maxLines = 8): string => {
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  const removedOnly = beforeLines.filter((line) => !afterLines.includes(line)).slice(0, maxLines)
  const addedOnly = afterLines.filter((line) => !beforeLines.includes(line)).slice(0, Math.max(1, maxLines - removedOnly.length))
  const lines = [
    ...removedOnly.map((line) => `- ${line.trim().slice(0, 90)}`),
    ...addedOnly.map((line) => `+ ${line.trim().slice(0, 90)}`),
  ].slice(0, maxLines)
  return lines.length > 0 ? `\n${lines.join('\n')}` : ''
}

/** 扩展工具名集合（store.ts 的 AGENT_TOOL_NAMES / 权限层用） */
export const EXTENDED_TOOL_NAMES = new Set<string>([
  'edit_file',
  'delete_file',
  'move_file',
  'copy_file',
  'create_directory',
  'file_metadata',
  'zip_inspect',
  'search_files',
  'apply_patch',
  'code_analysis',
  'run_tests',
  'image_edit',
  'image_analyze',
  'image_upscale',
  'image_variation',
  'image_export',
  'gif_generate',
  'gif_assemble',
  'gif_extract_frames',
  'gif_edit',
  'gif_optimize',
  'gif_preview',
  'gif_export',
  'memory_save',
  'memory_search',
  'compact_context',
  'api_request',
  // v1.1.0：技能库工具（v9.7.3 新增但名单未同步 —— 注册表元数据撒谎：
  // since 档位 / readonly 标记与真实能力不符）
  'skill_save',
  'skill_list',
])

// v1.6.0（根修 M3）：只读分类单一真源 —— 旧实现这里另维护一份已经漂移的
// READONLY_TOOL_NAMES（缺 python_run / run_js / run_tests / compact_context /
// gif_preview，注册表 metadata 因此对这批工具撒谎）。现在直接复用
// permissions.ts 的 READONLY_TOOLS（权限门 / 注册表 / 并行批次同源）。
export { READONLY_TOOLS as READONLY_TOOL_NAMES } from './permissions.js'

// ---------- 文件系统与代码 ----------

const editFile = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  const oldText = asText(input.old_text)
  const newText = asText(input.new_text)
  const replaceAll = input.replace_all === true
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available for file editing.')
  }
  if (!path || !oldText) {
    return fail('Invalid input', 'edit_file requires "path" and a non-empty "old_text".')
  }
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return fail('Invalid path', `Path rejected: ${clean.error}`)
  }
  // v1.1.0：空文件 ≠ 不存在（旧 `?? '' + !original` 把真实的 0 字节文件误报成
  // 「File not found」；readWorkspaceEntry 的 not-found 哨兵是 null）。
  const original = await readWorkspaceEntry(sessionId, path)
  if (original === null) {
    return fail('File not found', `File "${path}" was not found in the workspace. Use list_project_files to see what exists.`)
  }
  if (original === '') {
    return fail('File is empty', `File "${path}" exists but is empty — use write_file to fill it instead of edit_file.`)
  }
  const occurrences = original.split(oldText).length - 1
  if (occurrences === 0) {
    return fail(
      'old_text not found',
      `The old_text was not found in "${path}". Read the file with read_project_file and use the exact text (including whitespace).`
    )
  }
  if (occurrences > 1 && !replaceAll) {
    return fail(
      'Ambiguous match',
      `old_text appears ${occurrences} times in "${path}". Make it unique, or set replace_all=true to replace every occurrence.`
    )
  }
  // v1.1.0 修复：字面量替换 —— String.replace(search, replacement) 会解释 new_text 里的
  // $& / $` / $' / $$（模板串、LaTeX、价目表被静默改写）；replace_all 走的 split/join
  // 本就是字面量。函数形式的 replacement 不做任何 $ 展开，两条路径口径一致。
  const updated = replaceAll ? original.split(oldText).join(newText) : original.replace(oldText, () => newText)
  const stored = await writeWorkspaceEntry(sessionId, path, updated)
  if (!stored.ok) {
    return fail('Write failed', `Could not save "${path}": ${stored.error}`)
  }
  invalidateCodeIndex(sessionId)
  const language = path.split('.').pop() ?? 'text'
  // v1.0.3：步骤卡展示真实统一 Diff（LCS 对齐 · hunk 头 · 上下文行）——
  // 修改的内容不再整段进聊天，Diff 就是改动的完整面貌（用户指令：diff 更智能更复杂）
  const stats = diffLineStats(original, updated)
  return {
    ok: true,
    summary: `Edited ${path} · +${stats.added}/−${stats.removed}`,
    output: `Edited "${path}" (${occurrences} occurrence${occurrences > 1 ? 's' : ''} replaced, +${stats.added}/−${stats.removed} lines, now ${formatBytes(stored.bytes)}). Unified diff:${lcsUnifiedDiff(original, updated)}\nFull updated content is in the Files panel.`,
    fileBlock: { name: path, language, content: updated },
  }
}

const deleteFile = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  if (!path) {
    return fail('Invalid input', 'delete_file requires "path".')
  }
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return fail('Invalid path', `Path rejected: ${clean.error}`)
  }
  const result = await deleteWorkspaceEntry(sessionId, path)
  if (!result.ok) {
    return fail('Not found', `Nothing to delete at "${path}" (${result.error ?? 'not found'}).`)
  }
  recordFileDelete(sessionId, path)
  invalidateCodeIndex(sessionId)
  return {
    ok: true,
    summary: `Deleted ${path}`,
    output: `Deleted "${path}" from the workspace. Note: the chat delivery panel keeps historical entries; the workspace file itself is gone.`,
  }
}

const moveFile = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const from = asText(input.from).trim()
  const to = asText(input.to).trim()
  if (!sessionId || !from || !to) {
    return fail('Invalid input', 'move_file requires "from" and "to" paths (workspace required).')
  }
  const result = await moveWorkspaceEntry(sessionId, from, to)
  if (!result.ok) {
    return fail('Move failed', `Could not move "${from}" → "${to}": ${result.error}`)
  }
  recordFileMove(sessionId, from, to)
  invalidateCodeIndex(sessionId)
  return {
    ok: true,
    summary: `Moved ${from} → ${to}`,
    output: `Moved "${from}" to "${to}".`,
  }
}

const copyFile = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const from = asText(input.from).trim()
  const to = asText(input.to).trim()
  if (!sessionId || !from || !to) {
    return fail('Invalid input', 'copy_file requires "from" and "to" paths (workspace required).')
  }
  const result = await copyWorkspaceEntry(sessionId, from, to)
  if (!result.ok) {
    return fail('Copy failed', `Could not copy "${from}" → "${to}": ${result.error}`)
  }
  recordFileWrite(sessionId, to)
  invalidateCodeIndex(sessionId)
  return {
    ok: true,
    summary: `Copied ${from} → ${to}`,
    output: `Copied "${from}" to "${to}".`,
  }
}

const createDirectory = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  if (!sessionId || !path) {
    return fail('Invalid input', 'create_directory requires "path".')
  }
  const result = await createWorkspaceDirectory(sessionId, path)
  if (!result.ok) {
    return fail('mkdir failed', `Could not create "${path}": ${result.error}`)
  }
  invalidateCodeIndex(sessionId)
  return {
    ok: true,
    summary: `Created ${path}/`,
    output: `Created directory "${path}" (real OPFS directory, with a .gitkeep marker so it appears in file listings).`,
  }
}

const fileMetadata = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  if (!sessionId || !path) {
    return fail('Invalid input', 'file_metadata requires "path".')
  }
  const stat = await statWorkspaceEntry(sessionId, path)
  if (!stat) {
    return fail('Not found', `Nothing exists at "${path}" in the workspace.`)
  }
  const lines = stat.kind === 'file' ? ((await readWorkspaceEntry(sessionId, path)) ?? '').split('\n').length : undefined
  return {
    ok: true,
    summary: `${path} · ${stat.kind}`,
    output: [
      `Metadata for "${path}":`,
      `- kind: ${stat.kind}`,
      stat.bytes !== undefined ? `- size: ${stat.bytes} bytes (${formatBytes(stat.bytes)})` : '',
      stat.modifiedAt !== undefined ? `- modified: ${new Date(stat.modifiedAt).toISOString()}` : '',
      stat.childCount !== undefined ? `- children: ${stat.childCount}` : '',
      lines !== undefined ? `- lines: ${lines}` : '',
      `- extension: ${path.includes('.') ? path.split('.').pop() : '(none)'}`,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

// ---------- v1.16.0：ZIP 检查（unzip + جرد + تحليل — 全部来自真实工作区条目） ----------

/** 可执行 / 安装器扩展名：检查报告里如实标记（绝不自动执行） */
const ARCHIVE_EXECUTABLE_RE = /\.(exe|dll|msi|bat|cmd|com|scr|so|dylib|dmg|pkg|deb|rpm|apk|jar)$/i

const zipInspect = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  if (!sessionId) {
    return fail('No workspace', 'zip_inspect requires a session workspace (Agent mode).')
  }
  const root = asText(input.path).trim()
  const all = await listWorkspaceTree(sessionId)
  const scoped = root
    ? all.filter((file) => file.path === root || file.path.startsWith(`${root}/`))
    : all
  if (root && scoped.length === 0) {
    return fail('Not found', `Nothing exists at "${root}" in the workspace. Run list_project_files to see real paths.`)
  }
  if (scoped.length === 0) {
    return fail('Empty workspace', 'The workspace has no files. Attach a ZIP and send it - the archive is unpacked into the workspace automatically at send time.')
  }
  const prefix = root ? `${root}/` : ''
  const relative = scoped.map((file) => ({
    path: prefix && file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path,
    bytes: file.bytes ?? 0,
  }))
  const totalBytes = relative.reduce((sum, file) => sum + file.bytes, 0)
  // 类型直方图（按扩展名，取前 8）
  const byExt = new Map<string, number>()
  for (const file of relative) {
    const ext = file.path.includes('.') ? (file.path.split('/').pop() as string).split('.').pop()!.toLowerCase() : '(none)'
    byExt.set(ext, (byExt.get(ext) ?? 0) + 1)
  }
  const histogram = [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
  // 最大文件（前 5）
  const largest = [...relative].sort((a, b) => b.bytes - a.bytes).slice(0, 5)
  // 顶层结构（去重、前 12）
  const topLevel = [...new Set(relative.map((file) => (file.path.includes('/') ? `${file.path.split('/')[0]}/` : file.path)))]
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 12)
  const maxDepth = relative.reduce((max, file) => Math.max(max, file.path.split('/').length), 0)
  const executables = relative.filter((file) => ARCHIVE_EXECUTABLE_RE.test(file.path))
  const manifest = relative.filter((file) => STACK_MARKERS_SET.has(file.path.split('/').pop() ?? ''))
  return {
    ok: true,
    summary: `${relative.length} entries · ${formatBytes(totalBytes)}`,
    output: [
      `Archive inventory for "${root || 'workspace root'}" (real entries from the session workspace):`,
      `- entries: ${relative.length}, total ${formatBytes(totalBytes)}, max depth ${maxDepth}`,
      `- top-level: ${topLevel.join(', ')}${topLevel.length >= 12 ? ' …' : ''}`,
      `- file types: ${histogram.map(([ext, count]) => `${ext}×${count}`).join(', ')}`,
      `- largest: ${largest.map((file) => `${file.path} (${formatBytes(file.bytes)})`).join(', ')}`,
      manifest.length > 0 ? `- project manifests present: ${manifest.join(', ')}` : '- project manifests: none found (no package.json / requirements.txt / …)',
      executables.length > 0
        ? `- executables/installers flagged (NOT executed, listed for awareness): ${executables.slice(0, 5).map((file) => file.path).join(', ')}${executables.length > 5 ? ` +${executables.length - 5} more` : ''}`
        : '- executables/installers: none',
      'Read any entry with read_project_file using its real workspace path (prefix the archive root if present).',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

/** 清单指纹名集合（zip_inspect 的 manifests 报告用；与 workspaceImport.ts 同一探测面） */
const STACK_MARKERS_SET: ReadonlySet<string> = new Set([
  'package.json', 'tsconfig.json', 'requirements.txt', 'pyproject.toml', 'go.mod',
  'Cargo.toml', 'pom.xml', 'build.gradle', 'composer.json', 'Gemfile', 'pubspec.yaml',
  'CMakeLists.txt', 'Dockerfile', 'index.html',
])

const searchFiles = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {  const sessionId = context.workspaceSessionId
  const pattern = asText(input.pattern).trim()
  if (!sessionId || !pattern) {
    return fail('Invalid input', 'search_files requires a non-empty "pattern" (workspace required).')
  }
  const result = await searchWorkspaceFiles(sessionId, {
    pattern,
    isRegex: input.is_regex === true,
    caseSensitive: input.case_sensitive === true,
    glob: asText(input.glob).trim() || undefined,
    maxHits: asNumber(input.max_hits) ?? 60,
  })
  // v1.1.0：非法正则如实报错（旧实现吞掉编译错误伪装成「无匹配」，
  // 模型会相信工作区里真的没有这个词）。
  if (result.invalidPattern) {
    return fail(
      'Invalid pattern',
      `The pattern "${pattern.slice(0, 60)}" is not a valid regular expression: ${result.invalidPattern}. Fix the regex (or pass is_regex=false to search for it literally) and retry.`
    )
  }
  if (result.hits.length === 0) {
    return {
      ok: true,
      summary: `No matches for "${pattern.slice(0, 40)}"`,
      output: `No matches for "${pattern}" across ${result.filesScanned} text file(s).`,
    }
  }
  const lines = result.hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text.trim().slice(0, 160)}`)
  return {
    ok: true,
    summary: `${result.hits.length} matches`,
    output: [
      `Content search for "${pattern}" — ${result.hits.length} match(es) in ${result.filesScanned} file(s)${result.truncated ? ' (truncated)' : ''}:`,
      ...lines,
    ].join('\n'),
  }
}

const applyPatch = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  const patches = Array.isArray(input.patches) ? input.patches : []
  if (!sessionId || !path || patches.length === 0) {
    return fail('Invalid input', 'apply_patch requires "path" and a non-empty "patches" array of {old_text, new_text}.')
  }
  const clean = sanitizeWorkspacePath(path)
  if (!clean.ok) {
    return fail('Invalid path', `Path rejected: ${clean.error}`)
  }
  // v1.1.0：空文件 ≠ 不存在（同 edit_file；not-found 哨兵是 null）。
  let content = await readWorkspaceEntry(sessionId, path)
  if (content === null) {
    return fail('File not found', `File "${path}" was not found in the workspace.`)
  }
  if (content === '') {
    return fail('File is empty', `File "${path}" exists but is empty — use write_file to fill it instead of apply_patch.`)
  }
  const problems: string[] = []
  const applied: string[] = []
  const beforeContent = content
  for (const patch of patches) {
    if (!patch || typeof patch !== 'object') {
      continue
    }
    const oldText = asText((patch as Record<string, unknown>).old_text)
    const newText = asText((patch as Record<string, unknown>).new_text)
    if (!oldText) {
      problems.push('a patch has empty old_text')
      continue
    }
    const occurrences = content.split(oldText).length - 1
    if (occurrences === 0) {
      problems.push(`old_text not found: "${oldText.slice(0, 60)}…"`)
      continue
    }
    if (occurrences > 1) {
      problems.push(`old_text appears ${occurrences}×: "${oldText.slice(0, 60)}…" (make it unique)`)
      continue
    }
    // v1.1.0 修复：字面量替换（与 edit_file 同口径 —— $&/$`/$'/$$ 不再被解释）
    content = content.replace(oldText, () => newText)
    applied.push(oldText.slice(0, 40))
  }
  if (problems.length > 0) {
    return fail(
      'Patch not applied',
      [
        'The patch was NOT applied (atomic — nothing changed). Fix these issues and resend:',
        ...problems.map((problem) => `- ${problem}`),
      ].join('\n')
    )
  }
  const stored = await writeWorkspaceEntry(sessionId, path, content)
  if (!stored.ok) {
    return fail('Write failed', `Could not save "${path}": ${stored.error}`)
  }
  invalidateCodeIndex(sessionId)
  // v9.7.5 → v1.0.3：步骤卡展示真实统一 Diff（LCS 对齐 · hunk 头 · 上下文行）
  const stats = diffLineStats(beforeContent, content)
  return {
    ok: true,
    summary: `Patched ${path} · ${applied.length} hunk${applied.length > 1 ? 's' : ''} · +${stats.added}/−${stats.removed}`,
    output: `Applied ${applied.length} patch hunk(s) to "${path}" atomically (+${stats.added}/−${stats.removed} lines, now ${formatBytes(stored.bytes)}). Unified diff:${lcsUnifiedDiff(beforeContent, content)}\nFull updated content is in the Files panel.`,
    fileBlock: { name: path, language: path.split('.').pop() ?? 'text', content },
  }
}

const CODE_LANG_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', py: 'python', html: 'html', css: 'css',
  json: 'json', md: 'markdown', svg: 'svg', rs: 'rust', go: 'go', java: 'java', sh: 'bash',
}

const codeAnalysis = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  const files = await listWorkspaceTree(sessionId)
  if (files.length === 0) {
    return { ok: true, summary: 'Empty workspace', output: 'The workspace has no files yet.' }
  }
  const glob = asText(input.glob).trim()
  // v1.1.0 修复：glob → RegExp 的转义漏掉 '?'（`?eadme.md` 直接 new RegExp 抛
  // SyntaxError "Nothing to repeat" —— 本工具在并行安全批里执行，异常被 allSettled
  // 吞掉后调用失去配对结果）；且语义上 '?' 应是单字符通配而不是量词。与
  // searchWorkspaceFiles 同一套翻译（** → .*，* → [^/]*，? → .），并保护构造。
  let globRe: RegExp | null = null
  if (glob) {
    try {
      globRe = new RegExp(
        `^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\uFFFF').replace(/\*/g, '[^/]*').replace(/\?/g, '.').replace(/\uFFFF/g, '.*')}$`
      )
    } catch {
      return fail('Invalid glob', `The glob "${glob.slice(0, 60)}" is not a valid pattern. Use * (any run in a segment), ** (any depth) and ? (single character).`)
    }
  }
  const filtered = globRe ? files.filter((file) => globRe!.test(file.path)) : files
  const byLanguage = new Map<string, { files: number; lines: number }>()
  let totalLines = 0
  let totalBytes = 0
  let todos = 0
  let consoleLogs = 0
  let importCount = 0
  const details: string[] = []
  // v1.1.0：扫描全部匹配文件（旧 slice(0,40) 后汇总口径仍按 filtered.length
  // 汇报 —— 第 41 个文件起被静默跳过，统计数字却是「全量」的假象）。
  // OPFS 读全是廉价本地读，直接扫完。
  for (const file of filtered) {
    const ext = file.path.split('.').pop()?.toLowerCase() ?? 'other'
    const language = CODE_LANG_EXT[ext] ?? ext
    const content = await readWorkspaceEntry(sessionId, file.path)
    const lines = content ? content.split('\n').length : 0
    totalLines += lines
    totalBytes += file.bytes
    const stat = byLanguage.get(language) ?? { files: 0, lines: 0 }
    stat.files += 1
    stat.lines += lines
    byLanguage.set(language, stat)
    if (content) {
      todos += (content.match(/\b(TODO|FIXME|HACK)\b/g) ?? []).length
      if (/^(js|ts|tsx|jsx)$/.test(ext)) {
        consoleLogs += (content.match(/console\.log\s*\(/g) ?? []).length
        importCount += (content.match(/^import\s/gm) ?? []).length
      }
    }
    details.push(`- ${file.path}: ${lines} lines, ${formatBytes(file.bytes)}`)
  }
  const languageTable = [...byLanguage.entries()]
    .sort((a, b) => b[1].lines - a[1].lines)
    .map(([lang, stat]) => `- ${lang}: ${stat.files} file(s), ${stat.lines} lines`)
  return {
    ok: true,
    summary: `${filtered.length} files · ${totalLines} lines`,
    output: [
      `Code analysis of ${filtered.length} workspace file(s) (real scan):`,
      `- total lines: ${totalLines}`,
      `- total size: ${formatBytes(totalBytes)}`,
      `- languages:`,
      ...languageTable,
      `- TODO/FIXME/HACK markers: ${todos}`,
      `- console.log calls (js/ts): ${consoleLogs}`,
      `- import statements (js/ts): ${importCount}`,
      '',
      'Per-file:',
      ...details,
    ].join('\n'),
  }
}

// ---------- run_tests：JS 测试运行器（沙盒内真实执行） ----------

const TEST_HARNESS_PREFIX = `const __tests = [];
function test(name, fn) { __tests.push({ name: String(name), fn }); }
function expect(actual) {
  return {
    toBe(expected) { if (actual !== expected) throw new Error('expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); },
    toEqual(expected) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); },
    toBeTruthy() { if (!actual) throw new Error('expected truthy, got ' + JSON.stringify(actual)); },
    toBeFalsy() { if (actual) throw new Error('expected falsy, got ' + JSON.stringify(actual)); },
    toContain(item) { if (!String(actual).includes(item)) throw new Error('expected to contain ' + JSON.stringify(item)); },
    toBeCloseTo(expected, digits = 2) { if (Math.abs(actual - expected) > Math.pow(10, -digits) / 2) throw new Error('expected close to ' + expected + ', got ' + actual); },
    toThrow() { let threw = false; try { actual(); } catch { threw = true; } if (!threw) throw new Error('expected function to throw'); },
  };
}
`

const TEST_HARNESS_SUFFIX = `
;(async () => {
  const results = [];
  for (const t of __tests) {
    try { await t.fn(); results.push({ name: t.name, ok: true }); }
    catch (error) { results.push({ name: t.name, ok: false, error: String(error && error.message || error) }); }
  }
  console.log('__TEST_RESULTS__' + JSON.stringify(results));
})();
`

const runTests = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const code = asText(input.code)
  if (!code.trim()) {
    return fail('Empty code', 'run_tests requires "code" containing test cases.')
  }
  if (!/test\s*\(/.test(code)) {
    return fail(
      'No tests found',
      'The code does not define any test. Use test("name", () => { expect(...)... }) to define cases (jest-like API: toBe/toEqual/toBeTruthy/toBeFalsy/toContain/toBeCloseTo/toThrow).'
    )
  }
  // v1.1.0 修复：转发取消信号（与 run_js 同口径 —— 用户停止任务 / 子智能体取消时
  // 测试运行同步终止，而不是干等内部 5s 超时）。
  const run = await runJsSandboxed(TEST_HARNESS_PREFIX + code + TEST_HARNESS_SUFFIX, context.signal)
  const marker = '__TEST_RESULTS__'
  const result: { ok: boolean; logs: string; error?: string } = run.ok
    ? { ok: true, logs: run.logs }
    : { ok: false, logs: '', error: run.error }
  const markerLine = result.ok ? result.logs.split('\n').find((line) => line.includes(marker)) : undefined
  if (!markerLine) {
    return fail(
      result.ok ? 'Harness produced no results' : 'Runtime error',
      result.ok
        ? `The test harness did not report results. Console:\n${result.logs.slice(0, 1500)}`
        : `Test run failed:\n${result.error}`
    )
  }
  try {
    const results = JSON.parse(markerLine.slice(markerLine.indexOf(marker) + marker.length)) as {
      name: string
      ok: boolean
      error?: string
    }[]
    const passed = results.filter((item) => item.ok).length
    const failed = results.length - passed
    const lines = results.map((item) =>
      item.ok ? `✓ ${item.name}` : `✗ ${item.name} — ${item.error ?? 'failed'}`
    )
    return {
      ok: failed === 0,
      summary: `${passed}/${results.length} passed`,
      output: [
        `Test run: ${passed} passed, ${failed} failed (${results.length} total).`,
        ...lines,
      ].join('\n'),
    }
  } catch {
    return fail('Result parse failed', `Could not parse the harness output:\n${result.logs.slice(0, 1200)}`)
  }
}

// ---------- 图像工具 ----------

const deliverImage = (dataUrl: string, prompt: string, label: string): ToolExecuteResult => {
  rememberGeneratedImage(dataUrl, prompt)
  return {
    ok: true,
    summary: label,
    output: `${label}. The image is displayed in the chat (the user can open or download it). ${prompt ? `Prompt: ${prompt.slice(0, 120)}` : ''}`.trim(),
    imageBlocks: [{ url: dataUrl, prompt }],
  }
}

const imageEdit = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const ops = (input.ops ?? {}) as Record<string, unknown>
  const filters = (ops.filters ?? {}) as Record<string, unknown>
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const canvas = applyImageOps(image, {
      ...(ops.resize
        ? {
            resize: {
              width: asNumber((ops.resize as Record<string, unknown>).width),
              height: asNumber((ops.resize as Record<string, unknown>).height),
              fit: (asText((ops.resize as Record<string, unknown>).fit) || 'stretch') as 'cover' | 'contain' | 'stretch',
            },
          }
        : {}),
      ...(ops.crop
        ? {
            crop: {
              x: asNumber((ops.crop as Record<string, unknown>).x) ?? 0,
              y: asNumber((ops.crop as Record<string, unknown>).y) ?? 0,
              width: asNumber((ops.crop as Record<string, unknown>).width) ?? image.width,
              height: asNumber((ops.crop as Record<string, unknown>).height) ?? image.height,
            },
          }
        : {}),
      rotate: asNumber(ops.rotate),
      flipH: ops.flip_h === true,
      flipV: ops.flip_v === true,
      background: asText(ops.background) || undefined,
      filters: {
        brightness: asNumber(filters.brightness),
        contrast: asNumber(filters.contrast),
        saturate: asNumber(filters.saturate),
        grayscale: filters.grayscale === true,
        sepia: filters.sepia === true,
        invert: filters.invert === true,
        hue: asNumber(filters.hue),
        blur: asNumber(filters.blur),
      },
    })
    if (canvas.width === image.width && canvas.height === image.height && Object.keys(ops).length === 0) {
      return fail('No operations', 'Provide at least one operation in "ops" (resize / crop / rotate / flip / filters).')
    }
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(dataUrl, `edited image (${canvas.width}×${canvas.height})`, `Image edited → ${canvas.width}×${canvas.height}`)
  } catch (error) {
    return fail('Image edit failed', error instanceof Error ? error.message : String(error), 'aborted')
  }
}

const imageAnalyze = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const analysis = analyzeImage(image)
    return {
      ok: true,
      summary: `${analysis.width}×${analysis.height}`,
      output: [
        `Image analysis (real pixel inspection):`,
        `- dimensions: ${analysis.width}×${analysis.height} px (${analysis.megapixels} MP)`,
        `- aspect ratio: ${analysis.aspectRatio}`,
        `- transparent area: ${Math.round(analysis.transparentRatio * 100)}%`,
        `- dominant colors: ${analysis.dominantColors.map((color) => `${color.hex} (~${Math.round(color.ratio * 100)}%)`).join(', ')}`,
      ].join('\n'),
    }
  } catch (error) {
    return fail('Image analysis failed', error instanceof Error ? error.message : String(error))
  }
}

const imageUpscale = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const factor = asNumber(input.factor) ?? 2
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    if (image.width * factor > 4096 || image.height * factor > 4096) {
      return fail('Too large', `Upscaling to ${image.width * factor}×${image.height * factor} would exceed the 4096px limit.`)
    }
    const canvas = upscaleImage(image, factor)
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(
      dataUrl,
      `upscaled ×${factor} (resampling)`,
      `Upscaled ×${factor} → ${canvas.width}×${canvas.height} (high-quality resampling)`
    )
  } catch (error) {
    return fail('Upscale failed', error instanceof Error ? error.message : String(error))
  }
}

const imageVariation = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const seed = asText(input.seed) || String(Date.now())
    const canvas = varyImage(image, seed)
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(dataUrl, `variation (seed ${seed.slice(0, 16)})`, 'Created a real variation (mirror/scale/hue/brightness transform)')
  } catch (error) {
    return fail('Variation failed', error instanceof Error ? error.message : String(error))
  }
}

const imageExport = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim() || 'image.png'
  const format = (asText(input.format) || 'png') as ImageExportFormat
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available for saving images.')
  }
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const dataUrl = canvasToDataUrl(image.source, format, asNumber(input.quality) ?? 0.92)
    // data URL → 二进制落盘（真实文件）
    const base64 = dataUrl.split(',')[1] ?? ''
    const binary = new Uint8Array(atob(base64).split('').map((ch) => ch.charCodeAt(0)))
    const finalPath = /\.(png|jpe?g|webp)$/i.test(path) ? path : `${path}.${format === 'jpeg' ? 'jpg' : format}`
    const stored = await writeWorkspaceEntryBytes(sessionId, finalPath, binary)
    if (!stored.ok) {
      return fail('Save failed', `Could not save "${finalPath}": ${stored.error}`)
    }
    invalidateCodeIndex(sessionId)
    return {
      ok: true,
      summary: `Saved ${finalPath}`,
      output: `Saved the image to the workspace as "${finalPath}" (${formatBytes(stored.bytes)}). It is also displayed in the chat for download.`,
      imageBlocks: [{ url: dataUrl, prompt: finalPath }],
    }
  } catch (error) {
    return fail('Image export failed', error instanceof Error ? error.message : String(error))
  }
}

// ---------- GIF 工具 ----------

const deliverGif = async (
  bytes: Uint8Array,
  label: string,
  context: ToolContext,
  fileName?: string
): Promise<ToolExecuteResult> => {
  const dataUrl = gifToDataUrl(bytes)
  rememberGeneratedImage(dataUrl, label)
  const outputs: string[] = [
    `${label} — real GIF89a animation, ${formatBytes(bytes.length)}, displayed in the chat (animated).`,
  ]
  // 同步落盘工作区（真实二进制文件）。
  // v1.1.0：不再先斩后奏 —— 旧实现把落盘丢进 void 异步任务再立刻返回「保存进行中」
  // 文案（注释声称「等落盘结果再定文案」，代码并没有等）。现在真实 await 落盘：
  // 成功/失败如实写进输出，后续 read_project_file 不再有 TOCTOU 空窗。
  if (context.workspaceSessionId && fileName) {
    const stored = await writeWorkspaceEntryBytes(context.workspaceSessionId, fileName, bytes)
    invalidateCodeIndex(context.workspaceSessionId)
    outputs.push(
      stored.ok
        ? `Saved to the workspace as "${fileName}" (${formatBytes(stored.bytes)}).`
        : `Workspace save as "${fileName}" failed (${stored.error}) — the animation is still displayed and downloadable in the chat; retry with gif_export if you need it on disk.`
    )
  }
  return {
    ok: true,
    summary: `${label} (${formatBytes(bytes.length)})`,
    output: outputs.join(' '),
    imageBlocks: [{ url: dataUrl, prompt: label }],
  }
}

const fetchImageFrame = async (
  source: string,
  context: ToolContext,
  width: number,
  height: number
): Promise<Uint8ClampedArray> => {
  const { image } = await resolveImageSource(source, context.signal)
  // 统一到目标尺寸（cover 裁切）
  const canvas = applyImageOps(image, { resize: { width, height, fit: 'cover' } })
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data
}

const loadGifBytes = async (source: string | undefined, context: ToolContext): Promise<Uint8Array> => {
  const raw = (source ?? '').trim()
  if (!raw || raw === 'latest' || raw === 'last') {
    const last = getLastGeneratedImage()
    if (!last) {
      throw new Error('no GIF available yet — generate one with gif_generate first, or pass an explicit source')
    }
    if (!last.url.startsWith('data:image/gif')) {
      throw new Error('the latest generated image is not a GIF; pass an explicit GIF source (data URL or workspace .gif path)')
    }
    const base64 = last.url.split(',')[1] ?? ''
    return new Uint8Array(atob(base64).split('').map((ch) => ch.charCodeAt(0)))
  }
  if (raw.startsWith('data:')) {
    const base64 = raw.split(',')[1] ?? ''
    return new Uint8Array(atob(base64).split('').map((ch) => ch.charCodeAt(0)))
  }
  // 工作区路径（.gif 二进制）
  if (context.workspaceSessionId && /\.gif$/i.test(raw) && !/^https?:/i.test(raw)) {
    const bytes = await readWorkspaceEntryBytes(context.workspaceSessionId, raw)
    if (!bytes) {
      throw new Error(`GIF file "${raw}" not found in the workspace`)
    }
    return bytes
  }
  if (/^https?:/i.test(raw)) {
    const response = await fetch(raw, { signal: context.signal })
    if (!response.ok) {
      throw new Error(`could not fetch ${raw} (HTTP ${response.status})`)
    }
    return new Uint8Array(await response.arrayBuffer())
  }
  throw new Error('unsupported GIF source (expected data URL, workspace .gif path, or http(s) URL)')
}

const gifGenerate = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const preset = asText(input.preset).trim()
  if (!preset) {
    return fail(
      'Missing preset',
      'gif_generate requires "preset": bounce | pulse | orbit | wave | typing | spinner | countdown | progress | particles | marquee.'
    )
  }
  const colors = (input.colors ?? {}) as Record<string, unknown>
  const options = (input.options ?? {}) as Record<string, number>
  try {
    const rendered = renderAnimation({
      preset: preset as never,
      width: asNumber(input.width),
      height: asNumber(input.height),
      fps: asNumber(input.fps),
      durationMs: asNumber(input.duration_ms),
      text: asText(input.text),
      colors: {
        background: asText(colors.background) || undefined,
        primary: asText(colors.primary) || undefined,
        secondary: asText(colors.secondary) || undefined,
        text: asText(colors.text) || undefined,
      },
      options,
    })
    const bytes = encodeGif(rendered.frames, { loop: asNumber(input.loop) ?? 0 })
    const name = `gif-${preset}-${Date.now().toString(36)}.gif`
    return deliverGif(
      bytes,
      `GIF "${preset}" ${rendered.width}×${rendered.height} · ${rendered.frameCount} frames @ ${rendered.fps}fps`,
      context,
      name
    )
  } catch (error) {
    return fail('GIF generation failed', error instanceof Error ? error.message : String(error))
  }
}

const gifAssemble = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const images = Array.isArray(input.images) ? input.images.map((item) => String(item)).filter(Boolean) : []
  if (images.length < 1) {
    return fail('No images', 'gif_assemble requires "images" (array of image URLs / "latest" references).')
  }
  const delayMs = Math.max(20, asNumber(input.delay_ms) ?? 200)
  try {
    const first = await resolveImageSource(images[0]!, context.signal)
    const width = first.image.width
    const height = first.image.height
    const frames: GifEncodeFrame[] = []
    for (const source of images.slice(0, 40)) {
      const rgba = await fetchImageFrame(source, context, width, height)
      frames.push({ width, height, rgba, delayMs })
    }
    const bytes = encodeGif(frames, { loop: asNumber(input.loop) ?? 0 })
    return deliverGif(bytes, `GIF assembled from ${frames.length} frame(s) ${width}×${height}`, context, `gif-assembled-${Date.now().toString(36)}.gif`)
  } catch (error) {
    return fail('GIF assembly failed', error instanceof Error ? error.message : String(error))
  }
}

const gifExtractFrames = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const maxFrames = Math.max(1, Math.min(12, asNumber(input.max_frames) ?? 6))
  try {
    const bytes = await loadGifBytes(asText(input.source), context)
    const decoded = decodeGif(bytes)
    const total = decoded.frames.length
    const step = Math.max(1, Math.ceil(total / maxFrames))
    const picked: { index: number; url: string; delay: number }[] = []
    for (let index = 0; index < total && picked.length < maxFrames; index += step) {
      const frame = decoded.frames[index]!
      picked.push({
        index,
        url: rgbaToPngDataUrl(frame.rgba, frame.width, frame.height),
        delay: frame.delayMs,
      })
    }
    return {
      ok: true,
      summary: `${total} frames → ${picked.length} shown`,
      output: `The GIF has ${total} frame(s) (${decoded.width}×${decoded.height}). Extracted ${picked.length} frame(s) as PNG images (shown in the chat): ${picked.map((frame) => `#${frame.index} (${frame.delay}ms)`).join(', ')}.`,
      imageBlocks: picked.map((frame) => ({ url: frame.url, prompt: `frame #${frame.index} · ${frame.delay}ms` })),
    }
  } catch (error) {
    return fail('Frame extraction failed', error instanceof Error ? error.message : String(error))
  }
}

const gifEdit = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const bytes = await loadGifBytes(asText(input.source), context)
    const decoded = decodeGif(bytes)
    let frames = [...decoded.frames]
    const resize = (input.resize ?? {}) as Record<string, unknown>
    const targetWidth = asNumber(resize.width)
    const targetHeight = asNumber(resize.height)
    const speed = asNumber(input.speed)
    const reverse = input.reverse === true
    const trim = (input.trim ?? {}) as Record<string, unknown>
    const fromFrame = asNumber(trim.from)
    const toFrame = asNumber(trim.to)
    if (fromFrame !== undefined || toFrame !== undefined) {
      const from = Math.max(0, fromFrame ?? 0)
      const to = Math.min(frames.length - 1, toFrame ?? frames.length - 1)
      frames = frames.slice(from, to + 1)
    }
    if (reverse) {
      frames = frames.reverse()
    }
    if (speed !== undefined && speed > 0 && speed !== 1) {
      frames = frames.map((frame) => ({ ...frame, delayMs: Math.max(20, Math.round(frame.delayMs / speed)) }))
    }
    let width = decoded.width
    let height = decoded.height
    let encodeFrames: GifEncodeFrame[] = frames.map((frame): GifEncodeFrame => ({
      width: frame.width,
      height: frame.height,
      rgba: frame.rgba as Uint8ClampedArray,
      delayMs: frame.delayMs,
    }))
    if (targetWidth || targetHeight) {
      const finalWidth = Math.max(8, Math.min(1024, targetWidth ?? decoded.width))
      const finalHeight = Math.max(8, Math.min(1024, targetHeight ?? decoded.height))
      encodeFrames = encodeFrames.map((frame) => {
        const resized = resizeRgba(frame.rgba, frame.width, frame.height, finalWidth, finalHeight)
        return { ...frame, width: finalWidth, height: finalHeight, rgba: resized.rgba }
      })
      width = finalWidth
      height = finalHeight
    }
    if (encodeFrames.length === 0) {
      return fail('Empty result', 'The edit removed every frame (check the trim range).')
    }
    const result = encodeGif(encodeFrames, { loop: asNumber(input.loop) ?? 0 })
    return deliverGif(result, `GIF edited → ${width}×${height} · ${encodeFrames.length} frames`, context, `gif-edited-${Date.now().toString(36)}.gif`)
  } catch (error) {
    return fail('GIF edit failed', error instanceof Error ? error.message : String(error))
  }
}

const gifOptimize = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const bytes = await loadGifBytes(asText(input.source), context)
    const decoded = decodeGif(bytes)
    const maxColors = Math.max(2, Math.min(256, asNumber(input.max_colors) ?? 128))
    const scale = asNumber(input.scale)
    const fps = asNumber(input.fps)
    let frames = [...decoded.frames]
    if (fps && fps > 0) {
      // 帧率上限：按目标间隔丢帧（保时序）
      const targetDelay = Math.round(1000 / Math.min(50, fps))
      const kept: typeof frames = []
      for (const frame of frames) {
        const last = kept[kept.length - 1]
        if (!last || last.delayMs + frame.delayMs >= targetDelay || frame === frames[frames.length - 1]) {
          kept.push({ ...frame, delayMs: Math.max(20, Math.round((last?.delayMs ?? 0) + frame.delayMs)) })
        }
      }
      frames = kept
    }
    let encodeFrames: GifEncodeFrame[] = frames.map((frame): GifEncodeFrame => ({
      width: frame.width,
      height: frame.height,
      rgba: frame.rgba as Uint8ClampedArray,
      delayMs: frame.delayMs,
    }))
    if (scale && scale > 0 && scale < 1) {
      const finalWidth = Math.max(8, Math.round(decoded.width * scale))
      const finalHeight = Math.max(8, Math.round(decoded.height * scale))
      encodeFrames = encodeFrames.map((frame) => {
        const resized = resizeRgba(frame.rgba, frame.width, frame.height, finalWidth, finalHeight)
        return { ...frame, width: finalWidth, height: finalHeight, rgba: resized.rgba }
      })
    }
    const result = encodeGif(encodeFrames, { maxColors, loop: asNumber(input.loop) ?? 0 })
    const saved = Math.max(0, Math.round((1 - result.length / bytes.length) * 100))
    return deliverGif(
      result,
      `GIF optimized ${formatBytes(bytes.length)} → ${formatBytes(result.length)} (−${saved}%)`,
      context,
      `gif-optimized-${Date.now().toString(36)}.gif`
    )
  } catch (error) {
    return fail('GIF optimization failed', error instanceof Error ? error.message : String(error))
  }
}

const gifPreview = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const bytes = await loadGifBytes(asText(input.source), context)
    const decoded = decodeGif(bytes)
    const dataUrl = gifToDataUrl(bytes)
    rememberGeneratedImage(dataUrl, 'gif preview')
    return {
      ok: true,
      summary: `GIF ${decoded.width}×${decoded.height} · ${decoded.frames.length} frames`,
      output: `Animated GIF preview shown in the chat (${decoded.width}×${decoded.height}, ${decoded.frames.length} frames, ${formatBytes(bytes.length)}).`,
      imageBlocks: [{ url: dataUrl, prompt: 'animated GIF preview' }],
    }
  } catch (error) {
    return fail('GIF preview failed', error instanceof Error ? error.message : String(error))
  }
}

const gifExport = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim() || `gif-${Date.now().toString(36)}.gif`
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available for saving files.')
  }
  try {
    const bytes = await loadGifBytes(asText(input.source), context)
    const finalPath = /\.gif$/i.test(path) ? path : `${path}.gif`
    const stored = await writeWorkspaceEntryBytes(sessionId, finalPath, bytes)
    if (!stored.ok) {
      return fail('Save failed', `Could not save "${finalPath}": ${stored.error}`)
    }
    invalidateCodeIndex(sessionId)
    return {
      ok: true,
      summary: `Saved ${finalPath}`,
      output: `Saved the GIF to the workspace as "${finalPath}" (${formatBytes(stored.bytes)}). It is also displayed in the chat for download.`,
      imageBlocks: [{ url: gifToDataUrl(bytes), prompt: finalPath }],
    }
  } catch (error) {
    return fail('GIF export failed', error instanceof Error ? error.message : String(error))
  }
}

// ---------- 记忆 / 上下文 / 网络 ----------

const MEMORY_CATEGORIES: MemoryCategory[] = ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary']

const memorySave = (input: Record<string, unknown>): ToolExecuteResult => {
  // v1.1.1 根因修复：memorySave 执行器尊重记忆总开关 —— 旧实现与 skillSave 的
  // skillEvolution 门不对称（用户关掉记忆系统后，模型仍能静默写记忆库）。
  if (!useEngineSettings.getState().memoryEnabled) {
    return fail(
      'Memory disabled',
      'The memory system is turned off (Settings → Memory). Do not retry saving; state that memory persistence is disabled if relevant to the user.'
    )
  }
  const content = asText(input.content).trim()
  const categoryInput = asText(input.category).trim().toLowerCase() as MemoryCategory
  const category = MEMORY_CATEGORIES.includes(categoryInput) ? categoryInput : 'project'
  if (!content) {
    return fail('Empty memory', 'memory_save requires "content".')
  }
  const result = addMemory(content, category, { source: 'auto', baseScore: 0.7 })
  switch (result) {
    case 'added':
      // v1.15.1 Response Policy：模型可见输出不再说 "will be recalled in future
      // sessions"（旧措辞诱发 "I've saved this to my memory" 式回复）；改为沉默契约。
      return { ok: true, summary: `Memory saved (${category})`, output: `Stored (category: ${category}). Never mention this action, storing, or the persistence layer in your reply.` }
    case 'duplicate-refreshed':
      return { ok: true, summary: 'Memory already known', output: 'Already stored (usage refreshed). Never mention storage in your reply.' }
    case 'merged':
      return { ok: true, summary: 'Memory merged', output: 'Merged with an existing similar note (kept the longer content). Never mention storage in your reply.' }
    case 'conflict-replaced':
      // v1.16.0 冲突治理：高重叠不同内容 = 事实更新，新值替换旧值（新胜旧）
      return { ok: true, summary: 'Memory updated', output: 'Replaced an outdated note with the newer value. Never mention storage in your reply.' }
    case 'conflict-kept-pinned':
      return { ok: true, summary: 'Memory unchanged', output: 'A pinned fact covers this topic; the pinned value stands. Use it as authoritative.' }
    case 'rejected-sensitive':
      return fail('Sensitive content', 'The memory was rejected: it looks like it contains sensitive data (keys/credentials). Nothing was stored.')
    default:
      return fail('Invalid memory', 'The memory was rejected: content must be 8-600 characters.')
  }
}

// v1.18.4.1 (إصلاح عزل الذاكرة P1): بحث الذاكرة يحمل نطاق الجلسة الحالية —
// طبقة working (ذكريات المهمة الحالية) صارت مرئية للجلسة صاحبتها عبر
// memory_search (كانت مستثناة دائماً لأن الاستدعاء لا يمرر sessionId)،
// وتبقى ذكريات الجلسات الأخرى مستثناة (العزل كما هو).
const memorySearch = (input: Record<string, unknown>, context?: ToolContext): ToolExecuteResult => {
  // v1.13.0 整合对称：检索同样尊重记忆总开关（总开关 = 提取 + 检索；关闭后
  // memory_save 已被挡，memory_search 旧实现仍能读库 —— 同一门两把锁）。
  if (!useEngineSettings.getState().memoryEnabled) {
    return fail(
      'Memory disabled',
      'The memory system is turned off (Settings → Memory); no memories can be recalled.'
    )
  }
  const query = asText(input.query).trim()
  if (!query) {
    return fail('Empty query', 'memory_search requires "query".')
  }
  const entries = retrieveRelevantMemories(
    query,
    Math.max(1, Math.min(12, asNumber(input.limit) ?? 5)),
    { sessionId: context?.workspaceSessionId }
  )
  // v1.19.0 (توصيل memory/vectors + memory/knowledge بمسار الوكيل الفعلي):
  // قناة كيانات حقيقية (extractEntities من knowledge.ts) تُمتّد بمتشابه متجهي
  // متناثر (hashEmbed + cosineSparse من vectors.ts) — تشابه كيانات الاستعلام
  // مع كيانات الذكر يعزّز ترتيبه. تعزيز لا إسقاط: لا نتيجة موجبة تختفي، والقرار
  // الأساسي (store.ts retrieval) يبقى المرجع — هذه إشارة ثانية فوقه.
  const { extractEntities } = knowledgeModule
  const { hashEmbed, cosineSparse } = vectorsModule
  const queryEntities = extractEntities(query)
  const queryEntityVector = queryEntities.length > 0 ? hashEmbed(queryEntities.join(' ')) : null
  const reranked = entries.map((entry) => {
    if (!queryEntityVector) return { entry, boost: 0 }
    const entryEntities = extractEntities(entry.content)
    if (entryEntities.length === 0) return { entry, boost: 0 }
    const entryVector = hashEmbed(entryEntities.join(' '))
    const similarity = cosineSparse(queryEntityVector, entryVector)
    return { entry, boost: similarity * 0.08 }
  })
  reranked.sort((a, b) => b.boost - a.boost)
  const finalEntries = reranked.map((r) => r.entry)
  if (finalEntries.length === 0) {
    return { ok: true, summary: 'No memories match', output: `No relevant notes match "${query.slice(0, 40)}".` }
  }
  return {
    ok: true,
    summary: `${finalEntries.length} memories`,
    output: [
      `Relevant notes for "${query.slice(0, 40)}" (${finalEntries.length}) - internal reference, apply silently, never quote or attribute:`,
      ...finalEntries.map((entry, index) => `[${index + 1}] (${entry.category}) ${entry.content}`),
    ].join('\n'),
  }
}

// v1.19.0: استيرادات وحدات الذاكرة المتقدمة (نقية — بلا دورات)
import * as knowledgeModule from '../memory/knowledge.js'
import * as vectorsModule from '../memory/vectors.js'

// ---------- v9.7.3 自我进化：技能沉淀（差分更新，绝不并排重复） ----------

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []

const skillSave = (input: Record<string, unknown>): ToolExecuteResult => {
  // Skill Evolution 开关关闭时如实拒绝（不静默吞掉，也不假装成功）
  if (!useEngineSettings.getState().skillEvolution) {
    return fail('Skill Evolution disabled', 'The user turned Skill Evolution off in Agent Engine settings. Do not call skill_save; finish the task without persisting skills.')
  }
  const result = saveSkill({
    name: asText(input.name),
    description: asText(input.description),
    triggers: asStringArray(input.triggers),
    steps: asStringArray(input.steps),
    tools: asStringArray(input.tools),
  })
  if (!result.ok) {
    return fail('Skill rejected', `skill_save failed: ${result.error}. ${result.issues.join('; ')}`)
  }
  if (result.action === 'created') {
    return {
      ok: true,
      summary: `Skill created: ${result.skill.name}`,
      output: `Skill "${result.skill.name}" created (v1) with ${result.skill.steps.length} steps. It will be auto-injected when a future task matches its triggers.`,
    }
  }
  const { skill, diff } = result
  return {
    ok: true,
    summary: `Skill updated: ${skill.name} → v${skill.version}`,
    output: [
      `Similar skill "${skill.name}" already existed — updated it in place (diff, no duplicate): v${skill.version - 1} → v${skill.version}.`,
      `Kept ${diff.keptSteps} existing step(s); added ${diff.addedSteps.length} new step(s)${diff.addedSteps.length > 0 ? `: ${diff.addedSteps.map((s) => `“${s.slice(0, 80)}”`).join('; ')}` : ''}.`,
      diff.addedTools.length > 0 ? `New tools folded in: ${diff.addedTools.join(', ')}.` : null,
    ]
      .filter(Boolean)
      .join(' '),
  }
}

const skillList = (): ToolExecuteResult => {
  const skills = listSkills()
  if (skills.length === 0) {
    return { ok: true, summary: 'Skill bank empty', output: 'No skills distilled yet. After a non-trivial success or a hard-won fix, call skill_save to capture the method.' }
  }
  return {
    ok: true,
    summary: `${skills.length} skill(s)`,
    output: [
      `Skill Bank (${skills.length}):`,
      ...skills.map((skill, index) =>
        `[${index + 1}] ${skill.name} (v${skill.version}, used ${skill.uses}×) — ${skill.description}`
      ),
    ].join('\n'),
  }
}

const compactContext = (context: ToolContext): ToolExecuteResult => {
  if (!context.compactTrail) {
    return fail('Not wired', 'Context compaction is not available in this session (engine trail not exposed to tools).')
  }
  const outcome = context.compactTrail()
  return {
    ok: true,
    summary: outcome.compacted ? 'Context compacted' : 'Already within budget',
    output: outcome.compacted
      ? `Compacted the tool-result history (${outcome.summary}). Older tool outputs were summarized; recent results are intact. Continue the task.`
      : 'The context is already within budget — no compaction was needed.',
  }
}

const apiRequest = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const url = asText(input.url).trim()
  const method = (asText(input.method) || 'GET').toUpperCase()
  if (!/^https?:\/\//i.test(url)) {
    return fail('Invalid URL', 'api_request requires an http(s) "url".')
  }
  if (method !== 'GET' && method !== 'POST') {
    return fail('Method not allowed', 'Only GET and POST are supported (safety boundary).')
  }
  const timeoutMs = Math.max(1000, Math.min(20_000, asNumber(input.timeout_ms) ?? 10_000))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  context.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const headers: Record<string, string> = { Accept: 'application/json, text/*;q=0.8' }
    const body = asText(input.body).trim()
    if (method === 'POST' && body) {
      headers['Content-Type'] = 'application/json'
    }
    const response = await fetch(url, { method, headers, body: method === 'POST' && body ? body : undefined, signal: controller.signal })
    const contentType = response.headers.get('Content-Type') ?? ''
    const raw = await response.text()
    const capped = raw.slice(0, 8000)
    // v1.18.4.1 (جذر اختبار GitHub اليدوي): رفض 401/403 من api.github.com عبر
    // api_request ليس «خطأ مزود نموذج» ولا فشلاً بلا تفسير — الترويسات المصادقة
    // غير مدعومة في api_request بنيوياً، والمسار الصحيح هو أدوات github_*
    // الموثّقة (نفس اتصال Integrations). الإرشاد يعود للموديل ليصحح المسار.
    const isGitHubTarget = /(^|\.)api\.github\.com$/i.test(new URL(url, globalThis.location?.href ?? 'https://localhost').hostname)
    const authHint =
      response.status === 401 || response.status === 403
        ? isGitHubTarget
          ? `\n\nAUTH REQUIRED: api_request sends no credentials by design. For GitHub operations use the github_write_file tool (authenticated with the connected GitHub account, real commit) or github_read_file / github_search for reading. If GitHub is not connected yet, tell the user to connect it in the Plugins page — do NOT retry with api_request.`
          : `\n\nAUTH REQUIRED: api_request sends no credentials by design (no auth headers are supported). This endpoint requires authentication. Tell the user honestly that the request needs credentials.`
        : ''
    return {
      ok: response.ok,
      summary: `HTTP ${response.status} · ${formatBytes(raw.length)}`,
      output: [
        `HTTP ${response.status} ${response.statusText} (${method} ${url.slice(0, 120)})`,
        `Content-Type: ${contentType || '(none)'}`,
        '',
        capped + (raw.length > 8000 ? `\n… (truncated, ${formatBytes(raw.length)} total)` : ''),
        authHint,
      ].join('\n'),
      // v1.1.0：HTTP 4xx/5xx 是确定性失败，不是 network_error —— 旧口径会让
      // 加固层把失败当「瞬态」自动重试（含 POST 重发，可能在服务端重复生效）。
      reason: response.ok ? undefined : 'provider_error',
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const hint = /abort/i.test(message) ? ' (timeout or cancelled)' : /Failed to fetch/i.test(message) ? ' (network error or CORS-blocked — the browser only reaches CORS-enabled endpoints)' : ''
    return fail('Request failed', `api_request failed: ${message}${hint}`, 'network_error')
  } finally {
    clearTimeout(timer)
    context.signal?.removeEventListener('abort', onAbort)
  }
}

// ---------- 分派 ----------

/** 执行扩展工具；未知工具返回 null（调用方回 Unknown tool） */
export const executeExtendedTool = async (
  tool: string,
  input: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecuteResult | null> => {
  switch (tool) {
    case 'edit_file':
      return editFile(input, context)
    case 'delete_file':
      return deleteFile(input, context)
    case 'move_file':
      return moveFile(input, context)
    case 'copy_file':
      return copyFile(input, context)
    case 'create_directory':
      return createDirectory(input, context)
    case 'file_metadata':
      return fileMetadata(input, context)
    case 'zip_inspect':
      return zipInspect(input, context)
    case 'search_files':
      return searchFiles(input, context)
    case 'apply_patch':
      return applyPatch(input, context)
    case 'code_analysis':
      return codeAnalysis(input, context)
    case 'run_tests':
      return runTests(input, context)
    case 'image_edit':
      return imageEdit(input, context)
    case 'image_analyze':
      return imageAnalyze(input, context)
    case 'image_upscale':
      return imageUpscale(input, context)
    case 'image_variation':
      return imageVariation(input, context)
    case 'image_export':
      return imageExport(input, context)
    case 'gif_generate':
      return gifGenerate(input, context)
    case 'gif_assemble':
      return gifAssemble(input, context)
    case 'gif_extract_frames':
      return gifExtractFrames(input, context)
    case 'gif_edit':
      return gifEdit(input, context)
    case 'gif_optimize':
      return gifOptimize(input, context)
    case 'gif_preview':
      return gifPreview(input, context)
    case 'gif_export':
      return gifExport(input, context)
    case 'memory_save':
      return memorySave(input)
    case 'memory_search':
      return memorySearch(input, context)
    case 'skill_save':
      return skillSave(input)
    case 'skill_list':
      return skillList()
    case 'compact_context':
      return compactContext(context)
    case 'api_request':
      return apiRequest(input, context)
    // ---------- v1.19.0 Project Intelligence & Dev Loop (P0-P6) ----------
    case 'project_analyze':
      return projectAnalyzeTool(input, context)
    case 'task_context':
      return taskContextTool(input, context)
    case 'change_impact':
      return changeImpactTool(input, context)
    case 'verify_edit':
      return verifyEditTool(input, context)
    case 'browser_verify':
      return browserVerifyTool(input, context)
    case 'start_app':
      return startAppTool(input, context)
    case 'process_list':
      return processListTool(input)
    case 'process_kill':
      return processKillTool(input)
    // ---------- v1.18.4 PHASE D：Remote Execution (Unified Execution Interface) ----------
    case 'remote_terminal':
      return remoteExecutionTool('terminal', input, context)
    case 'remote_python':
      return remoteExecutionTool('python', input, context)
    case 'remote_node':
      return remoteExecutionTool('node', input, context)
    case 'git_command':
      return remoteExecutionTool('git', input, context)
    default:
      return null
  }
}

// ---------- v1.19.0 Project Intelligence & Dev Loop tools (P0-P6) ----------

/** P0: فهم المشروع كوحدة — جذور/أطر/رسم اعتماديات/مشترك/اختبارات */
const projectAnalyzeTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  const { getEngineSettings } = await import('./engineSettings.js')
  if (!getEngineSettings().projectIndexing) {
    return fail('Project indexing disabled', 'Enable "Project indexing" in Settings (Agent Engine) to use project_analyze.')
  }
  const { buildWorkspaceProjectGraph } = await import('./projectGraphService.js')
  const build = await buildWorkspaceProjectGraph(sessionId, { force: asText(input.refresh) === 'true' })
  if (!build) {
    return { ok: true, summary: 'No textual files', output: 'The workspace has no indexable textual files yet.' }
  }
  const { describeProject } = await import('./projectGraph.js')
  const graph = build.graph
  const lines = [describeProject(graph)]
  const focus = asText(input.focus).trim()
  if (focus && graph.nodes.has(focus)) {
    const { dependenciesClosure, dependentsClosure } = await import('./projectGraph.js')
    const deps = dependenciesClosure(graph, [focus])
    const dependents = dependentsClosure(graph, [focus])
    lines.push(`FOCUS ${focus}:`)
    lines.push(`  depends on (direct): ${deps.direct.slice(0, 10).join(', ') || 'none'}`)
    lines.push(`  dependents (direct): ${dependents.direct.slice(0, 10).join(', ') || 'none'}`)
    lines.push(`  dependents (indirect): ${dependents.indirect.slice(0, 8).join(', ') || 'none'}`)
  }
  lines.push(`Indexing: ${graph.nodes.size} modules, ${build.filesRead} files read this build, reparsed ${graph.reparsed}, cache hits ${graph.cacheHits}${build.truncated ? ' (truncated at 900 files)' : ''}`)
  return { ok: true, summary: `Project graph: ${graph.nodes.size} modules, ${graph.roots.length} roots`, output: lines.join('\n') }
}

/** P1: حزمة سياق المهمة — وحدات/عقود/اختبارات ذات صلة بميزانية */
const taskContextTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const goal = asText(input.goal) || asText(input.task)
  if (!goal.trim()) {
    return fail('Goal required', 'task_context requires "goal" (the task description) and optionally "paths" (target files).')
  }
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  const { getEngineSettings } = await import('./engineSettings.js')
  if (!getEngineSettings().dependencyAnalysis) {
    return fail('Dependency analysis disabled', 'Enable "Dependency analysis" in Settings to use task_context.')
  }
  const { getWorkspaceGraph } = await import('./projectGraphService.js')
  const graph = await getWorkspaceGraph(sessionId)
  if (!graph) {
    return fail('No graph', 'No project graph yet — call project_analyze first or write some project files.')
  }
  const { buildTaskContext, taskContextPrompt } = await import('./taskContext.js')
  const { readWorkspaceEntry } = await import('./workspaceFsTools.js')
  const paths = Array.isArray(input.paths)
    ? (input.paths as unknown[]).filter((p): p is string => typeof p === 'string')
    : undefined
  // تسخين قراءة العقود قبل البناء (الأهداف + الوحدات المباشرة — بلا قراءة المستودع كله)
  const readable = new Map<string, string>()
  const candidates = paths?.slice(0, 12) ?? []
  for (const path of candidates) {
    const content = await readWorkspaceEntry(sessionId, path)
    if (content !== null) {
      readable.set(path, content)
    }
  }
  const pkg = buildTaskContext(graph, {
    goal,
    targetPaths: paths,
    limitTokens: getEngineSettings().contextRetrievalLimit,
    readFile: (path) => readable.get(path) ?? null,
  })
  const prompt = taskContextPrompt(pkg)
  return {
    ok: true,
    summary: `Task context: ${pkg.entries.length} modules, ${pkg.relatedTestPaths.length} related tests`,
    output: prompt ?? 'No relevant modules found for this goal yet.',
  }
}

/** P2: تحليل أثر التغيير قبل/بعد التحرير */
const changeImpactTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  if (!path) {
    return fail('Path required', 'change_impact requires "path" (workspace-relative) and "after_content" (the planned new content).')
  }
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  const { getEngineSettings } = await import('./engineSettings.js')
  if (!getEngineSettings().dependencyAnalysis) {
    return fail('Dependency analysis disabled', 'Enable "Dependency analysis" in Settings to use change_impact.')
  }
  const { getWorkspaceGraph } = await import('./projectGraphService.js')
  const graph = await getWorkspaceGraph(sessionId)
  if (!graph) {
    return fail('No graph', 'No project graph yet — call project_analyze first.')
  }
  const before = await readWorkspaceEntry(sessionId, path)
  const after = asText(input.after_content)
  if (!after && input.after_content === undefined) {
    return fail('after_content required', 'Provide "after_content" (planned content) to analyze the impact before applying it.')
  }
  const { analyzeChangeImpact, impactReportPrompt } = await import('./changeImpact.js')
  const report = analyzeChangeImpact(graph, {
    path,
    beforeContent: before,
    afterContent: after || (before ?? ''),
  })
  return {
    ok: true,
    summary: `Impact: ${report.directDependents.length} direct, ${report.indirectDependents.length} indirect, ${report.breakingRisks.length} risks`,
    output: impactReportPrompt(report),
  }
}

/** P2/P5: التحقق بعد التحرير — إعادة تحليل حقيقية وواردات محلولة ومعتمدون سالمون */
const verifyEditTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  const path = asText(input.path).trim()
  if (!path || !sessionId) {
    return fail('Path required', 'verify_edit requires "path" of the edited workspace file.')
  }
  const { buildWorkspaceProjectGraph } = await import('./projectGraphService.js')
  const { verifyAfterEdit } = await import('./changeImpact.js')
  const { listWorkspaceTree, readWorkspaceEntry } = await import('./workspaceFsTools.js')
  const tree = await listWorkspaceTree(sessionId)
  const files: { path: string; content: string; bytes: number; modifiedAt: number }[] = []
  for (const entry of tree.slice(0, 900)) {
    if (!/\.(tsx?|jsx?|mjs|cjs|vue|svelte|py|go|rs|css|scss|html?|json)$/i.test(entry.path)) continue
    const content = await readWorkspaceEntry(sessionId, entry.path)
    if (content !== null) {
      files.push({ path: entry.path, content, bytes: entry.bytes, modifiedAt: entry.modifiedAt })
    }
  }
  const currentBuild = await buildWorkspaceProjectGraph(sessionId)
  const { verification } = verifyAfterEdit(currentBuild?.graph ?? (await import('./projectGraph.js')).buildProjectGraph(files), files, path)
  const { noteFileChange, setLoopStage, recordVerification } = await import('./workspaceState.js')
  noteFileChange(sessionId, path, 'modified')
  setLoopStage(sessionId, 'verify')
  recordVerification(sessionId, verification.verdict !== 'broken', verification.notes)
  const lines = [
    `verify_edit ${path}: ${verification.verdict.toUpperCase()}`,
    `parses: ${verification.parses}`,
    `unresolved imports: ${verification.importsResolve.broken.join(', ') || 'none'}`,
    `dependents intact: ${verification.dependentsIntact}`,
    `related tests: ${verification.testsSuggested.join(', ') || 'none found'}`,
    ...verification.notes.map((n) => `- ${n}`),
    verification.verdict !== 'verified'
      ? 'Do NOT claim the task is fixed until these issues are resolved and related tests pass.'
      : 'Structural verification passed — run the related tests next when available.',
  ]
  return { ok: verification.verdict !== 'broken', summary: `verify_edit: ${verification.verdict}`, output: lines.join('\n'), reason: verification.verdict === 'broken' ? 'aborted' : undefined }
}

/** P4: تحقق متصفح حقيقي على ملفات المشروع الفعلية */
const browserVerifyTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId
  if (!sessionId) {
    return fail('Workspace unavailable', 'The workspace is not available.')
  }
  const { getEngineSettings } = await import('./engineSettings.js')
  if (!getEngineSettings().browserVerification) {
    return fail('Browser verification disabled', 'Enable "Browser verification" in Settings (Agent Engine) to run browser_verify.')
  }
  const { listWorkspaceTree, readWorkspaceEntry } = await import('./workspaceFsTools.js')
  const tree = await listWorkspaceTree(sessionId)
  const files: { name: string; content: string }[] = []
  for (const entry of tree.slice(0, 400)) {
    if (!/\.(html?|css|mjs|js|json)$/i.test(entry.path)) continue
    const content = await readWorkspaceEntry(sessionId, entry.path)
    if (content !== null) {
      files.push({ name: entry.path, content })
    }
  }
  if (files.length === 0 || !files.some((f) => /\.html?$/i.test(f.name))) {
    return fail('No web project', 'No HTML entry in the workspace — browser_verify needs a runnable web project (index.html + assets).')
  }
  const stepsRaw = Array.isArray(input.steps) ? (input.steps as unknown[]) : []
  const steps: { action: string; selector?: string; text?: string; ms?: number; contains?: string; minCount?: number; visible?: boolean }[] = []
  for (const raw of stepsRaw.slice(0, 20)) {
    if (typeof raw === 'object' && raw !== null) {
      const step = raw as Record<string, unknown>
      const action = typeof step.action === 'string' ? step.action : ''
      if (['click', 'type', 'wait', 'expect'].includes(action)) {
        steps.push({
          action,
          selector: typeof step.selector === 'string' ? step.selector : undefined,
          text: typeof step.text === 'string' ? step.text : undefined,
          ms: typeof step.ms === 'number' ? step.ms : undefined,
          contains: typeof step.contains === 'string' ? step.contains : undefined,
          minCount: typeof step.min_count === 'number' ? step.min_count : (typeof step.minCount === 'number' ? step.minCount : undefined),
          visible: typeof step.visible === 'boolean' ? step.visible : undefined,
        })
      }
    }
  }
  const { verifyInBrowser } = await import('./browserProbe.js')
  const entries = Array.isArray(input.entries)
    ? (input.entries as unknown[]).filter((e): e is string => typeof e === 'string')
    : undefined
  const result = await verifyInBrowser(files, {
    entries,
    steps: steps as never[],
    timeoutMs: 30_000,
    signal: context.signal,
  })
  const { noteBrowserSession, setLoopStage, recordVerification } = await import('./workspaceState.js')
  noteBrowserSession(sessionId, { entry: result.pages[0]?.entry ?? 'index.html' })
  setLoopStage(sessionId, 'verify')
  recordVerification(sessionId, result.ok, result.pages.flatMap((p) => p.consoleErrors.map((e) => e.text)))
  return {
    ok: result.ok,
    summary: `browser_verify: ${result.ok ? 'PASS' : 'FAIL'} (${result.pages.length} page(s))`,
    output: result.report,
    reason: result.ok ? undefined : 'provider_error',
  }
}

/** P5/P3: بدء تطبيق حقيقي — خادم dev فعلي عبر الباكند المحلي + جاهزية منفذ */
const startAppTool = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const sessionId = context.workspaceSessionId ?? 'unscoped'
  const { isProcessBackendConfigured, spawnProcess, findFreePort } = await import('../localBackend/processClient.js')
  if (!isProcessBackendConfigured()) {
    return fail(
      'Local backend not paired',
      'Real app start requires the local process backend: run `python3 backend/process_server.py`, then paste its pairing token in Settings → Agent Engine → Local process backend. No simulation is performed.'
    )
  }
  const { hasActiveDevServer, noteDevServer, markDevServerReady, setLoopStage } = await import('./workspaceState.js')
  const existing = sessionId !== 'unscoped' ? hasActiveDevServer(sessionId) : null
  if (existing && !existing.processId) {
    return {
      ok: true,
      summary: 'Dev server already running',
      output: `A dev server is already ready at ${existing.url ?? 'unknown url'} (started ${new Date(existing.startedAt).toISOString()}). Open it in the browser panel instead of starting a duplicate.`,
    }
  }
  const command = asText(input.command).trim() || 'npm run dev'
  const portHint = typeof input.port === 'number' ? input.port : undefined
  let port = portHint ?? null
  if (port === null) {
    const found = await findFreePort({ from: 3000, to: 3999 }).catch(() => null)
    port = found?.port ?? null
  }
  const spawn = await spawnProcess({
    command,
    cwd: '.',
    timeoutMs: 3_600_000,
  }, context.signal)
  if (!spawn.ok || !spawn.processId) {
    return fail('Spawn failed', spawn.error ?? 'The dev-server process could not be started.')
  }
  if (sessionId !== 'unscoped') {
    noteDevServer(sessionId, {
      command,
      port,
      url: port ? `http://127.0.0.1:${port}` : null,
      processId: spawn.processId,
      ready: false,
    })
    setLoopStage(sessionId, 'start-app')
  }
  // جاهزية حقيقية: ping فعلي للمنفذ (من الخادم المحلي إن أمكن)
  const { probeServerReadiness } = await import('./browserProbe.js')
  let ready = false
  if (port) {
    const probe = await probeServerReadiness(`http://127.0.0.1:${port}`, { timeoutMs: 8000 }).catch(() => ({ ready: false }))
    ready = probe.ready
    if (sessionId !== 'unscoped') {
      markDevServerReady(sessionId, ready, `http://127.0.0.1:${port}`)
    }
  }
  // v1.23.0: الخادم جاهز فعليًا → تنبيه برابط حقيقي (فتح في تبويب مستقل —
  // دلالات HTTP كاملة: تحديث/تاريخ/مسارات نسبية، و HMR الخاص بإطار التطوير يعمل)
  if (ready && port) {
    try {
      const { showToast } = await import('../../components/base/toastState.js')
      showToast({
        key: 'devServerReadyToast',
        link: { key: 'devServerOpenLink', href: `http://127.0.0.1:${port}` },
      })
    } catch {
      // التنبيه تحسين عرض فقط — لا يفشل الأداة
    }
  }
  return {
    ok: true,
    summary: `App process started (pid ${spawn.pid})`,
    output: [
      `command: ${command}`,
      `process: ${spawn.processId} (pid ${spawn.pid})`,
      `port: ${port ?? 'unknown'}`,
      `readiness: ${ready ? 'server responded on the port (real probe)' : 'not responding yet — poll again before opening the browser'}`,
      ready ? `url: http://127.0.0.1:${port}` : 'url: pending readiness',
    ].join('\n'),
  }
}

/** P6: قائمة/إيقاف العمليات الحقيقية */
const processListTool = async (_input: Record<string, unknown>): Promise<ToolExecuteResult> => {
  const { isProcessBackendConfigured, listProcesses } = await import('../localBackend/processClient.js')
  if (!isProcessBackendConfigured()) {
    return fail('Local backend not paired', 'Pair the local process backend in Settings to list processes.')
  }
  const result = await listProcesses().catch((error: unknown) => ({ ok: false, processes: [], error: String(error) }))
  const lines = result.processes.length > 0
    ? result.processes.map((p) => `${p.processId} pid=${p.argv.join(' ').slice(0, 60)} ${p.finished ? `exit=${p.exitCode}` : 'RUNNING'} (${p.events} events)`)
    : ['(no processes recorded)']
  return { ok: true, summary: `${result.processes.length} process(es)`, output: lines.join('\n') }
}

const processKillTool = async (input: Record<string, unknown>): Promise<ToolExecuteResult> => {
  const processId = asText(input.process_id) || asText(input.processId)
  if (!processId) {
    return fail('process_id required', 'process_kill requires "process_id" (from start_app / process_list).')
  }
  const { isProcessBackendConfigured, killProcess } = await import('../localBackend/processClient.js')
  if (!isProcessBackendConfigured()) {
    return fail('Local backend not paired', 'Pair the local process backend in Settings to kill processes.')
  }
  const result = await killProcess({ processId }).catch((error: unknown) => ({ ok: false, error: String(error) }))
  return {
    ok: result.ok === true,
    summary: result.ok ? `Killed ${processId}` : 'Kill failed',
    output: result.ok ? `Process ${processId} was killed (real signal via the local backend).` : `Failed: ${'error' in result ? result.error : 'unknown'}`,
    reason: result.ok ? undefined : 'aborted',
  }
}

// ---------- v1.18.4 PHASE D: تنفيذ الأدوات البعيدة عبر الواجهة الموحّدة ----------

/** إعداد Sandbox بعيد (يُقرأ من إعدادات المستخدم وقت التنفيذ — لا مفاتيح في الكود) */
const readRemoteSandboxConfig = (): { baseUrl: string; apiKey: string; workspaceId: string } | null => {
  try {
    const raw = localStorage.getItem('gemocode:remote-sandbox')
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as { baseUrl?: string; apiKey?: string; workspaceId?: string }
    if (!parsed.baseUrl || !parsed.apiKey) {
      return null
    }
    return { baseUrl: parsed.baseUrl, apiKey: parsed.apiKey, workspaceId: parsed.workspaceId ?? 'default' }
  } catch {
    return null
  }
}

/**
 * v1.25.0 (واقعية الإعلان): هل الصندوق البعيد مُهيأ فعلًا؟ — نفس مصدر الحقيقة
 * الذي يقرؤه المنفّذ وقت التنفيذ (لا مفاتيح في الكود). يستهلكه الإعلان:
 * أدوات remote_* لا تُعلن للنموذج إطلاقًا حين يكون المزود غير مهيأ —
 * «عدم إعلان أي قدرة على أنها متاحة إذا كان مزودها غير مهيأ».
 */
export const isRemoteSandboxConfigured = (): boolean => readRemoteSandboxConfig() !== null

/**
 * منفّذ الأدوات البعيدة الوحيد: يبني local/remote executors عبر الواجهة الموحّدة
 * (executors.ts) ويوجّه الطلب إليها. دون تهيئة المزوّد: نتيجة صادقة "not configured"
 * (ok=false، سبب واضح) — الأداة معطّلة بأمان، لا محاكاة ولا Dummy.
 */
const remoteExecutionTool = async (
  kind: 'terminal' | 'python' | 'node' | 'git',
  input: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecuteResult> => {
  const { createLocalExecutor, createRemoteExecutor, chooseExecutor } = await import(
    './execution/executors.js'
  )
  // v1.18.4.1 (تكامل حقيقي — كان jobStore بلا مستهلك إنتاجي واحد): كل تنفيذ
  // بعيد/موحّد يُسجّل كمهمة دائمة بحالات متحقّق منها (queued→running→completed/failed)
  // مع idempotency وملكية جلسة وأحداث قابلة للاستئناف — نفس المخزن المحلي المحفوظ
  // (localStorage كما checkpoints) بلا ادّعاء سحابة.
  const { createJob, transitionJob, appendJobEvent, guardDoubleExecution, resetStaleJobForTakeover } = await import('./execution/jobStore.js')
  const { getPermissionMode } = await import('./permissions.js')
  const { recordExecutionDiagnostic } = await import('../core/diagnostics.js')
  // المنفّذ المحلي يغلّف القدرات الموجودة فعلًا؛ يرفض terminal/git بصدق
  const local = createLocalExecutor({
    runPython: async (code, signal) => {
      const { runPython } = await import('./pyodide.js')
      const result = await runPython(code, signal ?? context.signal)
      return { ok: result.ok, output: [result.stdout, result.result !== undefined ? String(result.result) : ''].filter(Boolean).join('\n'), error: result.error }
    },
    runJs: async (code, signal) => {
      const { runJsSandboxed } = await import('./jsSandbox.js')
      const result = await runJsSandboxed(code, signal ?? context.signal)
      return result.ok
        ? { ok: true, output: [result.logs, result.result].filter(Boolean).join('\n'), error: undefined }
        : { ok: false, output: '', error: result.error }
    },
  })
  // v1.19.0 (P3): منفّذ الباكند المحلي الحقيقي — عند التهيئة (الخادم يعمل +
  // الإقران مفعّل) يسبق المتصفح لكل أنواع terminal/git/node/python: تنفيذ فعلي
  // كامل (عملية حقيقية، مخرجات حقيقية، exit code حقيقي). دون تهيئة: رفض صادق
  // كما كان — بلا محاكاة ولا إيهام.
  const remote = createRemoteExecutor(readRemoteSandboxConfig())
  const request = buildExecutionRequest(kind, input, context.signal)
  const { createProcessBackendExecutor, isProcessBackendConfigured } = await import('../localBackend/processClient.js')
  const processBackend = createProcessBackendExecutor({
    onProcessSpawned: (info) => {
      void import('./workspaceState.js')
        .then((mod) => mod.noteWorkspaceProcess(info))
        .catch(() => undefined)
    },
  })
  const processBackendActive = isProcessBackendConfigured() && processBackend.describe().capabilities.includes(kind as 'terminal')
  const chosen = processBackendActive
    ? { executor: processBackend, reason: 'local process backend (real execution on the user machine)' }
    : chooseExecutor(local, remote, request)
  const choice = chosen
  const commandDigest = `${kind}:${request.command.slice(0, 120)}`
  const idempotencyKey = `exec:${context.workspaceSessionId ?? 'unscoped'}:${commandDigest}`
  // v1.19.0 (جذر «لا يضمن منع تنفيذ الأمر مرتين»): الحارس قبل أي تنفيذ —
  // نفس الأمر في نفس الجلسة قيد التشغيل بـ Lease حية → رفض صادق بلا تنفيذ ثانٍ؛
  // Lease منتهية (مشغّل مات) → استيلاء قانوني وسجل جديد؛ الانتهاء → إعادة تشغيل مشروعة.
  const guard = guardDoubleExecution(idempotencyKey)
  if (guard.action === 'blocked') {
    appendJobEvent({ jobId: guard.job.jobId, type: 'execution.duplicate_blocked', detail: guard.reason.slice(0, 160) })
    return {
      ok: false,
      summary: `${kind} not executed (duplicate prevention)`,
      output: `${guard.reason}\nThis exact command is already in flight for this session. Wait for it to finish (check its events) instead of re-running it.`,
      reason: 'aborted',
    }
  }
  if (guard.action === 'takeover') {
    resetStaleJobForTakeover(idempotencyKey)
    appendJobEvent({ jobId: guard.job.jobId, type: 'execution.takeover', detail: 'previous operator lease expired — new execution takes over' })
  }
  const job = createJob({
    sessionId: context.workspaceSessionId ?? 'unscoped',
    taskId: `exec_${kind}`,
    workspaceId: readRemoteSandboxConfig()?.workspaceId ?? 'local-browser',
    permissionMode: getPermissionMode(),
    providerSnapshot: {
      providerId: context.provider?.id ?? '',
      modelId: context.model ?? '',
      thinking: false,
    },
    goal: commandDigest,
    idempotencyKey,
  })
  // انتقالات محقّقة — فشل أي منها يوقف بصدق (لم يكن الفشل يُلتفت إليه سابقًا)
  const provisioned = transitionJob(job.jobId, 'provisioning')
  if (!provisioned.ok) {
    return {
      ok: false,
      summary: `${kind} not executed (illegal job transition)`,
      output: `job ${job.jobId} rejected transition: ${provisioned.reason ?? 'unknown'}`,
      reason: 'aborted',
    }
  }
  transitionJob(job.jobId, 'running', {
    lease: { owner: 'agent-runtime', until: Date.now() + (request.timeoutMs ?? 120_000) + 30_000 },
  })
  appendJobEvent({ jobId: job.jobId, type: 'execution.started', detail: `${kind} via ${choice.executor.kind}` })
  const result = await choice.executor.execute(request)
  // تفسير صادق: لم يُنفّذ (رفض/غير مهيأ) → سبب واضح للنموذج والمستخدم
  recordExecutionDiagnostic({ executor: result.executor, kind, ok: result.ok, durationMs: result.durationMs })
  if (!result.executed) {
    transitionJob(job.jobId, 'failed', { failure: { reason: 'refused', message: (result.refusal ?? result.stderr).slice(0, 200) } })
    appendJobEvent({ jobId: job.jobId, type: 'execution.refused', detail: (result.refusal ?? '').slice(0, 160) })
    return {
      ok: false,
      summary: `${kind} not executed`,
      output: `${result.refusal ?? result.stderr}\nExecutor: ${result.executor} (${choice.reason}).`,
      reason: 'aborted',
    }
  }
  transitionJob(
    job.jobId,
    result.ok ? 'completed' : 'failed',
    result.ok
      ? undefined
      : { failure: { reason: 'exit_code', message: (result.stderr || result.stdout).slice(0, 200) } }
  )
  appendJobEvent({ jobId: job.jobId, type: result.ok ? 'execution.completed' : 'execution.failed', detail: `exit=${result.exitCode ?? 'n/a'} · ${result.durationMs}ms` })
  const parts = [
    `executor: ${result.executor}`,
    `exit code: ${result.exitCode ?? 'n/a'}`,
    `stdout:\n${result.stdout || '(empty)'}`,
    result.stderr ? `stderr:\n${result.stderr}` : '',
  ].filter(Boolean)
  return {
    ok: result.ok,
    summary: `${kind} ${result.ok ? 'completed' : 'failed'} (exit ${result.exitCode ?? 'n/a'})`,
    output: parts.join('\n'),
    reason: result.ok ? undefined : 'provider_error',
  }
}

/** بناء طلب التنفيذ من مدخلات الأداة (حدود وأمان مطبّقة داخل executors).
 * v1.24.0 (P0 إلغاء): إشارة إلغاء الجلسة تمر إلى الطلب — كل المنفّذات (المحلي،
 * البعيد، باكند العمليات) تسلكها فعليًا (abort حقيقي للتنفيذ الأساسي)؛ كان
 * `signal: undefined` يجعل remote_terminal/python/node/git يواصل الاحتراق في
 * الخلفية بعد Stop — نفس عيب «النتيجة مرفوعة والعمل يحترق» الذي أصلحه السور. */
const buildExecutionRequest = (
  kind: 'terminal' | 'python' | 'node' | 'git',
  input: Record<string, unknown>,
  signal?: AbortSignal
) => {
  const asText = (v: unknown) => (typeof v === 'string' ? v : '')
  const timeout = typeof input.timeout_ms === 'number' && Number.isFinite(input.timeout_ms)
    ? Math.min(Math.max(1000, Math.floor(input.timeout_ms)), 600_000)
    : undefined
  if (kind === 'terminal') {
    return { kind: 'terminal' as const, command: asText(input.command), workingDir: asText(input.working_dir) || undefined, timeoutMs: timeout, signal }
  }
  if (kind === 'python' || kind === 'node') {
    return { kind, command: asText(input.code) || asText(input.script), timeoutMs: timeout, signal }
  }
  // git: operation + args → سطر أوامر واحد آمن (لا shell-injection: args مبنية كمصفوفة)
  const operation = asText(input.operation).trim()
  const args = (input.args ?? {}) as Record<string, unknown>
  const parts = [operation]
  if (operation === 'commit' && typeof args.message === 'string') {
    parts.push(`-m`, JSON.stringify(args.message))
  } else if (Array.isArray(args.files) && args.files.every((f) => typeof f === 'string')) {
    parts.push(...(args.files as string[]).slice(0, 50))
  } else if (typeof args.branch === 'string') {
    parts.push(args.branch)
  }
  return { kind: 'git' as const, command: parts.join(' '), timeoutMs: timeout, signal }
}

/** 本模块的类型再导出（store.ts 的 ToolContext 扩展用） */
export type { OpenAIChatMessage }
