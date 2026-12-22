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
}

const withTimeout = async (
  tool: ToolDefinition,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<string> => {
  const controller = new AbortController()
  const onAbort = () => controller.abort(context.signal.reason)
  if (context.signal.aborted) controller.abort(context.signal.reason)
  else context.signal.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | null = null
  let onCancel: (() => void) | null = null
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new EngineError('tool_timeout', `Tool ${tool.name} exceeded ${tool.timeoutMs}ms.`)),
        tool.timeoutMs,
      )
    })
    // Cancellation must settle the race immediately. A tool that ignores its
    // signal must not keep the whole turn blocked until its fence timeout.
    const cancelled = new Promise<never>((_, reject) => {
      onCancel = () => reject(new EngineError('cancelled', 'The request was cancelled.'))
      if (context.signal.aborted) onCancel()
      else context.signal.addEventListener('abort', onCancel, { once: true })
    })
    return await Promise.race([
      tool.execute(input, { ...context, signal: controller.signal }),
      timeout,
      cancelled,
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onCancel) context.signal.removeEventListener('abort', onCancel)
    context.signal.removeEventListener('abort', onAbort)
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
    const output = await withTimeout(tool, parsed.value, {
      signal: options.signal,
      callId: call.callId,
      granted: options.granted,
    })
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
    if (error instanceof EngineError && error.code === 'tool_timeout') {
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
