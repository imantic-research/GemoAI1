import type { MessageStreamEvent, MessageUsage, StopReason } from '../api/types.js'
import type { StreamEvent, Usage } from '../../engine/protocol.js'

/**
 * Frontend adapter: `gemo.stream/1` -> the reply event model the chat UI
 * already renders (`MessageStreamEvent`).
 *
 * This module is pure. It owns block lifecycle, duplicate protection and
 * terminal handling. It does not parse SSE and does not talk to a provider.
 */

export class EngineStreamFailure extends Error {
  readonly code: string
  readonly retryable: boolean
  /** HTTP status from the provider, when the failure came from a response. */
  readonly status?: number
  /** The provider's own error type from a structured JSON body (e.g. auth_session). */
  readonly serverType?: string
  /** Retry-After from the provider response, in milliseconds. */
  readonly retryAfterMs?: number

  constructor(
    code: string,
    message: string,
    retryable: boolean,
    status?: number,
    extra?: { serverType?: string; retryAfterMs?: number }
  ) {
    super(message)
    this.name = 'EngineStreamFailure'
    this.code = code
    this.retryable = retryable
    this.status = status
    this.serverType = extra?.serverType
    this.retryAfterMs = extra?.retryAfterMs
  }
}

const toMessageUsage = (usage: Usage): MessageUsage => {
  const cached = usage.cachedInputTokens ?? 0
  return {
    input_tokens: Math.max(0, usage.inputTokens - Math.min(cached, usage.inputTokens)),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: Math.max(0, cached),
    output_tokens: usage.outputTokens,
    ...(usage.reasoningTokens !== undefined ? { reasoning_tokens: usage.reasoningTokens } : {}),
  }
}

const STOP_REASONS: ReadonlySet<string> = new Set([
  'end_turn',
  'tool_use',
  'max_tokens',
  'content_filter',
  'interrupted',
])

export type EngineEventMapper = {
  map(event: StreamEvent): MessageStreamEvent[]
}

export const createEngineEventMapper = (options: { model: string }): EngineEventMapper => {
  let open: { index: number; kind: 'text' | 'thinking' } | null = null
  let nextIndex = 0
  let started = false
  let usage: MessageUsage | undefined
  let finished = false

  const closeBlock = (out: MessageStreamEvent[]): void => {
    if (open) {
      out.push({ type: 'content_block_stop', index: open.index })
      open = null
    }
  }

  const openBlock = (kind: 'text' | 'thinking', out: MessageStreamEvent[]): number => {
    closeBlock(out)
    const index = nextIndex
    nextIndex += 1
    open = { index, kind }
    out.push({
      type: 'content_block_start',
      index,
      content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' },
    })
    return index
  }

  return {
    map(event: StreamEvent): MessageStreamEvent[] {
      if (finished) {
        return []
      }
      const out: MessageStreamEvent[] = []
      switch (event.type) {
        case 'message.started':
          if (!started) {
            started = true
            out.push({
              type: 'message_start',
              message: {
                id: event.messageId,
                model: options.model,
                usage: {
                  input_tokens: 0,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                  output_tokens: 0,
                },
              },
            })
          }
          break
        case 'text.delta': {
          const index = open?.kind === 'text' ? open.index : openBlock('text', out)
          out.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: event.text } })
          break
        }
        case 'reasoning.delta': {
          const index = open?.kind === 'thinking' ? open.index : openBlock('thinking', out)
          out.push({
            type: 'content_block_delta',
            index,
            delta: { type: 'thinking_delta', thinking: event.text },
          })
          break
        }
        case 'reasoning.signature': {
          const index = open?.kind === 'thinking' ? open.index : openBlock('thinking', out)
          out.push({
            type: 'content_block_delta',
            index,
            delta: { type: 'signature_delta', signature: event.signature },
          })
          break
        }
        case 'tool_call.started':
          // The tool card is created by the tool runtime, not by a text block.
          closeBlock(out)
          break
        case 'usage.updated':
          usage = toMessageUsage(event.usage)
          break
        case 'message.completed': {
          closeBlock(out)
          const stopReason: StopReason = STOP_REASONS.has(event.stopReason)
            ? (event.stopReason as StopReason)
            : 'interrupted'
          out.push({
            type: 'message_delta',
            delta: { stop_reason: stopReason, stop_sequence: null },
            usage,
          })
          break
        }
        case 'stream.completed':
          closeBlock(out)
          finished = true
          out.push({ type: 'message_stop' })
          break
        case 'stream.failed':
          finished = true
          throw new EngineStreamFailure(event.code, event.message, event.retryable, event.status, {
            serverType: event.serverType,
            retryAfterMs: event.retryAfterMs,
          })
        case 'stream.cancelled':
          finished = true
          closeBlock(out)
          break
        default:
          break
      }
      return out
    },
  }
}
