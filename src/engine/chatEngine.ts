import { EngineError, normalizeError } from './errors.js'
import { STREAM_PROTOCOL_VERSION, type StreamEvent, type Usage } from './protocol.js'
import type { ChatMessage, ProviderAdapter, ToolSpec } from './provider/types.js'
import { executeToolCalls } from './tools/executor.js'
import type { ToolRegistry } from './tools/registry.js'
import type { ToolCall, ToolPermission } from './tools/types.js'

/**
 * The chat engine.
 *
 * One responsibility: run a conversation turn. It builds provider requests,
 * streams the answer, executes requested tools, feeds the results back, and
 * finishes with exactly one terminal protocol event.
 *
 * It has no React, no store, no UI state and no autonomous planning. The
 * model decides when to call a tool; the engine only executes authorized
 * tools and returns their results.
 */

export type ChatEngineOptions = {
  requestId: string
  adapter: ProviderAdapter
  model: string
  messages: ChatMessage[]
  tools?: ToolSpec[]
  registry?: ToolRegistry
  granted?: ReadonlySet<ToolPermission>
  signal: AbortSignal
  /** Maximum number of tool rounds after the first model call. */
  maxToolRounds?: number
  /** Maximum executions of the same tool name + arguments in one turn. */
  maxRepeatedToolCalls?: number
  temperature?: number
  maxOutputTokens?: number
  /** Exact output-cap field name for this provider/model. */
  maxOutputField?: string
  /** Provider-specific body fields forwarded to the adapter. */
  extraBody?: Record<string, unknown>
  now?: () => number
  newMessageId?: () => string
}

type PendingCall = { callId: string; name: string; arguments: string }

/** Distribute Omit over the event union so each variant keeps its fields. */
type EventPayload = StreamEvent extends infer Event
  ? Event extends StreamEvent
    ? Omit<Event, 'requestId' | 'seq' | 'at'>
    : never
  : never

const DEFAULT_MAX_TOOL_ROUNDS = 4
const DEFAULT_MAX_REPEATED_TOOL_CALLS = 3

const addUsage = (total: Usage, next: Usage): Usage => ({
  inputTokens: total.inputTokens + next.inputTokens,
  outputTokens: total.outputTokens + next.outputTokens,
  ...(total.cachedInputTokens !== undefined || next.cachedInputTokens !== undefined
    ? { cachedInputTokens: (total.cachedInputTokens ?? 0) + (next.cachedInputTokens ?? 0) }
    : {}),
  ...(total.reasoningTokens !== undefined || next.reasoningTokens !== undefined
    ? { reasoningTokens: (total.reasoningTokens ?? 0) + (next.reasoningTokens ?? 0) }
    : {}),
})

export async function* runChat(options: ChatEngineOptions): AsyncGenerator<StreamEvent> {
  const now = options.now ?? (() => Date.now())
  const newMessageId = options.newMessageId ?? (() => `msg_${Math.random().toString(36).slice(2, 10)}`)
  const maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS
  const maxRepeatedToolCalls = options.maxRepeatedToolCalls ?? DEFAULT_MAX_REPEATED_TOOL_CALLS
  const repeatCounts = new Map<string, number>()
  let seq = 0
  const emit = (event: EventPayload): StreamEvent =>
    ({ ...event, requestId: options.requestId, seq: ++seq, at: now() }) as StreamEvent

  const messages: ChatMessage[] = [...options.messages]
  let usage: Usage = { inputTokens: 0, outputTokens: 0 }
  let rounds = 0

  yield emit({ type: 'request.accepted' })
  yield emit({ type: 'stream.started', protocol: STREAM_PROTOCOL_VERSION, model: options.model })

  for (;;) {
    if (options.signal.aborted) {
      yield emit({ type: 'stream.cancelled', reason: 'client_cancelled' })
      return
    }
    rounds += 1
    const messageId = newMessageId()
    yield emit({ type: 'message.started', messageId })

    const calls = new Map<number, PendingCall>()
    let text = ''
    let reasoningText = ''
    let reasoningSignature = ''
    let finish: 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'interrupted' | null = null

    try {
      for await (const event of options.adapter.stream({
        model: options.model,
        messages,
        tools: options.tools,
        temperature: options.temperature,
        maxOutputTokens: options.maxOutputTokens,
        maxOutputField: options.maxOutputField,
        extraBody: options.extraBody,
        signal: options.signal,
      })) {
        if (options.signal.aborted) {
          yield emit({ type: 'stream.cancelled', reason: 'client_cancelled' })
          return
        }
        switch (event.type) {
          case 'text.delta':
            text += event.text
            yield emit({ type: 'text.delta', messageId, text: event.text })
            break
          case 'reasoning.delta':
            reasoningText += event.text
            yield emit({ type: 'reasoning.delta', messageId, text: event.text })
            break
          case 'reasoning.signature':
            reasoningSignature += event.signature
            yield emit({ type: 'reasoning.signature', messageId, signature: event.signature })
            break
          case 'tool_call.delta': {
            const existing = calls.get(event.index)
            if (!existing) {
              const callId = event.id ?? `call_${event.index}`
              const name = event.name ?? ''
              calls.set(event.index, { callId, name, arguments: event.argumentsDelta ?? '' })
              yield emit({ type: 'tool_call.started', callId, name })
            } else {
              if (event.name && !existing.name) existing.name = event.name
              if (event.argumentsDelta) existing.arguments += event.argumentsDelta
            }
            if (event.argumentsDelta) {
              yield emit({
                type: 'tool_call.arguments.delta',
                callId: existing?.callId ?? event.id ?? `call_${event.index}`,
                delta: event.argumentsDelta,
              })
            }
            break
          }
          case 'usage':
            usage = addUsage(usage, event.usage)
            yield emit({ type: 'usage.updated', usage, estimated: false })
            break
          case 'finish':
            finish = event.reason
            break
        }
      }
    } catch (error) {
      if (options.signal.aborted) {
        yield emit({ type: 'stream.cancelled', reason: 'client_cancelled' })
        return
      }
      const normalized = normalizeError(error, options.signal)
      yield emit({
        type: 'stream.failed',
        code: normalized.code,
        message: normalized.message,
        retryable: normalized.retryable,
        ...(normalized.status !== undefined ? { status: normalized.status } : {}),
        ...(normalized.serverType !== undefined ? { serverType: normalized.serverType } : {}),
        ...(normalized.retryAfterMs !== undefined ? { retryAfterMs: normalized.retryAfterMs } : {}),
      })
      return
    }

    // Cancelling a fetch can end the reader cleanly without throwing. Check
    // the signal before deciding it was a protocol failure.
    if (options.signal.aborted) {
      yield emit({ type: 'stream.cancelled', reason: 'client_cancelled' })
      return
    }

    if (finish === null) {
      yield emit({
        type: 'stream.failed',
        code: 'protocol',
        message: 'The provider stream ended without a finish reason.',
        retryable: false,
      })
      return
    }

    const ordered = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call)
    // A provider that declares tool_calls but streams no call data did not
    // finish the answer: treating it as end_turn hid a truncated/corrupt
    // round behind an "empty answer" error. Report the protocol failure.
    if (finish === 'tool_calls' && ordered.length === 0) {
      yield emit({
        type: 'stream.failed',
        code: 'protocol',
        message: 'The provider requested tool calls but no tool call data arrived.',
        retryable: true,
      })
      return
    }
    const wantsTools = finish === 'tool_calls' && ordered.length > 0

    if (wantsTools && rounds <= maxToolRounds) {
      for (const call of ordered) {
        yield emit({
          type: 'tool_call.completed',
          callId: call.callId,
          name: call.name,
          arguments: call.arguments,
        })
      }
      messages.push({
        role: 'assistant',
        content: text || null,
        toolCalls: ordered.map((call) => ({ id: call.callId, name: call.name, arguments: call.arguments })),
        ...(reasoningText || reasoningSignature
          ? {
              reasoning: [
                { text: reasoningText, ...(reasoningSignature ? { signature: reasoningSignature } : {}) },
              ],
            }
          : {}),
      })

      const toolCalls: ToolCall[] = ordered.map((call) => ({
        callId: call.callId,
        name: call.name,
        arguments: call.arguments,
      }))
      // Duplicate guard: the same name + arguments may run at most
      // maxRepeatedToolCalls times in one turn. The refusal is explicit and
      // is returned to the model, so it can use the earlier result instead of
      // looping on the same call.
      const duplicateAt = new Set<number>()
      const executable: ToolCall[] = []
      for (const [index, call] of toolCalls.entries()) {
        const key = `${call.name}\u0000${call.arguments}`
        const count = (repeatCounts.get(key) ?? 0) + 1
        repeatCounts.set(key, count)
        if (count > maxRepeatedToolCalls) {
          duplicateAt.add(index)
        } else {
          executable.push(call)
        }
      }
      for (const call of executable) {
        yield emit({ type: 'tool.execution.started', callId: call.callId, name: call.name })
      }
      const executed = options.registry
        ? await executeToolCalls(executable, {
            registry: options.registry,
            signal: options.signal,
            granted: options.granted ?? new Set(),
          })
        : executable.map((call) => ({
            callId: call.callId,
            name: call.name,
            status: 'rejected' as const,
            output: '',
            message: 'No tool registry is configured.',
            durationMs: 0,
          }))
      let executedIndex = 0
      const results = toolCalls.map((call, index) => {
        if (!duplicateAt.has(index)) {
          return executed[executedIndex++]!
        }
        return {
          callId: call.callId,
          name: call.name,
          status: 'duplicate' as const,
          output: '',
          message: `Duplicate tool call refused: "${call.name}" with identical arguments already ran ${maxRepeatedToolCalls} times in this turn. Use the earlier result and continue.`,
          durationMs: 0,
        }
      })

      for (const result of results) {
        if (result.status === 'ok') {
          yield emit({
            type: 'tool.execution.completed',
            callId: result.callId,
            name: result.name,
            output: result.output,
            durationMs: result.durationMs,
          })
          messages.push({ role: 'tool', content: result.output, toolCallId: result.callId })
        } else {
          const code =
            result.status === 'timeout'
              ? 'tool_timeout'
              : result.status === 'cancelled'
                ? 'cancelled'
                : result.status === 'duplicate'
                  ? 'tool_duplicate'
                  : result.status === 'rejected'
                    ? 'tool_invalid_arguments'
                    : 'tool_failed'
          yield emit({
            type: 'tool.execution.failed',
            callId: result.callId,
            name: result.name,
            code,
            message: result.message ?? 'The tool failed.',
            durationMs: result.durationMs,
          })
          // The model must see the failure. A failed tool never becomes a
          // successful result.
          messages.push({
            role: 'tool',
            content: `ERROR: ${result.message ?? 'The tool failed.'}`,
            toolCallId: result.callId,
          })
        }
      }
      if (options.signal.aborted) {
        yield emit({ type: 'stream.cancelled', reason: 'client_cancelled' })
        return
      }
      continue
    }

    const stopReason =
      finish === 'length'
        ? 'max_tokens'
        : finish === 'content_filter'
          ? 'content_filter'
          : finish === 'interrupted'
            ? 'interrupted'
            : wantsTools
              ? 'tool_use'
              : 'end_turn'

    yield emit({ type: 'message.completed', messageId, stopReason, text })
    yield emit({ type: 'stream.completed', rounds })
    return
  }
}

/** True when the engine produced a real completion (not a failure). */
export const isCompleted = (events: readonly StreamEvent[]): boolean =>
  events.some((event) => event.type === 'stream.completed')

/** Collect the visible text of one assistant message. */
export const textOf = (events: readonly StreamEvent[], messageId?: string): string =>
  events
    .filter(
      (event): event is Extract<StreamEvent, { type: 'text.delta' }> =>
        event.type === 'text.delta' && (messageId === undefined || event.messageId === messageId),
    )
    .map((event) => event.text)
    .join('')

export { EngineError }
