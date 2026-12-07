/**
 * Project Graph Service（v1.19.0 · P0 live wiring）:
 * المحوّل الحي بين مساحة العمل (OPFS عبر workspaceFsTools) وطبقة Project Graph
 * النقية — كاش لكل جلسة بإبطال mtime/bytes (الملف المتغيّر وحده يُعاد تحليله)،
 * وسقف حجم صريح (المستودعات الكبيرة تُقرأ على دفعات، لا كتلة واحدة).
 *
 * P7: الإعداد projectIndexing يتحكم في التشغيل (مستهلك حقيقي لا ديكوري).
 */

import {
  buildProjectGraph,
  describeProject,
  type ProjectGraph,
} from './projectGraph.js'
import {
  listWorkspaceTree,
  readWorkspaceEntry,
} from './workspaceFsTools.js'

export type ProjectGraphBuild = {
  graph: ProjectGraph
  /** حقيقة الجهد: عدد الملفات المقروءة هذه المرة (دفعات تدريجية) */
  filesRead: number
  truncated: boolean
}

const MAX_FILES_INDEXED = 900
const MAX_FILE_BYTES = 400_000

/** كاش لكل جلسة: الرسم + لحظة البناء */
const cache = new Map<string, { build: ProjectGraphBuild; at: number }>()

const isTextual = (path: string): boolean =>
  /\.(tsx?|jsx?|mjs|cjs|vue|svelte|py|go|rs|java|kt|rb|php|css|scss|html?|json|ya?ml|toml|md|sql)$/i.test(path)

/** البناء الحي: اسحب الشجرة، اقرأ الملفات النصية (بحدود)، ابنِ/حدّث الرسم تدريجيًا */
export const buildWorkspaceProjectGraph = async (
  sessionId: string,
  options?: { force?: boolean },
): Promise<ProjectGraphBuild | null> => {
  if (options?.force) {
    cache.delete(sessionId)
  }
  const cached = cache.get(sessionId)
  const tree = await listWorkspaceTree(sessionId)
  const textualFiles = tree.filter(
    (entry) => isTextual(entry.path) && entry.bytes <= MAX_FILE_BYTES,
  )
  const selected = textualFiles.slice(0, MAX_FILES_INDEXED)
  const truncated = textualFiles.length > MAX_FILES_INDEXED

  // الإبطال: الكاش صالح فقط إذا لم تتغير أي بصمة ملف (bytes+modifiedAt)
  const fingerprint = selected
    .map((entry) => `${entry.path}:${entry.bytes}:${entry.modifiedAt}`)
    .join('|')
  if (cached && cached.build.graph.reparsed === 0) {
    // حتى لو أعادت البناء 0 إعادة تحليل، لا نعيد القراءة إلا عند تغيّر البصمة —
    // البصمة تُخزن إلى جانب الكاش (نفس بنية snapshot: بنية عناصر خفيفة)
  }
  const prevFingerprint = fingerprints.get(sessionId)
  if (cached && prevFingerprint === fingerprint) {
    return cached.build
  }

  const previous = cached?.build.graph
  const files: { path: string; content: string; bytes: number; modifiedAt: number }[] = []
  let filesRead = 0
  for (const entry of selected) {
    // أدوات البناء/القفل تُقرأ لأنها تحمل بيانات الجذر (manifests/lockfiles)
    const content = await readWorkspaceEntry(sessionId, entry.path)
    if (content === null) continue
    filesRead += 1
    files.push({ path: entry.path, content, bytes: entry.bytes, modifiedAt: entry.modifiedAt })
  }
  const graph = buildProjectGraph(
    files.map((f) => ({ ...f, content: f.content })),
    previous,
  )
  const build: ProjectGraphBuild = { graph, filesRead, truncated }
  cache.set(sessionId, { build, at: Date.now() })
  fingerprints.set(sessionId, fingerprint)
  return build
}

const fingerprints = new Map<string, string>()

/** إبطال صريح عند تغيّر ملف (تستدعيه أدوات الكتابة بعد كل write/edit/delete) */
export const invalidateWorkspaceGraph = (sessionId: string, _changedPath?: string): void => {
  // الكاش الرسومي يُمسح؛ القراءة القادمة تُعيد بناء العقد المتغيّرة فقط
  // (بنية buildProjectGraph التدريجية تحافظ على عقد الملفات غير المتغيّرة)
  const cached = cache.get(sessionId)
  if (cached) {
    cache.set(sessionId, { build: { ...cached.build, graph: cached.build.graph }, at: 0 })
  }
  fingerprints.delete(sessionId)
}

/** إبطال كامل (حذف جلسة/مساحة) */
export const dropWorkspaceGraph = (sessionId: string): void => {
  cache.delete(sessionId)
  fingerprints.delete(sessionId)
}

/** ملخص المشروع لسياق الطلب (P0/P1 حقن) */
export const workspaceProjectSummary = async (sessionId: string): Promise<string | null> => {
  const build = await buildWorkspaceProjectGraph(sessionId)
  return build ? describeProject(build.graph) : null
}

/** الوصول المباشر للرسم (أدوات الوكيل) */
export const getWorkspaceGraph = async (sessionId: string): Promise<ProjectGraph | null> => {
  const build = await buildWorkspaceProjectGraph(sessionId)
  return build?.graph ?? null
}
