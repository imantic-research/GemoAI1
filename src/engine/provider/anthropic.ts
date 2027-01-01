import { EngineError, errorFromStatus, normalizeError } from '../errors.js'
import { SseDecoder } from '../sse.js'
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
 * Anthropic Messages adapter (native /v1/messages protocol).
 *
 * Handles Anthropic's own wire shape: top-level system prompt, thinking
 * content blocks with signatures, adaptive / manual extended thinking,
 * tool_use / tool_result blocks and the Messages SSE event stream.
 * The engine above sees only ProviderEvent values.
 */

export type AnthropicAdapterOptions = {
  id?: string
  baseUrl: string
  apiKey: string
  version?: string
  beta?: string
  capabilities?: Partial<ProviderCapabilities>
  fetchImpl?: typeof fetch
  connectTimeoutMs?: number
  idleTimeoutMs?: number
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  streaming: true,
  toolCalling: true,
  parallelToolCalls: true,
  vision: true,
  structuredOutput: false,
  reasoning: true,
  usageReporting: true,
}

const messagesUrl = (baseUrl: string): string =>
  providerEndpoint(baseUrl, 'anthropic-messages', 'chat')

const imageBlock = (url: string): Record<string, unknown> | null => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  if (match) {
    return {
      type: 'image',
      source: { type: 'base64', media_type: match[1], data: match[2] },
    }
  }
  if (/^https?:\/\//i.test(url)) {
    return { type: 'image', source: { type: 'url', url } }
  }
  return null
}

const contentBlocks = (content: ChatMessage['content']): Record<string, unknown>[] => {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: Record<string, unknown>[] = []
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text) blocks.push({ type: 'text', text: part.text })
    } else if (part.type === 'image_url') {
      const block = imageBlock(part.image_url.url)
      if (block) blocks.push(block)
    }
  }
  return blocks
}

const parseToolInput = (raw: string): Record<string, unknown> => {
  if (!raw || !raw.trim()) {
    return {}
  }
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { value }
  } catch {
    return {}
  }
}

type AnthropicMessage = { role: 'user' | 'assistant'; content: unknown }

const toAnthropicMessages = (messages: ChatMessage[]): {
  system: string
  messages: AnthropicMessage[]
} => {
  const systemParts: string[] = []
  const out: AnthropicMessage[] = []
  const push = (role: 'user' | 'assistant', content: unknown) => {
    if (Array.isArray(content) && content.length === 0) {
      return
    }
    const last = out.at(-1)
    if (last && last.role === role && Array.isArray(last.content) && Array.isArray(content)) {
      last.content = [...last.content, ...content]
      return
    }
    out.push({ role, content })
  }

  for (const message of messages) {
    if (message.role === 'system') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : contentBlocks(message.content)
              .map((block) => (typeof block.text === 'string' ? block.text : ''))
              .join('\n')
      if (text) systemParts.push(text)
      continue
    }
    if (message.role === 'tool') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : contentBlocks(message.content)
              .map((block) => (typeof block.text === 'string' ? block.text : ''))
              .join('\n')
      push('user', [
        {
          type: 'tool_result',
          tool_use_id: message.toolCallId ?? '',
          content: text,
        },
      ])
      continue
    }
    if (message.role === 'assistant') {
      const blocks: Record<string, unknown>[] = []
      // Reasoning blocks first, with the provider signature kept verbatim so
      // multi-turn continuity works.
      for (const part of message.reasoning ?? []) {
        // Anthropic native /v1/messages rejects thinking blocks with an empty
        // signature. Only replay signed blocks verbatim so multi-turn
        // continuity succeeds without 400 errors.
        if (part.signature && part.signature.trim()) {
          blocks.push({ type: 'thinking', thinking: part.text, signature: part.signature })
        }
      }
      blocks.push(...contentBlocks(message.content))
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseToolInput(call.arguments),
        })
      }
      if (blocks.length > 0) {
        push('assistant', blocks)
      }
      continue
    }
    const blocks = contentBlocks(message.content)
    if (blocks.length > 0) {
      push('user', blocks)
    }
  }
  return { system: systemParts.join('\n\n'), messages: out }
}

const toWireTool = (tool: ToolSpec): Record<string, unknown> => ({
  name: tool.name,
  description: tool.description,
  input_schema: tool.parameters,
})

const mapFinishReason = (raw: string | null | undefined): FinishReason | null => {
  switch (typeof raw === 'string' ? raw.trim() : '') {
    case 'end_turn':
    case 'stop_sequence':
    case 'pause_turn':
      return 'stop'
    case 'tool_use':
      return 'tool_calls'
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length'
    case 'refusal':
      return 'content_filter'
    default:
      return null
  }
}

type WireUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  output_tokens_details?: { thinking_tokens?: number }
}

const usageFrom = (current: Usage, raw: WireUsage | undefined): Usage | null => {
  if (!raw) {
    return null
  }
  const input =
    typeof raw.input_tokens === 'number' ||
    typeof raw.cache_read_input_tokens === 'number' ||
    typeof raw.cache_creation_input_tokens === 'number'
      ? (raw.input_tokens ?? 0) +
        (raw.cache_read_input_tokens ?? 0) +
        (raw.cache_creation_input_tokens ?? 0)
      : current.inputTokens
  const output =
    typeof raw.output_tokens === 'number' ? raw.output_tokens : current.outputTokens
  const cached = raw.cache_read_input_tokens
  const reasoning = raw.output_tokens_details?.thinking_tokens
  return {
    inputTokens: input,
    outputTokens: output,
    ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {}),
    ...(typeof reasoning === 'number' ? { reasoningTokens: reasoning } : {}),
  }
}

type AnthropicEvent = {
  type?: string
  index?: number
  message?: { id?: string; model?: string; usage?: WireUsage }
  content_block?: {
    type?: string
    text?: string
    thinking?: string
    signature?: string
    id?: string
    name?: string
    data?: string
  }
  delta?: {
    type?: string
    text?: string
    thinking?: string
    signature?: string
    partial_json?: string
    stop_reason?: string | null
    stop_details?: unknown
  }
  usage?: WireUsage
  error?: { type?: string; message?: string }
}

export const createAnthropicAdapter = (options: AnthropicAdapterOptions): ProviderAdapter => {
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
      const { system, messages } = toAnthropicMessages(request.messages)
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxOutputTokens ?? 32_000,
        messages,
        stream: true,
      }
      if (system) body.system = system
      if (request.tools && request.tools.length > 0 && capabilities.toolCalling) {
        body.tools = request.tools.map(toWireTool)
        body.tool_choice = { type: 'auto' }
      }
      if (typeof request.temperature === 'number') body.temperature = request.temperature
      if (request.extraBody) Object.assign(body, request.extraBody)
      response = await doFetch(messagesUrl(options.baseUrl), {
        method: 'POST',
        headers: {
          ...providerAuthHeaders('anthropic-messages', options.apiKey, options.baseUrl),
          ...(options.version ? { 'anthropic-version': options.version } : {}),
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(options.beta ? { 'anthropic-beta': options.beta } : {}),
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
      throw errorFromStatus(response.status, detail, response.headers)
    }
    if (!response.body) {
      throw new EngineError('protocol', 'The provider returned an empty stream.')
    }

    const reader = response.body.getReader()
    const decoder = new SseDecoder()
    const toolBlocks = new Map<number, { id: string; name: string }>()
    let finish: FinishReason | null = null
    let sawEvent = false
    let sawOutput = false
    let malformedFrames = 0
    let finished = false
    let usage: Usage = { inputTokens: 0, outputTokens: 0 }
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

    const handleFrame = function* (data: string): Generator<ProviderEvent> {
      if (!data.trim() || data.trim() === '[DONE]') {
        return
      }
      let event: AnthropicEvent
      try {
        event = JSON.parse(data) as AnthropicEvent
      } catch {
        malformedFrames += 1
        return
      }
      if (event.type === 'error') {
        const message = event.error?.message || 'Anthropic stream error'
        const kind = /rate.?limit/i.test(message)
          ? 'rate_limit'
          : /overloaded|unavailable/i.test(message)
            ? 'provider_unavailable'
            : /context|too long/i.test(message)
              ? 'context_overflow'
              : /auth|api.?key/i.test(message)
                ? 'auth'
                : 'provider_unavailable'
        throw new EngineError(kind, message, { retryable: kind !== 'auth' })
      }
      if (event.type === 'message_start') {
        sawEvent = true
        const next = usageFrom(usage, event.message?.usage)
        if (next) {
          usage = next
          yield { type: 'usage', usage }
        }
        return
      }
      if (event.type === 'content_block_start' && event.content_block) {
        sawEvent = true
        const block = event.content_block
        const index = event.index ?? 0
        if (block.type === 'tool_use') {
          const id = block.id ?? `call_${index}`
          const name = block.name ?? ''
          toolBlocks.set(index, { id, name })
          yield { type: 'tool_call.delta', index, id, name }
        } else if (block.type === 'text' && block.text) {
          sawOutput = true
          yield { type: 'text.delta', text: block.text }
        } else if (block.type === 'thinking') {
          if (block.thinking) {
            sawOutput = true
            yield { type: 'reasoning.delta', text: block.thinking }
          }
          if (block.signature) yield { type: 'reasoning.signature', signature: block.signature }
        }
        return
      }
      if (event.type === 'content_block_delta' && event.delta) {
        sawEvent = true
        const delta = event.delta
        const index = event.index ?? 0
        if (delta.type === 'text_delta' && delta.text) {
          sawOutput = true
          yield { type: 'text.delta', text: delta.text }
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          sawOutput = true
          yield { type: 'reasoning.delta', text: delta.thinking }
        } else if (delta.type === 'signature_delta' && delta.signature) {
          yield { type: 'reasoning.signature', signature: delta.signature }
        } else if (delta.type === 'input_json_delta' && delta.partial_json) {
          sawOutput = true
          const call = toolBlocks.get(index)
          yield {
            type: 'tool_call.delta',
            index,
            ...(call ? { id: call.id, name: call.name } : {}),
            argumentsDelta: delta.partial_json,
          }
        }
        return
      }
      if (event.type === 'message_delta') {
        sawEvent = true
        if (event.delta?.stop_reason) {
          finish = mapFinishReason(event.delta.stop_reason)
        }
        const next = usageFrom(usage, event.usage)
        if (next) {
          usage = next
          yield { type: 'usage', usage }
        }
      }
    }

    try {
      for (;;) {
        const read = await Promise.race([reader.read(), armIdle()])
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
        if (read.done) {
          for (const frame of decoder.end()) {
            yield* handleFrame(frame.data)
          }
          break
        }
        for (const frame of decoder.push(read.value)) {
          yield* handleFrame(frame.data)
        }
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

    if (!sawOutput && malformedFrames > 0) {
      throw new EngineError(
        'protocol',
        `The provider stream had ${malformedFrames} unreadable frame(s) and no usable output.`,
        { retryable: true },
      )
    }
    if (!sawEvent) {
      throw new EngineError('protocol', 'The stream ended before any event arrived.')
    }
    yield { type: 'finish', reason: finish ?? 'interrupted' }
  }

  return {
    id: options.id ?? 'anthropic-messages',
    capabilities: () => capabilities,
    stream,
  }
}
