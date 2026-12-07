import { unzip } from 'fflate'
import { WORKSPACE_LIMITS } from './workspaceFs.js'
import { listWorkspaceTree, readWorkspaceEntry, sessionRoot } from './workspaceFsTools.js'

export const isZipName = (name: string) => /\.zip$/i.test(name ?? '')

const ZIP_TOTAL_BYTES = 256_000_000
const ZIP_MAX_ENTRIES = 2000
const ZIP_MAX_DEPTH = 24
export const ZIP_TREE_PREVIEW = 40

export type ZipImportSkipped = {
  path: string
  reason: 'unsafe' | 'tooLarge' | 'tooDeep' | 'totalBudget' | 'entryBudget'
}

export type ZipImportResult = {
  ok: boolean
  root: string
  archive: string
  written: number
  bytes: number
  skipped: ZipImportSkipped[]
  tree: string[]
  treeTotal: number
  error?: 'corrupt' | 'unavailable'
}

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

export const zipRootFolder = (archiveName: string): string => {
  const base = archiveName.replace(/\.zip$/i, '')
  const safe = base.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim()
  return (safe || 'archive').slice(0, 80)
}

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

const imported = new Map<string, Set<string>>()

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
  error?: 'corrupt' | 'unavailable'
}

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

export const forgetZipImports = (sessionId: string) => {
  imported.delete(sessionId)
}

export const probeZipSignature = async (file: File): Promise<boolean> => {
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    if (head.length < 4) {
      return false
    }
    if (head[0] === 0x50 && head[1] === 0x4b) {
      return head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07
    }
    return false
  } catch {
    return false
  }
}

const INLINE_TEXT_RE =
   /\.(md|markdown|txt|text|json|jsonc|csv|tsv|yml|yaml|toml|ini|cfg|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|swift|c|h|cpp|hpp|cs|php|sh|bash|sql|vue|svelte|svg|gitignore|env|log)$/i
const INLINE_SKIP_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i
const INLINE_TOTAL_CHARS = 96_000
const INLINE_FILE_CHARS = 24_000
const INLINE_MAX_FILES = 8

export type InlineTextFile = { name: string; text: string; truncated: boolean }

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
  stack: string[]
  evidence: string[]
}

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
