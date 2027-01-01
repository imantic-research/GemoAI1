import { EngineError } from '../errors.js'
import { parseToolArguments, validateAgainstSchema } from './schema.js'
import type { ToolCall, ToolContext, ToolDefinition, ToolExecution, ToolPermission } from './types.js'
import type { ToolRegistry } from './registry.js'

/**
 * Tool executor.
 *
 * Guarantees:
 *  - Every call produces exactly one result with the same callId.
 *  - Arguments are parsed and validated before execution.
 *  - Unknown tools and missing permissions are rejected, never executed.
 *  - A timeout or a thrown error becomes an explicit failure, never a success.
 *  - Calls run in parallel only when every tool in the batch is parallelSafe.
 */

export type ExecuteOptions = {
  registry: ToolRegistry
  signal: AbortSignal
  granted: ReadonlySet<ToolPermission>
  /** Maximum number of concurrent tool runs. */
  concurrency?: number
  /** Overrides HUMAN_WAIT_BUDGET_MS (tests / tuning). */
  humanWaitBudgetMs?: number
}

/**
 * v3.9 — how long a human decision may stay pending before the call gives up.
 * Waiting for the approval dialog is outside the execution fence (the fence is
 * paused for the duration), but it is not unbounded: when the budget is over
 * the approval request is withdrawn and the tool reports an honest timeout.
 */
export const HUMAN_WAIT_BUDGET_MS = 10 * 60_000

const withTimeout = async (
  tool: ToolDefinition,
  input: Record<string, unknown>,
  context: Omit<ToolContext, 'waitForHuman'>,
  humanWaitBudgetMs: number,
): Promise<string> => {
  const controller = new AbortController()
  const onTurnAbort = () => controller.abort(context.signal.reason)
  if (context.signal.aborted) controller.abort(context.signal.reason)
  else context.signal.addEventListener('abort', onTurnAbort, { once: true })

  // --- The execution fence (pausable) -------------------------------------
  // Time spent waiting for a human is excluded: the timer is stopped while a
  // human wait is pending and restarted afterwards with the remaining budget,
  // so a tool's real execution always gets its full fence.
  let timer: ReturnType<typeof setTimeout> | null = null
  let remainingMs = tool.timeoutMs
  let startedAt = Date.now()
  let humanActive = false
  const toolTimeoutError = () =>
    new EngineError('tool_timeout', `Tool ${tool.name} exceeded ${tool.timeoutMs}ms.`)
  const stopFence = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const startFence = () => {
    if (humanActive) return
    startedAt = Date.now()
    if (remainingMs <= 0) {
      // The budget was already spent: settle now instead of arming a 0ms timer.
      controller.abort(toolTimeoutError())
      rejectFence(toolTimeoutError())
      return
    }
    timer = setTimeout(() => {
      timer = null
      // An execution that outlived its fence is cancelled, never left running
      // behind the turn: an orphaned approval could otherwise still execute an
      // external write after the engine had already moved on.
      const error = toolTimeoutError()
      controller.abort(error)
      rejectFence(error)
    }, remainingMs)
  }
  const pauseFence = () => {
    if (humanActive) return
    humanActive = true
    stopFence()
    remainingMs -= Date.now() - startedAt
  }
  const resumeFence = () => {
    if (!humanActive) return
    humanActive = false
    startFence()
  }

  // --- Settlement promises (built before the fence starts) -----------------
  let rejectFence: (error: EngineError) => void = () => {}
  const fenceTimeout = new Promise<never>((_, reject) => {
    rejectFence = reject
  })
  const cancelError = () => new EngineError('cancelled', 'The request was cancelled.')
  let onTurnCancel: (() => void) | null = null
  const cancelled = new Promise<never>((_, reject) => {
    onTurnCancel = () => reject(cancelError())
    if (context.signal.aborted) onTurnCancel()
    else context.signal.addEventListener('abort', onTurnCancel, { once: true })
  })

  // --- The human-wait protocol -------------------------------------------
  let humanTimer: ReturnType<typeof setTimeout> | null = null
  let onHumanCancel: (() => void) | null = null
  const waitForHuman = async <T>(wait: () => Promise<T>): Promise<T> => {
    pauseFence()
    try {
      return await Promise.race([
        wait(),
        // Cancellation must settle the wait immediately. A tool that ignores its
        // signal must not keep the whole turn blocked until a budget expires.
        new Promise<never>((_, reject) => {
          if (context.signal.aborted) reject(cancelError())
          else {
            onHumanCancel = () => reject(cancelError())
            context.signal.addEventListener('abort', onHumanCancel, { once: true })
          }
        }),
        new Promise<never>((_, reject) => {
          humanTimer = setTimeout(() => {
            humanTimer = null
            const expired = new EngineError(
              'approval_timeout',
              `Tool ${tool.name}: no decision on the approval request within ${humanWaitBudgetMs}ms.`,
            )
            // Withdraw the approval request (its signal aborts) and fail the call.
            controller.abort(expired)
            reject(expired)
          }, humanWaitBudgetMs)
        }),
      ])
    } finally {
      if (humanTimer) {
        clearTimeout(humanTimer)
        humanTimer = null
      }
      if (onHumanCancel) {
        context.signal.removeEventListener('abort', onHumanCancel)
        onHumanCancel = null
      }
      resumeFence()
    }
  }

  startFence()
  try {
    return await Promise.race([
      tool.execute(input, { ...context, signal: controller.signal, waitForHuman }),
      fenceTimeout,
      cancelled,
    ])
  } finally {
    stopFence()
    if (humanTimer) clearTimeout(humanTimer)
    if (onTurnCancel) context.signal.removeEventListener('abort', onTurnCancel)
    if (onHumanCancel) context.signal.removeEventListener('abort', onHumanCancel)
    context.signal.removeEventListener('abort', onTurnAbort)
  }
}

const runOne = async (call: ToolCall, options: ExecuteOptions): Promise<ToolExecution> => {
  const started = Date.now()
  const finish = (partial: Omit<ToolExecution, 'callId' | 'name' | 'durationMs'>): ToolExecution => ({
    callId: call.callId,
    name: call.name,
    durationMs: Date.now() - started,
    ...partial,
  })

  if (options.signal.aborted) {
    return finish({ status: 'cancelled', output: '', message: 'The request was cancelled.' })
  }
  const tool = options.registry.get(call.name)
  if (!tool) {
    return finish({ status: 'rejected', output: '', message: `Unknown tool: ${call.name}` })
  }
  const missing = tool.permissions.filter((permission) => !options.granted.has(permission))
  if (missing.length > 0) {
    return finish({
      status: 'rejected',
      output: '',
      message: `Permission denied for ${tool.name}: ${missing.join(', ')}`,
    })
  }
  const parsed = parseToolArguments(call.arguments)
  if (!parsed.ok) {
    return finish({ status: 'rejected', output: '', message: parsed.reason })
  }
  const issues = validateAgainstSchema(parsed.value, tool.inputSchema)
  if (issues.length > 0) {
    return finish({ status: 'rejected', output: '', message: issues.join('; ') })
  }

  try {
    const output = await withTimeout(
      tool,
      parsed.value,
      { signal: options.signal, callId: call.callId, granted: options.granted },
      Math.max(1, options.humanWaitBudgetMs ?? HUMAN_WAIT_BUDGET_MS),
    )
    // A tool may resolve cleanly after its signal was aborted. The turn is
    // still cancelled: never report that result as a successful execution.
    if (options.signal.aborted) {
      return finish({ status: 'cancelled', output: '', message: 'The request was cancelled.' })
    }
    return finish({ status: 'ok', output })
  } catch (error) {
    if (options.signal.aborted) {
      return finish({ status: 'cancelled', output: '', message: 'The request was cancelled.' })
    }
    if (error instanceof EngineError && (error.code === 'tool_timeout' || error.code === 'approval_timeout')) {
      return finish({ status: 'timeout', output: '', message: error.message })
    }
    const message = error instanceof Error ? error.message : String(error)
    return finish({ status: 'failed', output: '', message })
  }
}

/** Execute a batch of calls. Results keep the declaration order. */
export const executeToolCalls = async (
  calls: readonly ToolCall[],
  options: ExecuteOptions,
): Promise<ToolExecution[]> => {
  if (calls.length === 0) return []
  const tools = calls.map((call) => options.registry.get(call.name))
  const canRunInParallel = tools.every((tool) => tool?.parallelSafe === true)
  const limit = Math.max(1, options.concurrency ?? (canRunInParallel ? calls.length : 1))
  const results: ToolExecution[] = []

  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      if (index >= calls.length) return
      results[index] = await runOne(calls[index], options)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, calls.length) }, worker))
  return results
}
