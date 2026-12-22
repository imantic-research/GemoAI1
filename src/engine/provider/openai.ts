import { EngineError, errorFromStatus, normalizeError } from '../errors.js'
import { SseDecoder } from '../sse.js'
import { createThinkTagSplitter } from '../thinkTagSplitter.js'
import type { Usage } from '../protocol.js'
import { providerAuthHeaders, providerEndpoint } from '../../services/providers/core/protocol.js'
import type {
  ChatMessage,
  FinishReason,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderEvent,
  ProviderRequest,
  ToolSpec,
} from './types.js'

/**
 * OpenAI-compatible chat-completions adapter.
 *
 * All provider-specific protocol details live here: request shape, SSE/NDJSON
 * frame shape, reasoning field aliases + inline <think> tags, array content
 * parts, tool-call delta assembly, usage fields, finish reasons.
 * The engine above it sees only ProviderEvent values.
 */

export type OpenAIAdapterOptions = {
  id?: string
  baseUrl: string
  apiKey: string
  capabilities?: Partial<ProviderCapabilities>
  fetchImpl?: typeof fetch
  /** Extra request headers (for example Anthropic-style auth). */
  headers?: Record<string, string>
  /** Send stream_options.include_usage. Disable for providers that reject it. */
  includeUsage?: boolean
  /** Time to wait for response headers. */
  connectTimeoutMs?: number
  /** Time to wait for the next byte once the stream started. */
  idleTimeoutMs?: number
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  streaming: true,
  toolCalling: true,
  parallelToolCalls: true,
  vision: false,
  structuredOutput: false,
  reasoning: true,
  usageReporting: true,
}

type WireToolCall = {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

type WireContentPart = {
  type?: string
  text?: string
  thinking?: string
  reasoning?: string
}

type WireDelta = {
  content?: string | WireContentPart[] | null
  tool_calls?: WireToolCall[]
  [key: string]: unknown
}

type WireChunk = {
  id?: string
  model?: string
  choices?: {
    delta?: WireDelta
    message?: WireDelta
    finish_reason?: string | null
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number | null }
    completion_tokens_details?: { reasoning_tokens?: number | null }
  } | null
  error?: { message?: string }
}

const REASONING_FIELDS = ['reasoning_content', 'reasoning_text', 'reasoning', 'thinking'] as const

/** Extract reasoning text from one OpenAI-compatible delta, without duplicates. */
export const reasoningTextFromDelta = (delta: Record<string, unknown>): string => {
  for (const field of REASONING_FIELDS) {
    const value = delta[field]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      const text = record.content ?? record.text
      if (typeof text === 'string' && text.length > 0) {
        return text
      }
    }
  }
  // OpenRouter reasoning_details array: [{ type: 'reasoning.text', text: '...' }]
  const details = delta.reasoning_details
  if (Array.isArray(details)) {
    let combined = ''
    for (const item of details) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>
        if (typeof record.text === 'string' && record.text) {
          combined += record.text
        } else if (typeof record.summary === 'string' && record.summary) {
          combined += record.summary
        }
      }
    }
    if (combined) return combined
  }
  return ''
}

const toWireMessage = (message: ChatMessage): Record<string, unknown> => {
  const wire: Record<string, unknown> = { role: message.role, content: message.content }
  // Reasoning of a tool-call round travels back to the model as
  // reasoning_content. Providers with interleaved thinking (DeepSeek, Kimi,
  // GLM, MiniMax) require it on that assistant message; history turns never
  // carry reasoning here, so earlier-turn reasoning is not replayed.
  if (message.toolCalls && message.toolCalls.length > 0 && message.reasoning && message.reasoning.length > 0) {
    const reasoning = message.reasoning
      .map((part) => part.text)
      .filter((part) => part.trim().length > 0)
      .join('\n\n')
    if (reasoning) {
      wire.reasoning_content = reasoning
    }
  }
  if (message.toolCalls && message.toolCalls.length > 0) {
    wire.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
    }))
  }
  if (message.toolCallId) wire.tool_call_id = message.toolCallId
  return wire
}

const toWireTool = (tool: ToolSpec): Record<string, unknown> => ({
  type: 'function',
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
})

export const mapFinishReason = (raw: string | null | undefined): FinishReason | null => {
  switch (typeof raw === 'string' ? raw.trim().toLowerCase() : '') {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
      return 'stop'
    case 'tool_calls':
    case 'function_call':
    case 'tool_use':
      return 'tool_calls'
    case 'length':
    case 'max_tokens':
      return 'length'
    case 'content_filter':
    case 'refusal':
      return 'content_filter'
    default:
      return null
  }
}

const toUsage = (usage: NonNullable<WireChunk['usage']>): Usage | null => {
  const input = usage.prompt_tokens
  const output = usage.completion_tokens
  if (typeof input !== 'number' && typeof output !== 'number') return null
  const cached = usage.prompt_tokens_details?.cached_tokens
  const reasoning = usage.completion_tokens_details?.reasoning_tokens
  return {
    inputTokens: typeof input === 'number' ? input : 0,
    outputTokens: typeof output === 'number' ? output : 0,
    ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {}),
    ...(typeof reasoning === 'number' ? { reasoningTokens: reasoning } : {}),
  }
}

export const createOpenAICompatibleAdapter = (options: OpenAIAdapterOptions): ProviderAdapter => {
  const doFetch = options.fetchImpl ?? fetch
  const capabilities: ProviderCapabilities = { ...DEFAULT_CAPABILITIES, ...options.capabilities }
  const connectTimeoutMs = options.connectTimeoutMs ?? 90_000
  // Matches the connect timeout and the SPA watchdog hard stall: a long
  // thinking phase may legitimately send no delta for longer than 45s.
  const idleTimeoutMs = options.idleTimeoutMs ?? 90_000

  const stream = async function* (request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    if (!capabilities.streaming) {
      throw new EngineError('protocol', 'This provider/model does not support streaming.')
    }
    const connectController = new AbortController()
    const onAbort = () => connectController.abort(request.signal.reason)
    if (request.signal.aborted) connectController.abort(request.signal.reason)
    else request.signal.addEventListener('abort', onAbort, { once: true })
    const connectTimer = setTimeout(
      () =>
        connectController.abort(
          new EngineError('timeout', 'The provider did not answer in time.', { retryable: true })
        ),
      connectTimeoutMs
    )

    let response: Response
    try {
      const body: Record<string, unknown> = {
        model: request.model,
        messages: request.messages.map(toWireMessage),
        stream: true,
        ...(options.includeUsage === false ? {} : { stream_options: { include_usage: true } }),
      }
      if (request.tools && request.tools.length > 0 && capabilities.toolCalling) {
        body.tools = request.tools.map(toWireTool)
        body.tool_choice = 'auto'
      }
      if (typeof request.temperature === 'number') body.temperature = request.temperature
      if (typeof request.maxOutputTokens === 'number') {
        body[request.maxOutputField ?? 'max_tokens'] = request.maxOutputTokens
      }
      if (request.extraBody) Object.assign(body, request.extraBody)
      const url = providerEndpoint(options.baseUrl, 'openai-chat', 'chat')
      const authHeaders = providerAuthHeaders('openai-chat', options.apiKey, options.baseUrl)
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...options.headers,
        },
        body: JSON.stringify(body),
        signal: connectController.signal,
      })
    } catch (error) {
      throw normalizeError(error, request.signal)
    } finally {
      clearTimeout(connectTimer)
      request.signal.removeEventListener('abort', onAbort)
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw errorFromStatus(response.status, detail)
    }

    const thinkSplitter = createThinkTagSplitter()
    const calls = new Map<number, { id: string; name: string }>()
    let finish: FinishReason | null = null
    let sawDone = false
    let sawEvent = false

    const emitContentText = function* (text: string): Generator<ProviderEvent> {
      for (const piece of thinkSplitter.push(text)) {
        yield piece.type === 'reasoning'
          ? { type: 'reasoning.delta', text: piece.text }
          : { type: 'text.delta', text: piece.text }
      }
    }

    const handleFrame = function* (data: string): Generator<ProviderEvent> {
      let chunk: WireChunk
      try {
        chunk = JSON.parse(data) as WireChunk
      } catch {
        return
      }
      if (chunk.error?.message) {
        throw new EngineError('provider_unavailable', chunk.error.message, { retryable: true })
      }
      const choice = chunk.choices?.[0]
      if (choice) sawEvent = true
      const delta = choice?.delta ?? choice?.message
      if (delta) {
        // Every documented reasoning field alias (reasoning_content, reasoning,
        // reasoning_text, thinking, reasoning_details) is normalized here.
        const reasoning = reasoningTextFromDelta(delta as Record<string, unknown>)
        if (reasoning) {
          yield { type: 'reasoning.delta', text: reasoning }
        }
        if (typeof delta.content === 'string' && delta.content) {
          yield* emitContentText(delta.content)
        } else if (Array.isArray(delta.content)) {
          for (const part of delta.content) {
            if (!part || typeof part !== 'object') continue
            if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking) {
              yield { type: 'reasoning.delta', text: part.thinking }
            } else if (typeof part.reasoning === 'string' && part.reasoning) {
              yield { type: 'reasoning.delta', text: part.reasoning }
            } else if (typeof part.text === 'string' && part.text) {
              yield* emitContentText(part.text)
            }
          }
        }
      }
      for (const call of delta?.tool_calls ?? []) {
        const index = typeof call.index === 'number' ? call.index : calls.size
        const existing = calls.get(index)
        if (call.id && !existing) calls.set(index, { id: call.id, name: call.function?.name ?? '' })
        else if (call.function?.name && existing) existing.name = call.function.name
        yield {
          type: 'tool_call.delta',
          index,
          ...(call.id ? { id: call.id } : {}),
          ...(call.function?.name ? { name: call.function.name } : {}),
          ...(call.function?.arguments ? { argumentsDelta: call.function.arguments } : {}),
        }
      }
      if (chunk.usage) {
        const usage = toUsage(chunk.usage)
        if (usage) yield { type: 'usage', usage }
      }
      if (choice?.finish_reason) {
        finish = mapFinishReason(choice.finish_reason)
      }
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    const isJsonFallback = contentType.includes('application/json') && !contentType.includes('ndjson')
    if (isJsonFallback) {
      // Upstream ignored stream:true and returned a single JSON completion object.
      const detail = await response.text().catch(() => '')
      let parsed: WireChunk | null = null
      try {
        parsed = JSON.parse(detail) as WireChunk
      } catch {
        parsed = null
      }
      if (!parsed || (!parsed.choices?.length && !parsed.error?.message)) {
        throw new EngineError('protocol', detail.trim() || 'The provider did not return an event stream.')
      }
      yield* handleFrame(detail)
      for (const piece of thinkSplitter.flush()) {
        yield piece.type === 'reasoning'
          ? { type: 'reasoning.delta', text: piece.text }
          : { type: 'text.delta', text: piece.text }
      }
      yield { type: 'finish', reason: finish ?? 'stop' }
      return
    }
    const isNdjson = contentType.includes('application/x-ndjson') || contentType.includes('application/ndjson')
    if (
      contentType &&
      !contentType.includes('text/event-stream') &&
      !isNdjson &&
      !contentType.includes('text/plain')
    ) {
      const detail = await response.text().catch(() => '')
      throw new EngineError('protocol', detail.trim() || 'The provider did not return an event stream.')
    }
    if (!response.body) {
      throw new EngineError('protocol', 'The provider returned an empty stream.')
    }

    const reader = response.body.getReader()
    const decoder = new SseDecoder()
    const textDecoder = new TextDecoder()
    let ndjsonCarry = ''
    let finished = false
    let idleTimer: ReturnType<typeof setTimeout> | null = null

    const armIdle = (): Promise<never> =>
      new Promise<never>((_, reject) => {
        idleTimer = setTimeout(() => {
          reject(new EngineError('timeout', 'The stream stopped sending data.', { retryable: true }))
          reader.cancel().catch(() => undefined)
        }, idleTimeoutMs)
      })

    const onReaderAbort = () => {
      void reader.cancel(request.signal.reason).catch(() => undefined)
    }
    request.signal.addEventListener('abort', onReaderAbort, { once: true })
    // The abort may have happened between fetch() and this listener.
    if (request.signal.aborted) onReaderAbort()

    try {
      for (;;) {
        const read = await Promise.race([reader.read(), armIdle()])
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
        if (isNdjson) {
          if (read.done) {
            const tail = (ndjsonCarry + textDecoder.decode()).trim()
            if (tail) yield* handleFrame(tail)
            break
          }
          ndjsonCarry += textDecoder.decode(read.value, { stream: true })
          const lines = ndjsonCarry.split(/\r?\n/)
          ndjsonCarry = lines.pop() ?? ''
          for (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line) continue
            if (line === '[DONE]') {
              sawDone = true
              break
            }
            yield* handleFrame(line.startsWith('data:') ? line.slice(5).trim() : line)
          }
          if (sawDone) break
          continue
        }
        if (read.done) {
          for (const frame of decoder.end()) {
            if (frame.data === '[DONE]') {
              sawDone = true
              continue
            }
            yield* handleFrame(frame.data)
          }
          break
        }
        for (const frame of decoder.push(read.value)) {
          if (frame.data === '[DONE]') {
            sawDone = true
            continue
          }
          yield* handleFrame(frame.data)
        }
        if (sawDone) break
      }
      for (const piece of thinkSplitter.flush()) {
        yield piece.type === 'reasoning'
          ? { type: 'reasoning.delta', text: piece.text }
          : { type: 'text.delta', text: piece.text }
      }
      finished = true
    } catch (error) {
      throw normalizeError(error, request.signal)
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      request.signal.removeEventListener('abort', onReaderAbort)
      // Early exit (consumer break), cancellation or an error must close the
      // response body instead of leaving the connection open.
      if (!finished) {
        await reader.cancel(request.signal.reason).catch(() => undefined)
      }
      try {
        reader.releaseLock()
      } catch {
        // Lock is already released when the stream was cancelled.
      }
    }

    if (!sawEvent && !sawDone) {
      throw new EngineError('protocol', 'The stream ended before any event arrived.')
    }
    // A provider EOF is not a completion. Without a finish reason the turn is
    // interrupted, even when [DONE] arrived.
    yield { type: 'finish', reason: finish ?? 'interrupted' }
  }

  return {
    id: options.id ?? 'openai-compatible',
    capabilities: () => capabilities,
    stream,
  }
}
