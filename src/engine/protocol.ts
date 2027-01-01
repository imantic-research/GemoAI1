/**
 * Gemo stream protocol — version 1.
 *
 * One documented event protocol for every chat response, independent of the
 * provider dialect. The protocol is versioned: a client that does not know a
 * version must refuse the stream instead of guessing.
 *
 * Rules:
 *  - `seq` starts at 1 and increases by exactly 1 for every event.
 *  - `requestId` is identical for every event of one request.
 *  - Exactly one terminal event is allowed: stream.completed, stream.failed
 *    or stream.cancelled. Nothing follows a terminal event.
 *  - A provider end-of-stream is not a completion. Completion is decided by
 *    the engine from the provider finish reason (see provider/openai.ts).
 */

export const STREAM_PROTOCOL_VERSION = 'gemo.stream/1'

export type Usage = {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  reasoningTokens?: number
}

export type StopReason =
  | 'end_turn'
  | 'tool_use'
  | 'max_tokens'
  | 'content_filter'
  | 'interrupted'

export type ErrorCode =
  | 'auth'
  | 'rate_limit'
  | 'provider_unavailable'
  | 'timeout'
  | 'protocol'
  | 'cancelled'
  | 'context_overflow'
  | 'tool_unknown'
  | 'tool_invalid_arguments'
  | 'tool_timeout'
  | 'approval_timeout'
  | 'tool_duplicate'
  | 'tool_failed'
  | 'internal'

type Base = { requestId: string; seq: number; at: number }

export type StreamEvent =
  | (Base & { type: 'request.accepted' })
  | (Base & { type: 'stream.started'; protocol: string; model: string })
  | (Base & { type: 'message.started'; messageId: string })
  | (Base & { type: 'text.delta'; messageId: string; text: string })
  | (Base & { type: 'reasoning.delta'; messageId: string; text: string })
  | (Base & { type: 'reasoning.signature'; messageId: string; signature: string })
  | (Base & { type: 'tool_call.started'; callId: string; name: string })
  | (Base & { type: 'tool_call.arguments.delta'; callId: string; delta: string })
  | (Base & { type: 'tool_call.completed'; callId: string; name: string; arguments: string })
  | (Base & { type: 'tool.execution.started'; callId: string; name: string })
  | (Base & {
      type: 'tool.execution.completed'
      callId: string
      name: string
      output: string
      durationMs: number
    })
  | (Base & {
      type: 'tool.execution.failed'
      callId: string
      name: string
      code: ErrorCode
      message: string
      durationMs: number
    })
  | (Base & { type: 'usage.updated'; usage: Usage; estimated: boolean })
  | (Base & {
      type: 'message.completed'
      messageId: string
      stopReason: StopReason
      text: string
    })
  | (Base & { type: 'stream.completed'; rounds: number })
  | (Base & {
      type: 'stream.failed'
      code: ErrorCode
      message: string
      retryable: boolean
      /** HTTP status from the provider, when the failure came from a response. */
      status?: number
      /** The provider's own error type from a structured JSON body (e.g. auth_session). */
      serverType?: string
      /** Retry-After from the provider response, in milliseconds. */
      retryAfterMs?: number
    })
  | (Base & { type: 'stream.cancelled'; reason: string })

export type StreamEventType = StreamEvent['type']

export const TERMINAL_EVENTS: ReadonlySet<StreamEventType> = new Set([
  'stream.completed',
  'stream.failed',
  'stream.cancelled',
])

const REQUIRED_FIELDS: Record<StreamEventType, readonly string[]> = {
  'request.accepted': [],
  'stream.started': ['protocol', 'model'],
  'message.started': ['messageId'],
  'text.delta': ['messageId', 'text'],
  'reasoning.delta': ['messageId', 'text'],
  'reasoning.signature': ['messageId', 'signature'],
  'tool_call.started': ['callId', 'name'],
  'tool_call.arguments.delta': ['callId', 'delta'],
  'tool_call.completed': ['callId', 'name', 'arguments'],
  'tool.execution.started': ['callId', 'name'],
  'tool.execution.completed': ['callId', 'name', 'output', 'durationMs'],
  'tool.execution.failed': ['callId', 'name', 'code', 'message', 'durationMs'],
  'usage.updated': ['usage', 'estimated'],
  'message.completed': ['messageId', 'stopReason', 'text'],
  'stream.completed': ['rounds'],
  'stream.failed': ['code', 'message', 'retryable'],
  'stream.cancelled': ['reason'],
}

export type ValidationResult = { ok: true } | { ok: false; issues: string[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Validate one event against the protocol schema. */
export const validateStreamEvent = (value: unknown): ValidationResult => {
  if (!isRecord(value)) {
    return { ok: false, issues: ['event must be an object'] }
  }
  const type = value.type
  if (typeof type !== 'string' || !(type in REQUIRED_FIELDS)) {
    return { ok: false, issues: [`unknown event type: ${String(type)}`] }
  }
  const issues: string[] = []
  if (typeof value.requestId !== 'string' || value.requestId.length === 0) {
    issues.push('requestId must be a non-empty string')
  }
  if (typeof value.seq !== 'number' || !Number.isInteger(value.seq) || value.seq < 1) {
    issues.push('seq must be a positive integer')
  }
  if (typeof value.at !== 'number' || !Number.isFinite(value.at)) {
    issues.push('at must be a finite number')
  }
  for (const field of REQUIRED_FIELDS[type as StreamEventType]) {
    if (!(field in value)) {
      issues.push(`${type}: missing field ${field}`)
    }
  }
  if (type === 'usage.updated') {
    const usage = value.usage
    if (
      !isRecord(usage) ||
      typeof usage.inputTokens !== 'number' ||
      typeof usage.outputTokens !== 'number'
    ) {
      issues.push('usage.updated: usage must carry numeric inputTokens and outputTokens')
    }
  }
  return issues.length === 0 ? { ok: true } : { ok: false, issues }
}

/**
 * Validate a whole stream: monotonic sequence, one request id, one terminal
 * event, and nothing after it.
 */
export const validateStream = (events: readonly unknown[]): ValidationResult => {
  const issues: string[] = []
  let expectedSeq = 1
  let requestId: string | null = null
  let terminal = false
  for (const [index, event] of events.entries()) {
    const result = validateStreamEvent(event)
    if (!result.ok) {
      issues.push(`event ${index}: ${result.issues.join('; ')}`)
      continue
    }
    const typed = event as StreamEvent
    if (terminal) {
      issues.push(`event ${index}: event after a terminal event`)
    }
    if (typed.seq !== expectedSeq) {
      issues.push(`event ${index}: expected seq ${expectedSeq}, got ${typed.seq}`)
    }
    expectedSeq = typed.seq + 1
    if (requestId === null) {
      requestId = typed.requestId
    } else if (typed.requestId !== requestId) {
      issues.push(`event ${index}: requestId changed mid-stream`)
    }
    if (TERMINAL_EVENTS.has(typed.type)) {
      terminal = true
    }
  }
  if (events.length > 0 && !terminal) {
    issues.push('stream has no terminal event')
  }
  return issues.length === 0 ? { ok: true } : { ok: false, issues }
}
