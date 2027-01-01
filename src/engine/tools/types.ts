import type { ToolSpec } from '../provider/types.js'

/**
 * Tool contract. A tool is a capability of the chat app, not an agent.
 * Permissions are checked before execution; the registry is the single
 * authoritative list of tools the model may see.
 */

export type ToolPermission = 'read' | 'write' | 'network' | 'external'

export type ToolContext = {
  signal: AbortSignal
  callId: string
  /** Permissions granted to this request. A tool outside this set is refused. */
  granted: ReadonlySet<ToolPermission>
  /**
   * v3.9 — the human-wait protocol. A tool that needs a human decision (the
   * approval dialog) wraps the wait in this function: the engine stops the
   * execution fence while the decision is pending and restarts it afterwards
   * with the remaining budget, so waiting for a person never counts as tool
   * execution time and can never let a tool run after the turn moved on.
   * The wait itself is bounded (HUMAN_WAIT_BUDGET_MS) and cancellation still
   * settles it immediately.
   */
  waitForHuman: <T>(wait: () => Promise<T>) => Promise<T>
}

export type ToolResult =
  | { ok: true; output: string }
  | { ok: false; code: 'tool_failed' | 'tool_timeout' | 'cancelled' | 'tool_invalid_arguments'; message: string }

export type ToolDefinition = {
  /** Stable identifier. Never reused for a different tool. */
  id: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  permissions: readonly ToolPermission[]
  timeoutMs: number
  /** True only when concurrent runs cannot interfere with each other. */
  parallelSafe: boolean
  execute: (input: Record<string, unknown>, context: ToolContext) => Promise<string>
}

export type ToolCall = { callId: string; name: string; arguments: string }

export type ToolExecution = {
  callId: string
  name: string
  status: 'ok' | 'failed' | 'timeout' | 'cancelled' | 'rejected' | 'duplicate'
  output: string
  message?: string
  durationMs: number
}

export const toToolSpec = (tool: ToolDefinition): ToolSpec => ({
  name: tool.name,
  description: tool.description,
  parameters: tool.inputSchema,
})
