/**
 * JavaScript Sandbox（v9.6 隔离执行 · v1.1.0 并发正确性）：
 * run_js 的代码在专用 Web Worker 里执行 —— 与应用主上下文完全隔离：
 * - 没有主线程的 DOM / React / store 访问（Worker 天然无 DOM）；
 * - console.log/info/warn/error 在 Worker 内捕获并回传；
 * - 同步死循环可以被真正终止：超时直接 worker.terminate()（Promise.race 做不到这一点）；
 * - 每次调用限时 5s；超时/崩溃后销毁重建，绝不停摆。
 *
 * v1.1.0 根因修复（run_js 是「安全并行」工具，会并发进入）：
 * - 日志串台：旧 Worker 的 log 消息不带调用 id，主线程把每条日志广播给
 *   所有等待中的任务 —— 两个并发 run_js 互相收到对方的 console 输出，
 *   模型据此推理的证据被污染。现在日志消息带 id、精确路由；
 * - 取消：runJsSandboxed 接受 AbortSignal（用户停止任务即终止 Worker）。
 * - v1.1.0 补丁（本次修复）：旧实现把所有并发调用塞进一个共享 Worker ——
 *   ① __currentId 是共享可变态，async 用户代码挂起期间日志会贴到别的调用上；
 *   ② 任一调用超时/取消即 terminate 整个 Worker，其余等待中的调用被误判
 *   成 timeout（"sync loop terminated" 的假报告）。run_js 声明的并发语义
 *   要求每次调用独占 Worker：日志天然按调用隔离（消息只回到自己的通道），
 *   超时/取消只终止自己的 Worker。Worker 创建是毫秒级本地开销，工具调用频率下可忽略。
 */

const JS_TIMEOUT = 5_000

export type JsRunResult =
  | { ok: true; logs: string; result?: string }
  | { ok: false; error: string; kind: 'timeout' | 'crash' | 'syntax' | 'runtime' | 'cancelled' }

/** Worker 源码：strict 模式下执行 async IIFE；console 捕获回传（消息带调用 id） */
const WORKER_SOURCE = `
self.console = {
  log: (...args) => post('log', args),
  info: (...args) => post('log', args),
  warn: (...args) => post('warn', args),
  error: (...args) => post('error', args),
}
function post(level, args) {
  // v1.1.0：日志消息带上当前调用的 id（并发的 run_js 互不串台）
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

/** 每次调用独占一个 Worker：日志路由、超时与取消全部按调用隔离（见文件头） */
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
      // 同步死循环没有软中断：终止该调用的 Worker 是唯一可靠的取消方式（独占 Worker，不影响并发中的其他调用）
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
      // v1.26.0（用户实测「document is not defined」）：Worker 天然无 DOM ——
      // 模型因工具名含 browser 字样或常识假设而尝试 document/window 时，
      // 裸 ReferenceError 不给任何出路，模型常在原地把同样的代码再撞一次。
      // 错误信息就地补上真实环境事实与两条真实出路（写文件交付 UI / python_run）。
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
      // Worker 崩溃（无法解析的源码 / 引擎异常）：本调用按 crash 收尾（并发中的其他调用各有各的 Worker）
      finish({ ok: false, kind: 'crash', error: 'sandbox worker crashed before completing' })
    })
    timer = window.setTimeout(() => {
      // 同步死循环 / 长阻塞：终止本调用的 Worker（唯一可靠的停止方式）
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
