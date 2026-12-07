const JS_TIMEOUT = 5_000

export type JsRunResult =
  | { ok: true; logs: string; result?: string }
  | { ok: false; error: string; kind: 'timeout' | 'crash' | 'syntax' | 'runtime' | 'cancelled' }

const WORKER_SOURCE = `
self.console = {
  log: (...args) => post('log', args),
  info: (...args) => post('log', args),
  warn: (...args) => post('warn', args),
  error: (...args) => post('error', args),
}
function post(level, args) {
  if (self.__currentId !== undefined) {
    self.postMessage({ type: 'log', id: self.__currentId, level, text: args.map(fmt).join(' ').slice(0, 2000) })
  }
}
function fmt(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  try { return JSON.stringify(value, null, 2) ?? String(value) } catch { return String(value) }
}
self.onmessage = async (event) => {
  const { id, code } = event.data
  self.__currentId = id
  try {
    const factory = new Function('console', '"use strict";\\nreturn (async () => {\\n' + code + '\\n})()')
    const value = await factory(console)
    self.postMessage({ type: 'done', id, result: value === undefined ? undefined : fmt(value) })
  } catch (error) {
    self.postMessage({ type: 'error', id, name: error && error.name, message: error && error.message })
  } finally {
    self.__currentId = undefined
  }
}
`

let runCounter = 0

export const runJsSandboxed = (code: string, signal?: AbortSignal): Promise<JsRunResult> =>
  new Promise<JsRunResult>((resolve) => {
    let settled = false
    let instance: Worker | null = null
    let timer: number | undefined
    const id = `js-${++runCounter}`
    if (signal?.aborted) {
      resolve({ ok: false, kind: 'cancelled', error: 'cancelled before execution' })
      return
    }
    const finish = (value: JsRunResult) => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      resolve(value)
    }
    const teardown = () => {
      try {
        instance?.terminate()
      } catch {
        /* noop */
      }
    }
    const onAbort = () => {
      teardown()
      finish({ ok: false, kind: 'cancelled', error: 'cancelled by user' })
    }
    try {
      const blob = new Blob([WORKER_SOURCE], { type: 'text/javascript' })
      instance = new Worker(URL.createObjectURL(blob), { name: 'gemcode-js-sandbox' })
    } catch {
      resolve({ ok: false, kind: 'crash', error: 'sandbox worker could not be created' })
      return
    }
    const worker = instance
    const logs: string[] = []
    worker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as
        | { type: 'log'; id: string; level: string; text: string }
        | { type: 'done'; id: string; result?: string }
        | { type: 'error'; id: string; name?: string; message?: string }
      if (data.type === 'log') {
        logs.push(`${data.level === 'log' ? '' : `[${data.level}] `}${data.text}`)
        return
      }
      if (data.type === 'done') {
        teardown()
        finish({ ok: true, logs: logs.join('\n'), result: data.result })
        return
      }
      const kind = /syntaxerror/i.test(data.name ?? '') ? 'syntax' : 'runtime'
      const DOM_REFERENCE_ERROR_RE =
        /\b(document|window|localStorage|sessionStorage|navigator|alert|HTMLElement|querySelector)\b\s+is not defined/i
      const rawMessage = `${data.name ?? 'Error'}: ${data.message ?? 'unknown error'}`
      const message = DOM_REFERENCE_ERROR_RE.test(data.message ?? '')
        ? `${rawMessage}. The JS sandbox is a dedicated Web Worker with NO DOM: document, window, localStorage and UI APIs do not exist here. Do not retry the same code. To build or show UI/graphics, deliver an HTML/SVG file with write_file instead; for data plotting or computation use python_run (matplotlib is available).`
        : rawMessage
      teardown()
      finish({
        ok: false,
        kind,
        error: message,
      })
    })
    worker.addEventListener('error', () => {
      finish({ ok: false, kind: 'crash', error: 'sandbox worker crashed before completing' })
    })
    timer = window.setTimeout(() => {
      teardown()
      finish({
        ok: false,
        kind: 'timeout',
        error: `Execution timed out after ${JS_TIMEOUT / 1000}s (sync loop or blocking code was terminated)`,
      })
    }, JS_TIMEOUT)
    signal?.addEventListener('abort', onAbort, { once: true })
    worker.postMessage({ id, code })
  })
