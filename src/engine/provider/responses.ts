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
 * OpenAI Responses API adapter (/responses SSE protocol).
 *
 * Supports real-time streaming of:
 *   - response.output_text.delta
 *   - response.reasoning_summary_text.delta / response.reasoning_text.delta
 *   - response.output_item.added (function_call)
 *   - response.function_call_arguments.delta
 *   - response.completed / response.incomplete / response.failed / error
 */

export type ResponsesAdapterOptions = {
  id?: string
  baseUrl: string
  apiKey: string
  capabilities?: Partial<ProviderCapabilities>
  fetchImpl?: typeof fetch
  headers?: Record<string, string>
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

const toInputContent = (content: ChatMessage['content'], role: 'user' | 'assistant'): unknown[] => {
  const textType = role === 'assistant' ? 'output_text' : 'input_text'
  if (typeof content === 'string') {
    return content ? [{ type: textType, text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const items: unknown[] = []
  for (const part of content) {
    if (part.type === 'text' && part.text) {
      items.push({ type: textType, text: part.text })
    } else if (part.type === 'image_url' && role === 'user' && part.image_url?.url) {
      items.push({ type: 'input_image', image_url: part.image_url.url })
    }
  }
  return items
}

const toResponsesInput = (
  messages: ChatMessage[]
): { instructions: string; input: Record<string, unknown>[] } => {
  const instructions: string[] = []
  const input: Record<string, unknown>[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : Array.isArray(message.content)
            ? message.content
                .map((p) => (p.type === 'text' ? p.text : ''))
                .filter(Boolean)
                .join('\n')
            : ''
      if (text) instructions.push(text)
      continue
    }
    if (message.role === 'tool') {
      const output =
        typeof message.content === 'string'
          ? message.content
          : Array.isArray(message.content)
            ? message.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
            : ''
      input.push({
        type: 'function_call_output',
        call_id: message.toolCallId ?? '',
        output,
      })
      continue
    }
    if (message.role === 'assistant') {
      const content = toInputContent(message.content, 'assistant')
      if (content.length > 0) {
        input.push({ type: 'message', role: 'assistant', content })
      }
      for (const call of message.toolCalls ?? []) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        })
      }
      continue
    }
    const content = toInputContent(message.content, 'user')
    if (content.length > 0) {
      input.push({ type: 'message', role: 'user', content })
    }
  }
  return { instructions: instructions.join('\n\n'), input }
}

const toWireTool = (tool: ToolSpec): Record<string, unknown> => ({
  type: 'function',
  name: tool.name,
  description: tool.description,
  parameters: tool.parameters,
})

type ResponsesUsage = {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
  output_tokens_details?: { reasoning_tokens?: number }
}

const toUsage = (raw: ResponsesUsage | undefined): Usage | null => {
  if (!raw) return null
  if (typeof raw.input_tokens !== 'number' && typeof raw.output_tokens !== 'number') return null
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    ...(typeof raw.input_tokens_details?.cached_tokens === 'number'
      ? { cachedInputTokens: raw.input_tokens_details.cached_tokens }
      : {}),
    ...(typeof raw.output_tokens_details?.reasoning_tokens === 'number'
      ? { reasoningTokens: raw.output_tokens_details.reasoning_tokens }
      : {}),
  }
}

export const createResponsesAdapter = (options: ResponsesAdapterOptions): ProviderAdapter => {
  const doFetch = options.fetchImpl ?? fetch
  const capabilities: ProviderCapabilities = { ...DEFAULT_CAPABILITIES, ...options.capabilities }
  const connectTimeoutMs = options.connectTimeoutMs ?? 90_000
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
      const { instructions, input } = toResponsesInput(request.messages)
      const body: Record<string, unknown> = {
        model: request.model,
        input,
        stream: true,
      }
      if (instructions) body.instructions = instructions
      if (request.tools && request.tools.length > 0 && capabilities.toolCalling) {
        body.tools = request.tools.map(toWireTool)
        body.tool_choice = 'auto'
      }
      if (typeof request.temperature === 'number') body.temperature = request.temperature
      if (typeof request.maxOutputTokens === 'number') {
        body.max_output_tokens = request.maxOutputTokens
      }
      if (request.extraBody) {
        for (const [key, value] of Object.entries(request.extraBody)) {
          // Avoid leaking Chat Completions-only fields to /responses
          if (key === 'stream_options' || key === 'max_tokens' || key === 'max_completion_tokens') {
            continue
          }
          body[key] = value
        }
      }
      const url = providerEndpoint(options.baseUrl, 'openai-responses', 'chat')
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          ...providerAuthHeaders('openai-responses', options.apiKey, options.baseUrl),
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
      throw errorFromStatus(response.status, detail, response.headers)
    }
    if (!response.body) {
      throw new EngineError('protocol', 'The provider returned an empty stream.')
    }

    const reader = response.body.getReader()
    const decoder = new SseDecoder()
    const thinkSplitter = createThinkTagSplitter()
    const calls = new Map<string, { index: number; id: string; name: string }>()
    let nextCallIndex = 0
    let finish: FinishReason | null = null
    let sawEvent = false
    let sawOutput = false
    let malformedFrames = 0
    let sawToolCall = false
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
    if (request.signal.aborted) onReaderAbort()

    const emitText = function* (text: string): Generator<ProviderEvent> {
      sawOutput = true
      for (const piece of thinkSplitter.push(text)) {
        yield piece.type === 'reasoning'
          ? { type: 'reasoning.delta', text: piece.text }
          : { type: 'text.delta', text: piece.text }
      }
    }

    const handleFrame = function* (data: string, eventName?: string): Generator<ProviderEvent> {
      if (!data.trim() || data.trim() === '[DONE]') {
        return
      }
      let evt: Record<string, unknown>
      try {
        evt = JSON.parse(data) as Record<string, unknown>
      } catch {
        malformedFrames += 1
        return
      }
      const type =
        typeof evt.type === 'string' && evt.type ? evt.type : (eventName ?? '').trim()
      if (!type) return
      sawEvent = true

      if (type === 'error' || type === 'response.failed') {
        const errObj = (evt.error ?? (evt.response as Record<string, unknown> | undefined)?.error) as
          | { message?: string; code?: string }
          | undefined
        const msg = errObj?.message || 'OpenAI Responses stream error'
        throw new EngineError('provider_unavailable', msg, { retryable: true })
      }
      if (type === 'response.output_text.delta' && typeof evt.delta === 'string' && evt.delta) {
        yield* emitText(evt.delta)
        return
      }
      if (
        (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') &&
        typeof evt.delta === 'string' &&
        evt.delta
      ) {
        sawOutput = true
        yield { type: 'reasoning.delta', text: evt.delta }
        return
      }
      if (type === 'response.output_item.added') {
        const item = evt.item as Record<string, unknown> | undefined
        if (item?.type === 'function_call') {
          sawOutput = true
          sawToolCall = true
          const itemId = typeof item.id === 'string' ? item.id : `item_${nextCallIndex}`
          const callId = typeof item.call_id === 'string' ? item.call_id : itemId
          const name = typeof item.name === 'string' ? item.name : ''
          const index = nextCallIndex
          nextCallIndex += 1
          calls.set(itemId, { index, id: callId, name })
          yield { type: 'tool_call.delta', index, id: callId, name }
        }
        return
      }
      if (type === 'response.function_call_arguments.delta') {
        const itemId = typeof evt.item_id === 'string' ? evt.item_id : ''
        const delta = typeof evt.delta === 'string' ? evt.delta : ''
        const call = calls.get(itemId)
        if (call && delta) {
          sawOutput = true
          yield {
            type: 'tool_call.delta',
            index: call.index,
            id: call.id,
            name: call.name,
            argumentsDelta: delta,
          }
        }
        return
      }
      if (type === 'response.completed' || type === 'response.incomplete') {
        const resp = evt.response as Record<string, unknown> | undefined
        const usage = toUsage(resp?.usage as ResponsesUsage | undefined)
        if (usage) yield { type: 'usage', usage }
        if (type === 'response.incomplete') {
          const reason = (resp?.incomplete_details as { reason?: string } | undefined)?.reason
          finish = reason === 'content_filter' ? 'content_filter' : 'length'
        } else {
          finish = sawToolCall ? 'tool_calls' : 'stop'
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
            yield* handleFrame(frame.data, frame.event)
          }
          break
        }
        for (const frame of decoder.push(read.value)) {
          yield* handleFrame(frame.data, frame.event)
        }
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
      if (!finished) {
        await reader.cancel(request.signal.reason).catch(() => undefined)
      }
      try {
        reader.releaseLock()
      } catch {
        // already released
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
    id: options.id ?? 'openai-responses',
    capabilities: () => capabilities,
    stream,
  }
}
