/**
 * Local Process Backend Client（v1.19.0 · P3/P7/P8）:
 * عميل مدير العمليات المحلي الحقيقي (backend/process_server.py) — تنفيذ فعلي
 * لا محاكاة: spawn حقيقي، تدفق stdout/stderr (اقرأ منذ seq)، exit code، مهلة،
 * إلغاء، اكتشاف منافذ، تنظيف عند الإطفاء.
 *
 * P7: إعدادان حقيقيان مستهلكان (processBackendUrl + processBackendToken) —
 *     حالة + حفظ + مستهلك تشغيلي (Executor + أدوات) — لا إعدادات ديكورية.
 * P8: العنوان يجب أن يكون 127.0.0.1/localhost (أهداف معتمدة فقط) — رفض غير
 *     المحلي صراحة؛ الرمز لا يظهر في أي سجل/سياق نموذج (يرسل فقط في الترويسة).
 */

import { create } from 'zustand'
import type { Executor, ExecutionRequest, ExecutionResult, ExecutionEnvironment, ExecutionKind } from '../agent/execution/executors.js'

export type ProcessBackendState = {
  enabled: boolean
  baseUrl: string
  token: string
}

const STORAGE_KEY = 'gemocode:process-backend'

const loadPersisted = (): ProcessBackendState => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return { enabled: false, baseUrl: 'http://127.0.0.1:8766', token: '' }
    }
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { enabled: false, baseUrl: 'http://127.0.0.1:8766', token: '' }
    }
    const s = parsed as Partial<ProcessBackendState>
    return {
      enabled: s.enabled === true,
      baseUrl: typeof s.baseUrl === 'string' ? s.baseUrl : 'http://127.0.0.1:8766',
      token: typeof s.token === 'string' ? s.token : '',
    }
  } catch {
    return { enabled: false, baseUrl: 'http://127.0.0.1:8766', token: '' }
  }
}

export const useProcessBackend = create<ProcessBackendState & {
  setConfig: (input: Partial<ProcessBackendState>) => void
}>(() => ({
  ...loadPersisted(),
  setConfig: (input) => {
    useProcessBackend.setState((state) => {
      const next = { ...state, ...input }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: next.enabled, baseUrl: next.baseUrl, token: next.token }))
      } catch {
        /* بذل جهد — الذاكرة تبقى صالحة */
      }
      return next
    })
  },
}))

export const getProcessBackendConfig = (): ProcessBackendState => {
  const { enabled, baseUrl, token } = useProcessBackend.getState()
  return { enabled, baseUrl, token }
}

/** P8: العنوان محلي فقط — أي شيء آخر يُرفض قبل أي اتصال */
export const isLocalBackendUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1')
    )
  } catch {
    return false
  }
}

/** التهيئة صالحة: مفعّل + عنوان محلي + رمز */
export const isProcessBackendConfigured = (): boolean => {
  const { enabled, baseUrl, token } = getProcessBackendConfig()
  return enabled && token.length > 8 && isLocalBackendUrl(baseUrl)
}

const request = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
  const { baseUrl, token } = getProcessBackendConfig()
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  })
  if (!response.ok && response.status !== 200) {
    throw new Error(`process backend ${response.status}`)
  }
  return (await response.json()) as T
}

// ---------- العقد الحي ----------

export type ProcessHealth = {
  ok: boolean
  version: string
  workspace: string
  capabilities: string[]
  aliveProcesses: number
  maxProcesses: number
}

export const processBackendHealth = (signal?: AbortSignal): Promise<ProcessHealth> =>
  request<ProcessHealth>('/health', undefined, signal)

export type SpawnResult = {
  ok: boolean
  processId?: string
  pid?: number
  error?: string
}

export const spawnProcess = (
  input: { command: string | string[]; cwd?: string; env?: Record<string, string>; timeoutMs?: number },
  signal?: AbortSignal,
): Promise<SpawnResult> => request<SpawnResult>('/process/spawn', input, signal)

export type ProcessEvent = { seq: number; stream: 'stdout' | 'stderr' | 'note'; text: string; at: number }

export const readProcessOutput = (
  input: { processId: string; sinceSeq?: number },
  signal?: AbortSignal,
): Promise<{ ok: boolean; events: ProcessEvent[]; exitCode: number | null; finished: boolean; killedReason?: string | null }> =>
  request('/process/read', input, signal)

export const waitProcess = (
  input: { processId: string; timeoutMs?: number },
  signal?: AbortSignal,
): Promise<{ ok: boolean; exitCode: number | null; finished: boolean; durationMs?: number }> =>
  request('/process/wait', input, signal)

export const killProcess = (input: { processId: string }, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }> =>
  request('/process/kill', input, signal)

export const listProcesses = (signal?: AbortSignal): Promise<{
  ok: boolean
  processes: { processId: string; argv: string[]; cwd: string; startedAt: number; exitCode: number | null; finished: boolean; events: number }[]
}> => request('/process/list', {}, signal)

export const cleanupAllProcesses = (signal?: AbortSignal): Promise<{ ok: boolean }> =>
  request('/process/cleanup', {}, signal)

export const findFreePort = (input: { from?: number; to?: number }, signal?: AbortSignal): Promise<{ ok: boolean; port: number | null }> =>
  request('/ports/free', input, signal)

// ---------- Executor الموحّد (نفس عقد executors.ts — لا محرك ثانٍ) ----------

const kindToCommand = (request: ExecutionRequest): string | string[] => {
  if (request.kind === 'git' || request.kind === 'terminal') {
    // shell واحد صادق (جذر مساحة العمل المحلية هو المالك)
    return request.command
  }
  if (request.kind === 'python') {
    return `python3 -c ${JSON.stringify(request.command)}`
  }
  if (request.kind === 'node') {
    return `node -e ${JSON.stringify(request.command)}`
  }
  return request.command
}

/**
 * منفّذ الباكند المحلي — تنفيذ حقيقي كامل عبر /exec و /process/*.
 * يعمل بنفس عقد Executor الموحّد فيستقيم في chooseExecutor دون أي محرك ثانٍ.
 */
export const createProcessBackendExecutor = (options?: {
  onProcessSpawned?: (info: { processId: string; pid: number; argv: string[] }) => void
}): Executor => {
  const configured = () => isProcessBackendConfigured()
  const notConfigured = (op: string): ExecutionResult => ({
    ok: false,
    stdout: '',
    stderr: `local process backend is not configured or not enabled — start backend/process_server.py and pair it in Settings to ${op}`,
    exitCode: null,
    executed: false,
    durationMs: 0,
    executor: 'local',
    refusal: 'local process backend not paired (honest refusal — no emulation)',
  })
  return {
    kind: 'local',
    isConfigured: () => configured(),
    describe: (): ExecutionEnvironment => ({
      id: 'local-process-backend',
      kind: 'local',
      capabilities: configured()
        ? (['terminal', 'python', 'node', 'git', 'file'] as ExecutionKind[])
        : [],
      node: { version: 'real local node (via backend)', packageManager: 'npm (real)' },
      git: { version: 'real local git (via backend)' },
    }),
    execute: async (execRequest) => {
      if (!configured()) {
        return notConfigured(`run ${execRequest.kind}`)
      }
      const { sanitizeEnv } = await import('../agent/execution/executors.js')
      const startedAt = Date.now()
      // عمليات قصيرة (git/node/python سريعة) → /exec واحد؛ الطويلة → spawn+read+wait
      const isLongRunning =
        typeof execRequest.timeoutMs === 'number' && execRequest.timeoutMs > 120_000
      try {
        if (!isLongRunning) {
          const result = await request<{
            ok: boolean
            stdout: string
            stderr: string
            exitCode: number | null
            durationMs?: number
          }>('/exec', {
            command: kindToCommand(execRequest),
            cwd: execRequest.workingDir ?? '.',
            env: sanitizeEnv(execRequest.env),
            timeoutMs: execRequest.timeoutMs ?? 120_000,
          }, execRequest.signal)
          return {
            ok: result.ok,
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.exitCode,
            executed: true,
            durationMs: result.durationMs ?? (Date.now() - startedAt),
            executor: 'local',
          }
        }
        // طويلة الأمد: spawn + متابعة تدفق + إلغاء عند abort
        const spawn = await spawnProcess({
          command: kindToCommand(execRequest),
          cwd: execRequest.workingDir,
          env: sanitizeEnv(execRequest.env),
          timeoutMs: Math.min(execRequest.timeoutMs ?? 120_000, 600_000),
        })
        if (!spawn.ok || !spawn.processId) {
          return {
            ok: false, stdout: '', stderr: spawn.error ?? 'spawn failed',
            exitCode: null, executed: false, durationMs: Date.now() - startedAt,
            executor: 'local', refusal: 'process backend spawn failed',
          }
        }
        if (spawn.pid !== undefined) {
          options?.onProcessSpawned?.({ processId: spawn.processId, pid: spawn.pid, argv: Array.isArray(execRequest.command) ? execRequest.command : [execRequest.command] })
        }
        let aborted = false
        const onAbort = () => {
          aborted = true
          void killProcess({ processId: spawn.processId! }).catch(() => undefined)
        }
        execRequest.signal?.addEventListener('abort', onAbort, { once: true })
        try {
          let since = 0
          const stdoutParts: string[] = []
          const stderrParts: string[] = []
          let exitCode: number | null = null
          const deadline = Date.now() + (execRequest.timeoutMs ?? 120_000)
          while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 250))
            if (aborted) {
              break
            }
            const chunk = await readProcessOutput({ processId: spawn.processId, sinceSeq: since })
            since = chunk.events.length > 0 ? chunk.events[chunk.events.length - 1].seq : since
            for (const event of chunk.events) {
              if (event.stream === 'stdout') stdoutParts.push(event.text)
              else if (event.stream === 'stderr') stderrParts.push(event.text)
            }
            if (chunk.finished) {
              exitCode = chunk.exitCode
              break
            }
          }
          if (exitCode === null && !aborted) {
            await killProcess({ processId: spawn.processId }).catch(() => undefined)
            exitCode = null
          }
          const stdout = stdoutParts.join('').slice(0, 60_000)
          const stderr = stderrParts.join('').slice(0, 24_000)
          return {
            ok: aborted ? false : exitCode === 0,
            stdout,
            stderr: aborted ? `${stderr}\n[aborted by cancellation]` : stderr,
            exitCode,
            executed: true,
            durationMs: Date.now() - startedAt,
            executor: 'local',
          }
        } finally {
          execRequest.signal?.removeEventListener('abort', onAbort)
        }
      } catch (error) {
        return {
          ok: false,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          exitCode: null,
          executed: false,
          durationMs: Date.now() - startedAt,
          executor: 'local',
          refusal: 'process backend request failed (is the server running?)',
        }
      }
    },
    readFile: async (path, signal) => {
      if (!configured()) return { ok: false, content: '', error: 'process backend not configured' }
      try {
        const result = await request<{ ok: boolean; content?: string; error?: string }>('/files/read', { path }, signal)
        return { ok: result.ok === true, content: result.content ?? '', error: result.error }
      } catch (error) {
        return { ok: false, content: '', error: error instanceof Error ? error.message : String(error) }
      }
    },
    writeFile: async () => ({ ok: false, error: 'writes go through the existing workspace tools (single ownership)' }),
    listFiles: async (prefix, signal) => {
      if (!configured()) return { ok: false, files: [], error: 'process backend not configured' }
      try {
        const result = await request<{ ok: boolean; files: { path: string; size: number }[] }>('/files/list', { prefix: prefix ?? '' }, signal)
        return { ok: true, files: result.files.slice(0, 500) }
      } catch (error) {
        return { ok: false, files: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
    cancelAll: () => {
      void cleanupAllProcesses().catch(() => undefined)
    },
  }
}
