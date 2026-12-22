import type { ToolExecuteResult } from '../../tools/core/types.js'

export const runWithTimeoutFence = async (
  name: string,
  limitMs: number,
  start: (signal: AbortSignal) => Promise<ToolExecuteResult>,
  outerSignal?: AbortSignal
): Promise<ToolExecuteResult> => {
  const fence = new AbortController()
  const onOuterAbort = () => fence.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ToolExecuteResult>((resolve) => {
    timer = setTimeout(() => {
      fence.abort()
      resolve({
        ok: false,
        summary: `${name} timed out`,
        output: `Tool "${name}" exceeded its execution budget (${Math.round(limitMs / 1000)}s) and was stopped. Free the task from this path or try a lighter alternative.`,
        reason: 'timed_out',
      })
    }, limitMs)
  })
  try {
    return await Promise.race([start(fence.signal), timeout])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}
