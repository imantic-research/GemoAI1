/**
 * 浏览器内 Python（Pyodide via WebAssembly，零后端）：
 * - Web Worker 内从 CDN 懒加载 Pyodide（不打进产物，首次调用才下载）；
 * - v9.6：版本钉死的 CDN 链按序回退（jsdelivr → unpkg），下载失败自动换源；
 * - v9.6：isPythonReady 反映 Pyodide 真实就绪（而非 Worker 是否存在）；
 * - v9.6：runPython 接受 AbortSignal —— 用户取消任务即终止 Worker
 *   （同步 Python 死循环没有别的停止方式），下次调用自动重建；
 * - 每次运行独占调用 + 30 秒超时（含发行内包按 imports 预载）；超时终止 Worker 并自动重建；
 * - stdout / stderr / 最后表达式结果（repr）返回给 Agent。
 */

const PYODIDE_VERSION = '0.26.4'
/** CDN 候选链：同一版本，按序尝试（首个成功者被记住，后续调用不再试错） */
const PYODIDE_INDEXES = [
  `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`,
  `https://unpkg.com/pyodide@${PYODIDE_VERSION}/`,
]
const RUN_TIMEOUT = 30_000

export type PythonRunResult = {
  ok: boolean
  stdout: string
  result?: string
  error?: string
  /** pyodide 无法加载（离线 / CDN 不可达） */
  unavailable?: boolean
}

/** Worker 源码按 index 生成（importScripts + loadPyodide 用同一 indexURL） */
const workerSource = (index: string) => `
importScripts('${index}pyodide.js')
let pyodide = null
const ready = (async () => {
  pyodide = await loadPyodide({ indexURL: '${index}' })
  return pyodide
})()
self.onmessage = async (event) => {
  const { id, code } = event.data
  try {
    await ready
    const chunks = []
    pyodide.setStdout({ batched: (text) => chunks.push(text) })
    pyodide.setStderr({ batched: (text) => chunks.push(text) })
    let result
    try {
      try {
        await pyodide.loadPackagesFromImports(code, {
          messageCallback: () => {},
          errorCallback: () => {},
        })
      } catch (loadError) {
      }
      result = await pyodide.runPythonAsync(code)
    } catch (error) {
      self.postMessage({ id, ok: false, error: String(error) })
      return
    }
    let repr
    try {
      repr = result === undefined || result === null ? undefined : String(result)
    } catch { repr = undefined }
    self.postMessage({ id, ok: true, stdout: chunks.join(''), result: repr })
  } catch (error) {
    self.postMessage({ id, ok: false, error: 'load: ' + String(error) })
  }
}
`

type PendingRun = {
  resolve: (value: PythonRunResult) => void
  timer: number
  /** 取消监听器（abort 后清理） */
  onAbort: () => void
}

type WorkerState = {
  worker: Worker
  /** Pyodide 真实就绪（加载成功为 true；失败/未知为 false） */
  ready: Promise<boolean>
  readyValue: boolean
}

let shared: WorkerState | null = null
const pending = new Map<string, PendingRun>()
let runCounter = 0

const buildWorker = (index: string): WorkerState => {
  const blob = new Blob([workerSource(index)], { type: 'text/javascript' })
  const worker = new Worker(URL.createObjectURL(blob), { name: 'gemcode-pyodide' })
  const state: WorkerState = { worker, ready: Promise.resolve(false), readyValue: false }
  state.ready = new Promise<boolean>((resolve) => {
    const probe = `__gemcode_probe_${Date.now()}`
    let settled = false
    const settle = (value: boolean) => {
      if (settled) {
        return
      }
      settled = true
      state.readyValue = value
      resolve(value)
    }
    const onFirst = (event: MessageEvent) => {
      if (event.data?.id === probe) {
        worker.removeEventListener('message', onFirst)
        settle(event.data.ok === true)
      }
    }
    worker.addEventListener('message', onFirst)
    worker.addEventListener('error', () => settle(false), { once: true })
    worker.postMessage({ id: probe, code: 'None' })
    setTimeout(() => settle(false), 30_000)
  })
  worker.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { id: string; ok: boolean; stdout?: string; result?: string; error?: string }
    const task = pending.get(data.id)
    if (!task) {
      return
    }
    pending.delete(data.id)
    clearTimeout(task.timer)
    if (data.ok) {
      task.resolve({ ok: true, stdout: (data.stdout ?? '').slice(0, 4000), result: data.result?.slice(0, 2000) })
    } else if (typeof data.error === 'string' && data.error.startsWith('load:')) {
      task.resolve({ ok: false, stdout: '', error: 'pyodide unavailable', unavailable: true })
    } else {
      task.resolve({ ok: false, stdout: '', error: (data.error ?? 'error').slice(0, 1500) })
    }
  })
  worker.addEventListener('error', () => {
    failAllPending('worker crashed')
  })
  return state
}

const failAllPending = (message: string) => {
  for (const [id, task] of pending) {
    clearTimeout(task.timer)
    task.resolve({ ok: false, stdout: '', error: message, unavailable: true })
    pending.delete(id)
  }
  destroyWorker()
}

const destroyWorker = () => {
  try {
    shared?.worker.terminate()
  } catch {
    /* noop */
  }
  shared = null
}

/** 按候选链创建 Worker：第一个「真实就绪」的 CDN 生效；全部失败才放弃 */
const ensureWorker = async (): Promise<WorkerState | null> => {
  if (shared) {
    return shared
  }
  for (const index of PYODIDE_INDEXES) {
    const candidate = buildWorker(index)
    if (await candidate.ready) {
      shared = candidate
      return candidate
    }
    try {
      candidate.worker.terminate()
    } catch {
      /* noop */
    }
  }
  return null
}

/** v9.6：Pyodide 是否已真实加载完成（UI 与工具管线据此判断，而非 Worker 是否存在） */
export const isPythonReady = (): boolean => shared?.readyValue === true

let runChain: Promise<void> = Promise.resolve()
const enqueueRun = <T>(task: () => Promise<T>): Promise<T> => {
  const result = runChain.then(task)
  runChain = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

/** 预热：提前加载 Pyodide（空闲时调用，Agent 调用不再等下载） */
export const warmupPython = async (): Promise<boolean> => {
  try {
    const state = await ensureWorker()
    return state !== null
  } catch {
    return false
  }
}

/**
 * 运行一段 Python 代码：stdout + 最后表达式的 repr；10 秒超时自动终止重建。
 * v9.6：signal 触发（用户取消）→ 终止 Worker 并按取消收尾（同步 Python 没有软中断）。
 * v1.1.0：并发调用排队串行执行（共享 Worker 的 stdout / 超时语义修复，见 enqueueRun）。
 */
export const runPython = async (
  code: string,
  signal?: AbortSignal
): Promise<PythonRunResult> => {
  return enqueueRun(async () => {
    if (signal?.aborted) {
      return { ok: false, stdout: '', error: 'cancelled before execution' }
    }
    const state = await ensureWorker()
    if (!state) {
      return { ok: false, stdout: '', error: 'pyodide unavailable', unavailable: true }
    }
    const id = `run-${++runCounter}`
    return new Promise<PythonRunResult>((resolve) => {
      const finish = (value: PythonRunResult) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }
      const onAbort = () => {
        const task = pending.get(id)
        if (!task) {
          return
        }
        pending.delete(id)
        clearTimeout(task.timer)
        destroyWorker()
        finish({ ok: false, stdout: '', error: 'cancelled by user' })
      }
      const timer = window.setTimeout(() => {
        pending.delete(id)
        signal?.removeEventListener('abort', onAbort)
        destroyWorker()
        finish({ ok: false, stdout: '', error: 'timed out' })
      }, RUN_TIMEOUT)
      pending.set(id, { resolve: finish, timer, onAbort })
      signal?.addEventListener('abort', onAbort, { once: true })
      state.worker.postMessage({ id, code })
    })
  })
}
