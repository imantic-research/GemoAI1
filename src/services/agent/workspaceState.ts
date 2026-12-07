/**
 * Workspace State（v1.19.0 · P6 — Workspace and Browser State）:
 * الحالة المساعدة على استئناف عمل حقيقي دون إعادة تشغيل خوادم مكررة أو تكرار
 * عمليات مدمّرة منتهية:
 * - جذر المشروع الحالي؛
 * - العمليات الجارية (PID من الباكند المحلي)؛
 * - خادم التطوير النشط (المنفذ/URL/أمر التشغيل)؛
 * - جلسة المتصفح والصفحة الحالية؛
 * - حالة المهمة الحالية (مراحل الحلقة)؛
 * - نتائج الاختبارات ذات الصلة؛
 * - تغييرات الملفات.
 *
 * تخزين محلي per-session (نفس نمط checkpoints/jobStore) — عدّادات ومعرّفات
 * فقط (لا محتوى سري). عند الاستئناف: الخادم المنفذ القديم يُفحص (ping) قبل
 * بدء خادم جديد — منع الخوادم المزدوجة صراحة.
 */

import { create } from 'zustand'

export type WorkspaceProcess = {
  processId: string
  pid: number
  argv: string[]
  startedAt: number
  /** دورها: خادم تطوير أو أداة */
  role: 'dev-server' | 'tool'
  lastExitCode?: number | null
}

export type DevServerState = {
  startedAt: number
  command: string
  port: number | null
  url: string | null
  ready: boolean
  processId: string | null
}

export type TaskStage =
  | 'understand' | 'analyze' | 'context' | 'plan' | 'inspect-deps'
  | 'edit' | 'test' | 'start-app' | 'open-browser' | 'verify'
  | 'inspect-errors' | 'repair' | 'retest' | 'report'

export type DevLoopState = {
  stage: TaskStage | null
  stagesDone: TaskStage[]
  startedAt: number | null
  goal: string
  lastVerification: {
    ok: boolean
    errors: string[]
    at: number
  } | null
}

export type WorkspaceSnapshot = {
  sessionId: string
  projectRoot: string
  processes: WorkspaceProcess[]
  devServer: DevServerState | null
  browserSession: { entry: string; lastRunAt: number; url: string | null } | null
  loop: DevLoopState
  testResults: { at: number; ok: boolean; summary: string; exitCode: number | null }[]
  fileChanges: { path: string; op: 'created' | 'modified' | 'deleted'; at: number }[]
  updatedAt: number
}

const STORAGE_KEY = 'gemocode:workspace-state'

type WorkspaceStateStore = {
  bySession: Record<string, WorkspaceSnapshot>
}

const loadPersisted = (): Record<string, WorkspaceSnapshot> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return parsed as Record<string, WorkspaceSnapshot>
  } catch {
    return {}
  }
}

const persist = (bySession: Record<string, WorkspaceSnapshot>) => {
  try {
    // سقف: 8 جلسات أحدث فقط
    const entries = Object.values(bySession).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
    const trimmed: Record<string, WorkspaceSnapshot> = {}
    for (const entry of entries) trimmed[entry.sessionId] = entry
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed))
  } catch {
    /* بذل جهد */
  }
}

export const useWorkspaceState = create<WorkspaceStateStore>(() => ({
  bySession: loadPersisted(),
}))

const emptyLoop = (): DevLoopState => ({ stage: null, stagesDone: [], startedAt: null, goal: '', lastVerification: null })

const snapshotOf = (sessionId: string): WorkspaceSnapshot => {
  const existing = useWorkspaceState.getState().bySession[sessionId]
  if (existing) return existing
  return {
    sessionId,
    projectRoot: '',
    processes: [],
    devServer: null,
    browserSession: null,
    loop: emptyLoop(),
    testResults: [],
    fileChanges: [],
    updatedAt: 0,
  }
}

const update = (sessionId: string, mutate: (snap: WorkspaceSnapshot) => WorkspaceSnapshot) => {
  useWorkspaceState.setState((state) => {
    const next = mutate(snapshotOf(sessionId))
    next.updatedAt = Date.now()
    const bySession = { ...state.bySession, [sessionId]: next }
    persist(bySession)
    return { bySession }
  })
}

/** تسجيل عملية محلية منشأة (P6: استئناف بلا خوادم مكررة) */
export const noteWorkspaceProcess = (info: { processId: string; pid: number; argv: string[]; role?: 'dev-server' | 'tool'; sessionId?: string }) => {
  const sessionId = info.sessionId ?? 'unscoped'
  update(sessionId, (snap) => {
    const processes = [
      ...snap.processes.filter((p) => p.processId !== info.processId),
      {
        processId: info.processId,
        pid: info.pid,
        argv: info.argv,
        startedAt: Date.now(),
        role: info.role ?? 'tool',
      },
    ].slice(-16)
    return { ...snap, processes }
  })
}

/** خروج عملية */
export const noteProcessExit = (sessionId: string, processId: string, exitCode: number | null) => {
  update(sessionId, (snap) => ({
    ...snap,
    processes: snap.processes.map((p) =>
      p.processId === processId ? { ...p, lastExitCode: exitCode } : p,
    ),
    ...(snap.devServer?.processId === processId ? { devServer: null } : {}),
  }))
}

/** بدء خادم تطوير — بشرط عدم وجود خادم جاهز لنفس الجلسة (منع الازدواج) */
export const noteDevServer = (
  sessionId: string,
  info: { command: string; port: number | null; url: string | null; processId: string | null; ready?: boolean },
  options?: { force?: boolean },
) => {
  update(sessionId, (snap) => {
    if (!options?.force && snap.devServer && snap.devServer.ready && snap.devServer.processId) {
      return snap // خادم جاهز موجود — لا ازدواج
    }
    return {
      ...snap,
      devServer: {
        startedAt: Date.now(),
        command: info.command,
        port: info.port,
        url: info.url,
        ready: info.ready ?? false,
        processId: info.processId,
      },
    }
  })
}

export const markDevServerReady = (sessionId: string, ready: boolean, url?: string | null) => {
  update(sessionId, (snap) => ({
    ...snap,
    devServer: snap.devServer
      ? { ...snap.devServer, ready, ...(url !== undefined && url !== null ? { url } : {}) }
      : null,
  }))
}

/** حالة المتصفح (جلسة المعاينة الحية) */
export const noteBrowserSession = (sessionId: string, info: { entry: string; url?: string | null }) => {
  update(sessionId, (snap) => ({
    ...snap,
    browserSession: { entry: info.entry, url: info.url ?? null, lastRunAt: Date.now() },
  }))
}

/** مرحلة حلقة التطوير (P5) — تُقدَّم ولا تتراجع إلا عند repair */
export const setLoopStage = (sessionId: string, stage: TaskStage, goal?: string) => {
  update(sessionId, (snap) => ({
    ...snap,
    loop: {
      ...snap.loop,
      stage,
      stagesDone: snap.loop.stagesDone.includes(stage)
        ? snap.loop.stagesDone
        : [...snap.loop.stagesDone, stage],
      ...(goal !== undefined ? { goal } : {}),
      ...(snap.loop.startedAt === null ? { startedAt: Date.now() } : {}),
    },
  }))
}

export const recordVerification = (sessionId: string, ok: boolean, errors: string[]) => {
  update(sessionId, (snap) => ({
    ...snap,
    loop: { ...snap.loop, lastVerification: { ok, errors: errors.slice(0, 20), at: Date.now() } },
  }))
}

/** نتائج الاختبارات ذات الصلة (P5) */
export const recordTestResult = (sessionId: string, result: { ok: boolean; summary: string; exitCode: number | null }) => {
  update(sessionId, (snap) => ({
    ...snap,
    testResults: [...snap.testResults, { ...result, at: Date.now() }].slice(-20),
  }))
}

/** تغيير ملف ضمن المهمة (P2/P6) */
export const noteFileChange = (sessionId: string, path: string, op: 'created' | 'modified' | 'deleted') => {
  update(sessionId, (snap) => ({
    ...snap,
    fileChanges: [...snap.fileChanges.filter((c) => !(c.path === path && c.op === op)), { path, op, at: Date.now() }].slice(-100),
  }))
}

export const setProjectRoot = (sessionId: string, root: string) => {
  update(sessionId, (snap) => ({ ...snap, projectRoot: root }))
}

/** القراءة: لقطة الجلسة (للاستئناف) */
export const getWorkspaceSnapshot = (sessionId: string): WorkspaceSnapshot | undefined =>
  useWorkspaceState.getState().bySession[sessionId]

/** هل في خادم جاهز لنفس الجلسة (يستعمله منع الازدواج قبل spawn جديد) */
export const hasActiveDevServer = (sessionId: string): DevServerState | null => {
  const snap = useWorkspaceState.getState().bySession[sessionId]
  return snap?.devServer?.ready ? snap.devServer : null
}

/** تنظيف الجلسة عند حذفها */
export const clearWorkspaceState = (sessionId: string) => {
  useWorkspaceState.setState((state) => {
    if (!Object.hasOwn(state.bySession, sessionId)) return state
    const bySession = { ...state.bySession }
    delete bySession[sessionId]
    persist(bySession)
    return { bySession }
  })
}
