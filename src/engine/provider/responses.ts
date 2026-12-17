import { EngineError, errorFromStatus, normalizeError } from '../errors.js'
import { SseDecoder } from '../sse.js'
import type { Usage } from '../protocol.js'
import {
  responsesInputItems,
  responsesInstructions,
  responsesReasoning,
  responsesTools,
  type WireChatMessage,
} from './responsesWire.js'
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
 * OpenAI Responses API adapter (wire_api = "responses").
 *
 * GPT-6-era Codex gateways (jarvisai.to and friends) expose ONLY
 * POST {base}/responses and answer in streaming mode only. This adapter
 * speaks that protocol natively — same lifecycle guarantees as the
 * chat-completions adapter: connect timeout, idle watchdog, abort wiring,
 * reader cleanup, honest errors.
 *
 * Because these gateways serve no CORS headers (verified: preflight 403,
 * no Access-Control-Allow-Origin), requests to a cross-origin provider are
 * routed through the same-origin Worker relay (`/v1/responses-relay`); the
 * relay is a dumb allowlisted pipe, the wire protocol stays here.
 */

export type ResponsesAdapterOptions = {
  id?: string
  baseUrl: string
  apiKey: string
  capabilities?: Partial<ProviderCapabilities>
  fetchImpl?: typeof fetch
  /** Extra headers on the provider request (relay envelope headers excluded). */
  headers?: Record<string, string>
  /**
   * Route the call through this same-origin relay (CORS-less providers).
   * The relay receives { base_url, api_key, request } and pipes the
   * upstream Responses SSE back verbatim.
   */
  relay?: { url: string; headers?: Record<string, string> }
  connectTimeoutMs?: number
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

type ResponsesEvent = {
  type?: string
  delta?: string
  item?: {
    type?: string
    call_id?: string
    name?: string
    arguments?: string
  }
  item_id?: string
  response?: {
    status?: string
    error?: { message?: string } | null
    usage?: {
      input_tokens?: number
      output_tokens?: number
      input_tokens_details?: { cached_tokens?: number | null }
      output_tokens_details?: { reasoning_tokens?: number | null }
    }
  }
  error?: { message?: string }
}

const toWireMessage = (message: ChatMessage): WireChatMessage => {
  const wire: WireChatMessage = { role: message.role, content: message.content }
  if (message.toolCalls && message.toolCalls.length > 0) {
    wire.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
    }))
  }
  if (message.toolCallId) {
    wire.tool_call_id = message.toolCallId
  }
  return wire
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
      // The wire body is built from the chat shape, then translated by the one
      // shared converter — never a second, drifting mapping.
      const wireMessages = request.messages.map(toWireMessage)
      const body: Record<string, unknown> = {
        model: request.model,
        input: responsesInputItems(wireMessages),
        stream: true,
        ...(responsesInstructions(wireMessages)
          ? { instructions: responsesInstructions(wireMessages) }
          : {}),
        ...(request.tools && request.tools.length > 0 && capabilities.toolCalling
          ? { tools: responsesTools(request.tools.map(toWireTool)), tool_choice: 'auto' }
          : {}),
        ...(typeof request.temperature === 'number' ? { temperature: request.temperature } : {}),
        ...(request.extraBody
          ? responsesReasoning(request.extraBody as Record<string, unknown>)
          : {}),
      }
      if (typeof request.maxOutputTokens === 'number') {
        body.max_output_tokens = request.maxOutputTokens
      }
      if (request.extraBody) {
        for (const [key, value] of Object.entries(request.extraBody)) {
          if (key !== 'reasoning_effort' && !(key in body)) {
            body[key] = value
          }
        }
      }

      if (options.relay) {
        // CORS-less provider: the same-origin relay pipes the request and the
        // SSE stream back verbatim. Errors keep their upstream status.
        response = await doFetch(options.relay.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...options.relay.headers,
          },
          body: JSON.stringify({
            base_url: options.baseUrl.replace(/\/+$/, ''),
            api_key: options.apiKey,
            request: body,
          }),
          signal: connectController.signal,
        })
      } else {
        response = await doFetch(`${options.baseUrl.replace(/\/+$/, '')}/responses`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...options.headers,
          },
          body: JSON.stringify(body),
          signal: connectController.signal,
        })
      }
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
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.includes('text/event-stream')) {
      const detail = await response.text().catch(() => '')
      throw new EngineError('protocol', detail.trim() || 'The provider did not return an event stream.')
    }
    if (!response.body) {
      throw new EngineError('protocol', 'The provider returned an empty stream.')
    }

    const reader = response.body.getReader()
    const decoder = new SseDecoder()
    const toolIndexByItemId = new Map<string, number>()
    let sawFunctionCall = false
    let sawEvent = false
    let finish: FinishReason | null = null
    let finished = false
    let idleTimer: ReturnType<typeof setTimeout> | null = null

    const toolIndexOf = (itemId: string): number => {
      let index = toolIndexByItemId.get(itemId)
      if (index === undefined) {
        index = toolIndexByItemId.size
        toolIndexByItemId.set(itemId, index)
      }
      return index
    }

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
        if (finish) break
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
        // Lock is already released when the stream was cancelled.
      }
    }

    function* handleFrame(data: string): Generator<ProviderEvent> {
      let event: ResponsesEvent
      try {
        event = JSON.parse(data) as ResponsesEvent
      } catch {
        return
      }
      const type = event.type ?? ''
      switch (type) {
        case 'response.output_text.delta': {
          if (typeof event.delta === 'string' && event.delta) {
            sawEvent = true
            yield { type: 'text.delta', text: event.delta }
          }
          return
        }
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta': {
          if (typeof event.delta === 'string' && event.delta) {
            sawEvent = true
            yield { type: 'reasoning.delta', text: event.delta }
          }
          return
        }
        case 'response.output_item.added': {
          if (event.item?.type === 'function_call') {
            sawEvent = true
            sawFunctionCall = true
            const index = toolIndexOf(event.item_id ?? '')
            yield {
              type: 'tool_call.delta',
              index,
              ...(event.item.call_id ? { id: event.item.call_id } : {}),
              ...(event.item.name ? { name: event.item.name } : {}),
            }
          }
          return
        }
        case 'response.function_call_arguments.delta': {
          if (typeof event.delta === 'string' && event.delta) {
            sawEvent = true
            sawFunctionCall = true
            yield {
              type: 'tool_call.delta',
              index: toolIndexOf(event.item_id ?? ''),
              argumentsDelta: event.delta,
            }
          }
          return
        }
        case 'response.output_item.done': {
          if (event.item?.type === 'function_call') {
            sawFunctionCall = true
          }
          return
        }
        case 'response.completed': {
          sawEvent = true
          const usage = event.response?.usage
          if (usage) {
            const mapped: Usage = {
              inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
              outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
            }
            const cached = usage.input_tokens_details?.cached_tokens
            const reasoning = usage.output_tokens_details?.reasoning_tokens
            if (typeof cached === 'number') mapped.cachedInputTokens = cached
            if (typeof reasoning === 'number') mapped.reasoningTokens = reasoning
            yield { type: 'usage', usage: mapped }
          }
          finish = sawFunctionCall ? 'tool_calls' : 'stop'
          return
        }
        case 'response.incomplete': {
          sawEvent = true
          finish = 'length'
          return
        }
        case 'response.failed':
        case 'error': {
          const message =
            event.error?.message ?? event.response?.error?.message ?? 'The provider failed mid-stream.'
          throw new EngineError('provider_unavailable', message, { retryable: true })
        }
        default:
          return
      }
    }

    if (!sawEvent && finish === null) {
      throw new EngineError('protocol', 'The stream ended before any event arrived.')
    }
    // The Responses stream ends with response.completed (no [DONE] marker):
    // without it the turn is interrupted, exactly like a chat EOF without a
    // finish reason.
    yield { type: 'finish', reason: finish ?? 'interrupted' }
  }

  return {
    id: options.id ?? 'openai-responses',
    capabilities: () => capabilities,
    stream,
  }
}

const toWireTool = (tool: ToolSpec): Record<string, unknown> => ({
  type: 'function',
  function: { name: tool.name, description: tool.description, parameters: tool.parameters },
})
