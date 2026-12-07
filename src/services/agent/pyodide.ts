const PYODIDE_VERSION = '0.26.4'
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
  unavailable?: boolean
}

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
  onAbort: () => void
}

type WorkerState = {
  worker: Worker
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

export const warmupPython = async (): Promise<boolean> => {
  try {
    const state = await ensureWorker()
    return state !== null
  } catch {
    return false
  }
}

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
