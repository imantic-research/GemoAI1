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
 * Google Gemini Native API adapter (:streamGenerateContent?alt=sse).
 *
 * Supports real-time streaming of:
 *   - thought: true parts -> reasoning.delta
 *   - text parts          -> text.delta
 *   - functionCall parts  -> tool_call.delta
 *   - usageMetadata       -> usage (including cached & thoughts tokens)
 *   - finishReason        -> normalized finish reason
 */

export type GeminiAdapterOptions = {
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

const inlineImagePart = (url: string): Record<string, unknown> | null => {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  if (match) {
    return { inlineData: { mimeType: match[1], data: match[2] } }
  }
  return null
}

const toGeminiParts = (content: ChatMessage['content']): Record<string, unknown>[] => {
  if (typeof content === 'string') {
    return content ? [{ text: content }] : []
  }
  if (!Array.isArray(content)) {
    return []
  }
  const parts: Record<string, unknown>[] = []
  for (const part of content) {
    if (part.type === 'text' && part.text) {
      parts.push({ text: part.text })
    } else if (part.type === 'image_url' && part.image_url?.url) {
      const img = inlineImagePart(part.image_url.url)
      if (img) parts.push(img)
    }
  }
  return parts
}

const parseJsonArgs = (raw: string): Record<string, unknown> => {
  if (!raw?.trim()) return {}
  try {
    const val = JSON.parse(raw)
    return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : { value: val }
  } catch {
    return {}
  }
}

const toGeminiContents = (
  messages: ChatMessage[]
): { systemInstruction: string; contents: Record<string, unknown>[] } => {
  const systemParts: string[] = []
  const contents: Record<string, unknown>[] = []
  const toolNamesById = new Map<string, string>()

  const push = (role: 'user' | 'model', parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return
    const last = contents.at(-1)
    if (last && last.role === role && Array.isArray(last.parts)) {
      last.parts = [...last.parts, ...parts]
      return
    }
    contents.push({ role, parts })
  }

  for (const message of messages) {
    if (message.role === 'system') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : Array.isArray(message.content)
            ? message.content.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n')
            : ''
      if (text) systemParts.push(text)
      continue
    }
    if (message.role === 'tool') {
      const name = (message.toolCallId && toolNamesById.get(message.toolCallId)) || 'tool'
      const text =
        typeof message.content === 'string'
          ? message.content
          : Array.isArray(message.content)
            ? message.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
            : ''
      push('user', [{ functionResponse: { name, response: { output: text } } }])
      continue
    }
    if (message.role === 'assistant') {
      const parts = toGeminiParts(message.content)
      for (const call of message.toolCalls ?? []) {
        toolNamesById.set(call.id, call.name)
        parts.push({ functionCall: { name: call.name, args: parseJsonArgs(call.arguments) } })
      }
      push('model', parts)
      continue
    }
    push('user', toGeminiParts(message.content))
  }
  return { systemInstruction: systemParts.join('\n\n'), contents }
}

const sanitizeSchemaForGemini = (schema: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties' || k === '$schema' || k === 'default') continue
    if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        item && typeof item === 'object' ? sanitizeSchemaForGemini(item as Record<string, unknown>) : item
      )
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeSchemaForGemini(v as Record<string, unknown>)
    } else {
      out[k] = v
    }
  }
  return out
}

const toGeminiTool = (tool: ToolSpec): Record<string, unknown> => ({
  name: tool.name,
  description: tool.description,
  ...(tool.parameters ? { parameters: sanitizeSchemaForGemini(tool.parameters) } : {}),
})

const mapGeminiFinish = (raw: string | undefined): FinishReason | null => {
  switch ((raw ?? '').toUpperCase()) {
    case 'STOP':
      return 'stop'
    case 'MAX_TOKENS':
      return 'length'
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
      return 'content_filter'
    default:
      return null
  }
}

type GeminiChunk = {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string
        thought?: boolean
        functionCall?: { name?: string; args?: Record<string, unknown> }
      }>
    }
    finishReason?: string
  }>
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    cachedContentTokenCount?: number
    thoughtsTokenCount?: number
  }
  error?: { message?: string; code?: number }
}

export const createGeminiAdapter = (options: GeminiAdapterOptions): ProviderAdapter => {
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
      const { systemInstruction, contents } = toGeminiContents(request.messages)
      const generationConfig: Record<string, unknown> = {}
      if (typeof request.temperature === 'number') generationConfig.temperature = request.temperature
      if (typeof request.maxOutputTokens === 'number') {
        generationConfig.maxOutputTokens = request.maxOutputTokens
      }
      if (request.extraBody?.thinkingConfig && typeof request.extraBody.thinkingConfig === 'object') {
        generationConfig.thinkingConfig = request.extraBody.thinkingConfig
      }
      const body: Record<string, unknown> = { contents }
      if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] }
      }
      if (Object.keys(generationConfig).length > 0) {
        body.generationConfig = generationConfig
      }
      if (request.tools && request.tools.length > 0 && capabilities.toolCalling) {
        body.tools = [{ functionDeclarations: request.tools.map(toGeminiTool) }]
      }
      const url = providerEndpoint(options.baseUrl, 'gemini-native', 'chat', {
        model: request.model,
        stream: true,
      })
      response = await doFetch(url, {
        method: 'POST',
        headers: {
          ...providerAuthHeaders('gemini-native', options.apiKey, options.baseUrl),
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
    let finish: FinishReason | null = null
    let sawEvent = false
    let sawOutput = false
    let malformedFrames = 0
    let sawToolCall = false
    let callIndex = 0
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

    const handleFrame = function* (data: string): Generator<ProviderEvent> {
      if (!data.trim() || data.trim() === '[DONE]') return
      let chunk: GeminiChunk
      try {
        chunk = JSON.parse(data) as GeminiChunk
      } catch {
        malformedFrames += 1
        return
      }
      if (chunk.error?.message) {
        throw new EngineError('provider_unavailable', chunk.error.message, { retryable: true })
      }
      const candidate = chunk.candidates?.[0]
      if (candidate) {
        sawEvent = true
        for (const part of candidate.content?.parts ?? []) {
          if (part.thought && typeof part.text === 'string' && part.text) {
            sawOutput = true
            yield { type: 'reasoning.delta', text: part.text }
          } else if (typeof part.text === 'string' && part.text) {
            sawOutput = true
            for (const piece of thinkSplitter.push(part.text)) {
              yield piece.type === 'reasoning'
                ? { type: 'reasoning.delta', text: piece.text }
                : { type: 'text.delta', text: piece.text }
            }
          } else if (part.functionCall?.name) {
            sawOutput = true
            sawToolCall = true
            const index = callIndex
            callIndex += 1
            yield {
              type: 'tool_call.delta',
              index,
              id: `gemini_call_${index}`,
              name: part.functionCall.name,
              argumentsDelta: JSON.stringify(part.functionCall.args ?? {}),
            }
          }
        }
        if (candidate.finishReason) {
          const mapped = mapGeminiFinish(candidate.finishReason)
          if (mapped) {
            finish = mapped === 'stop' && sawToolCall ? 'tool_calls' : mapped
          }
        }
      }
      if (chunk.usageMetadata) {
        const u = chunk.usageMetadata
        const usage: Usage = {
          inputTokens: u.promptTokenCount ?? 0,
          outputTokens: u.candidatesTokenCount ?? 0,
          ...(typeof u.cachedContentTokenCount === 'number'
            ? { cachedInputTokens: u.cachedContentTokenCount }
            : {}),
          ...(typeof u.thoughtsTokenCount === 'number'
            ? { reasoningTokens: u.thoughtsTokenCount }
            : {}),
        }
        yield { type: 'usage', usage }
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
    id: options.id ?? 'gemini-native',
    capabilities: () => capabilities,
    stream,
  }
}
