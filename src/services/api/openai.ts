import { ApiError, classifyNetworkFailure, request } from './client.js'
import { readServerSentEvents } from './sse.js'
import { buildCapabilityKey, getCapability } from '../providers/capabilityCache.js'
import { ThinkTagFilter } from './thinkFilter.js'
import type { MessageStreamEvent, MessageUsage } from './types.js'
import { createAggregationState, applyToolCallDelta, finalizeToolCalls } from '../tools/toolCallAggregator.js'
import { deriveStreamTermination, STOP_REASON_OF_TERMINATION } from './streamTermination.js'
import type { DiscoveredModel, ProviderContext } from '../providers/types.js'
import { currentToken } from '../../services/auth/store.js'

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type OpenAIChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | OpenAIContentPart[] | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
  name?: string
}

export type OpenAIToolSpec = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type OpenAIChatRequest = {
  model: string
  messages: OpenAIChatMessage[]
  max_tokens?: number
  /** OpenAI reasoning families accept this field instead of max_tokens */
  max_completion_tokens?: number
  /** native dialect (e.g. Gemini-compatible) output cap field */
  max_output_tokens?: number
  temperature?: number
  reasoning_effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high'
  tools?: OpenAIToolSpec[]
  tool_choice?: 'auto'
}

export type ThinkingMode = 'keep' | 'block'

type RawPricing = { type?: string; unit?: string; cost_usd?: string }[] | undefined

const readPricing = (pricing: RawPricing, kind: 'prompt' | 'cached_prompt' | 'completion') => {
  const item = Array.isArray(pricing) ? pricing.find((entry) => entry.type === kind) : undefined
  const cost = Number(item?.cost_usd)
  return item && Number.isFinite(cost) ? cost : null
}

const readFlatPricing = (pricing: unknown, kind: 'prompt' | 'completion'): number | null => {
  if (typeof pricing !== 'object' || pricing === null) {
    return null
  }
  const cost = Number((pricing as Record<string, unknown>)[kind])
  return Number.isFinite(cost) ? cost : null
}

const readNestedNumber = (holder: unknown, ...path: string[]): number | null => {
  let current: unknown = holder
  for (const key of path) {
    if (typeof current !== 'object' || current === null) {
      return null
    }
    current = (current as Record<string, unknown>)[key]
  }
  return typeof current === 'number' && Number.isFinite(current) ? current : null
}

export const readModel = (value: unknown): DiscoveredModel | null => {  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id : null
  if (!id) {
    return null
  }
  const architecture =
    typeof record.architecture === 'object' && record.architecture !== null
      ? (record.architecture as Record<string, unknown>)
      : {}
  const rawInputs = Array.isArray(record.input_modalities)
    ? record.input_modalities
    : Array.isArray(architecture.input_modalities)
      ? architecture.input_modalities
      : []
  const rawOutputs = Array.isArray(record.output_modalities)
    ? record.output_modalities
    : Array.isArray(architecture.output_modalities)
      ? architecture.output_modalities
      : []
  const modalityNames = (list: unknown[]) =>
    list.flatMap((item) =>
      typeof item === 'string'
        ? [item]
        : typeof item === 'object' &&
            item !== null &&
            typeof (item as Record<string, unknown>).type === 'string'
          ? [(item as Record<string, unknown>).type as string]
          : []
    )
  const inputs = modalityNames(rawInputs)
  const outputs = modalityNames(rawOutputs)
  const textInput = (Array.isArray(record.input_modalities) ? rawInputs : []).find(
    (item) =>
      typeof item === 'object' && item !== null && (item as Record<string, unknown>).type === 'text'
  )
  const output = (Array.isArray(record.output_modalities) ? rawOutputs : []).find(
    (item) => typeof item === 'object' && item !== null
  ) as Record<string, unknown> | undefined
  const capacity = Array.isArray(output?.capacity) ? (output.capacity as unknown[]) : []
  const rateEntry = capacity.find(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>).type === 'request'
  ) as Record<string, unknown> | undefined
  const fallbackContext =
    typeof record.context_length === 'number' && Number.isFinite(record.context_length)
      ? record.context_length
      : null
  return {
    id,
    name: typeof record.name === 'string' && record.name ? record.name : id,
    ownedBy: typeof record.owned_by === 'string' ? record.owned_by : null,
    ready: record.is_ready !== false && record.status !== 'inactive',
    contextLength:
      readNestedNumber(textInput, 'supported_inputs', 'max_context_length', 'value') ?? fallbackContext,
    maxOutputTokens: readNestedNumber(output, 'max_length', 'value'),
    inputModalities: inputs,
    outputModalities: outputs,
    streaming: output?.streaming !== false,
    pricing: {
      prompt:
        readPricing(
          (textInput as Record<string, unknown> | undefined)?.pricing as RawPricing,
          'prompt'
        ) ?? readFlatPricing(record.pricing, 'prompt'),
      cachedPrompt: readPricing(
        (textInput as Record<string, unknown> | undefined)?.pricing as RawPricing,
        'cached_prompt'
      ),
      completion:
        readPricing(output?.pricing as RawPricing, 'completion') ??
        readFlatPricing(record.pricing, 'completion'),
    },
    rateLimitPerMinute: readNestedNumber(rateEntry, 'value'),
  }
}

export const listModels = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<{ models: DiscoveredModel[]; error: Error | null }> => {
  try {
    const response = await request(`${context.baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${context.apiKey}` },
      signal,
    })
    const body = (await response.json()) as { data?: unknown }
    const models = Array.isArray(body.data)
      ? body.data.flatMap((item): DiscoveredModel[] => {
          const model = readModel(item)
          return model ? [model] : []
        })
      : []
    return { models, error: null }
  } catch (error) {
    return { models: [], error: error instanceof Error ? error : new Error(String(error)) }
  }
}

export const verifyOpenAIKey = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<ApiError | null> => {
  try {
    await request(`${context.baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${context.apiKey}` },
      signal,
    })
    return null
  } catch (error) {
    if (error instanceof ApiError && error.kind !== 'network') {
      return error
    }
    try {
      await request(`${context.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${context.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: '__verify_probe__',
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
          stream: false,
        }),
        signal,
      })
      return null
    } catch (probeError) {
      if (probeError instanceof ApiError && probeError.status === 401) {
        return probeError
      }
      return probeError instanceof ApiError && probeError.kind === 'network' ? probeError : null
    }
  }
}

export type ProviderProxyResult = {
  ok: boolean
  /** Upstream HTTP status (0 = upstream unreachable from the server) */
  status: number
  /** Key-scrubbed upstream error excerpt when ok === false */
  message?: string
  /** Parsed model list (mode 'models' on success) */
  models?: DiscoveredModel[]
}

export const providerProxyCall = async (
  context: ProviderContext,
  mode: 'verify' | 'models',
  signal?: AbortSignal
): Promise<ProviderProxyResult | null> => {
  // v2.6.0 fix — the server-side proxy is now the primary test path for ALL
  // callers, signed in or not. Previously this returned null without a Gemo
  // session token, and the caller downgraded to a direct browser→provider
  // fetch — the exact request the user's CORS report describes ("blocked
  // before it left the browser"). CORS never applies to the worker-side call,
  // so we prefer it unconditionally; the bearer token is attached opportunistically.
  const token = currentToken()
  try {
    const response = await request('/v1/provider-test', {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ base_url: context.baseUrl, api_key: context.apiKey ?? '', mode }),
      signal,
    })
    const body = (await response.json()) as {
      ok?: boolean
      status?: number
      message?: string
      models?: unknown[]
    }
    return {
      ok: body.ok === true,
      status: typeof body.status === 'number' ? body.status : 0,
      message: typeof body.message === 'string' ? body.message : undefined,
      models: Array.isArray(body.models)
        ? body.models.flatMap((item): DiscoveredModel[] => {
            const model = readModel(item)
            return model ? [model] : []
          })
        : undefined,
    }
  } catch (error) {
    // real auth_session error, not a silent downgrade to a CORS-blocked direct call.
    if (error instanceof ApiError && error.serverType === 'auth_session') {
      throw error
    }
    return null
  }
}

type CompletionChoice = {
  message?: { content?: string | null; reasoning_content?: string | null }
}

const extractJsonObject = (text: string): string => {
  const cleaned = text.replace(/<\/?think>/gi, '\n')
  let start = -1
  for (let index = cleaned.length - 1; index >= 0; index -= 1) {
    const ch = cleaned[index]
    if (ch === '}') {
      start = index
    } else if (ch === '{' && start >= 0) {
      const candidate = cleaned.slice(index, start + 1)
      try {
        JSON.parse(candidate)
        return candidate
      } catch {
        start = -1
      }
    }
  }
  return cleaned.trim()
}

export const completeText = async (
  context: ProviderContext,
  completionRequest: OpenAIChatRequest,
  signal?: AbortSignal
): Promise<string> => {
  const response = await request(`${context.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${context.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...completionRequest, stream: false }),
    signal,
  })
  const body = (await response.json()) as { choices?: CompletionChoice[] }
  const message = body.choices?.[0]?.message
  const content = message?.content ?? ''
  if (content.trim()) {
    return content
  }
  const reasoning = message?.reasoning_content ?? ''
  return reasoning.trim() ? extractJsonObject(reasoning) : ''
}

type StreamDelta = {
  role?: string
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: {
    index?: number
    id?: string
    type?: string
    function?: { name?: string; arguments?: string }
  }[]
}

type StreamChoice = {
  delta?: StreamDelta
  finish_reason?: string | null
}

type StreamUsage = {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  prompt_tokens_details?: {
    cached_tokens?: number | null
    cache_write_tokens?: number | null
  }
  completion_tokens_details?: { reasoning_tokens?: number | null }
  /** OpenAI-compatible dialects that report cache counters at the top level. */
  cached_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_write_tokens?: number | null
  reasoning_tokens?: number | null
}

type StreamChunk = {
  id?: string
  model?: string
  choices?: StreamChoice[]
  usage?: StreamUsage | null
  error?: { message?: string }
}

const isErrorBody = (value: unknown): value is { error: { message: string } } =>
  typeof value === 'object' && value !== null && 'error' in value

/**
 * v3.2 — usage normalization (canonical shape, never double-counted):
 *  - `cache_read_input_tokens` is the prompt side served from the cache.
 *  - `cache_creation_input_tokens` is the prompt side written to the cache.
 *  - `output_tokens` already contains the reasoning tokens; the reasoning
 *    figure is kept as a subset for display only, never added on top.
 * Every dialect Gemo talks to is read here: cached_tokens details (OpenAI),
 * top-level cached/cache_read/cache_creation fields (OpenRouter/Anthropic).
 */
const toUsage = (usage: StreamUsage | null | undefined): MessageUsage | undefined => {
  if (!usage) {
    return undefined
  }
  const hasPrompt = typeof usage.prompt_tokens === 'number'
  const hasOutput = typeof usage.completion_tokens === 'number'
  if (!hasPrompt && !hasOutput) {
    return undefined
  }
  const cacheRead =
    usage.prompt_tokens_details?.cached_tokens ??
    usage.cached_tokens ??
    usage.cache_read_input_tokens ??
    0
  const cacheWrite =
    usage.prompt_tokens_details?.cache_write_tokens ??
    usage.cache_creation_input_tokens ??
    usage.cache_write_tokens ??
    0
  const promptTokens = usage.prompt_tokens ?? 0
  const outputTokens = usage.completion_tokens ?? 0
  const reasoning =
    usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens ?? undefined
  return {
    input_tokens: Math.max(0, promptTokens - Math.min(cacheRead, promptTokens)),
    cache_creation_input_tokens: Math.max(0, cacheWrite),
    cache_read_input_tokens: Math.max(0, cacheRead),
    output_tokens: outputTokens,
    ...(typeof reasoning === 'number' && reasoning > 0
      ? { reasoning_tokens: Math.min(reasoning, outputTokens) }
      : {}),
  }
}

export const CONNECT_TIMEOUT_MS = 90_000

export async function* streamOpenAIMessage(
  context: ProviderContext,
  body: OpenAIChatRequest,
  signal: AbortSignal,
  options: { thinking?: ThinkingMode; connectTimeoutMs?: number } = {}
): AsyncGenerator<MessageStreamEvent> {
  const blockThinking = options.thinking === 'block'
  const effectiveConnectTimeoutMs = Math.max(250, options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS)
  const connectController = new AbortController()
  const onOuterAbort = () => connectController.abort(signal.reason)
  if (signal.aborted) {
    connectController.abort(signal.reason)
  } else {
    signal.addEventListener('abort', onOuterAbort, { once: true })
  }
  const connectTimer = setTimeout(() => {
    connectController.abort(
      new ApiError(
        'timeout',
        `Connection to the provider did not establish within ${Math.round(effectiveConnectTimeoutMs / 1000)}s (no response headers). The provider may be unreachable, rate-limiting at the edge, or the base URL may be wrong.`
      )
    )
  }, effectiveConnectTimeoutMs)
  let response: Response
  try {
    const isAnthropicHost = /api\.anthropic\.com/i.test(context.baseUrl)
    const requestHeaders: Record<string, string> = {
      Authorization: `Bearer ${context.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }
    if (isAnthropicHost) {
      requestHeaders['x-api-key'] = context.apiKey
      requestHeaders['anthropic-version'] = '2023-06-01'
    }
    if (blockThinking) {
      // Thinking OFF: ask the Gemo proxy to drop reasoning frames at the edge,
      // so reasoning bytes never reach the browser and never delay the first
      // visible character. Providers ignore this unknown header.
      requestHeaders['x-gemo-reasoning'] = 'off'
    }
    const payload: Record<string, unknown> = { ...body, stream: true }
    if (!isAnthropicHost) {
      // Capability-aware: if this provider/model is known not to support
      // stream_options.include_usage, skip it (compatibility layer still handles
      // unexpected rejections).
      const modelId = String((body as { model?: unknown }).model ?? '')
      const capKey = buildCapabilityKey({
        providerId: context.id ?? '',
        modelId,
        endpoint: context.baseUrl ?? '',
        capability: 'stream_options',
      })
      const known = getCapability(capKey)
      if (known !== 'unsupported') {
        payload.stream_options = { include_usage: true }
      }
    }
    response = await request(`${context.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(payload),
      signal: connectController.signal,
    })
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    if (error instanceof ApiError) {
      throw error
    }
    throw classifyNetworkFailure(error)
  } finally {
    clearTimeout(connectTimer)
    signal.removeEventListener('abort', onOuterAbort)
  }
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body) {
    throw new ApiError('protocol', '')
  }
  if (!contentType.includes('text/event-stream')) {
    const text = await response.text().catch(() => '')
    try {
      const body: unknown = JSON.parse(text)
      if (isErrorBody(body)) {
        const rawCode = (body.error as { code?: unknown }).code
        const code = typeof rawCode === 'string' ? rawCode : undefined
        throw new ApiError('http', `${body.error.message}${code ? ` (code: ${code})` : ''}`, response.status)
      }
    } catch (error) {
      if (error instanceof ApiError) {
        throw error
      }
    }
    throw new ApiError('protocol', '')
  }
  let started = false
  let finishReason: string | null = null
  let sawDoneMarker = false
  let usage: MessageUsage | undefined
  const toolCallAcc = createAggregationState()
  let sawStreamBytes = false
  const thinkFilter = new ThinkTagFilter()
  const state: { open: { index: number; kind: 'thinking' | 'text' } | null } = { open: null }
  let nextIndex = 0
  const openNewBlock = (
    kind: 'thinking' | 'text'
  ): { index: number; kind: 'thinking' | 'text' } => {
    const index = nextIndex
    nextIndex += 1
    const block = { index, kind }
    state.open = block
    return block
  }
  try {
    for await (const { data } of readServerSentEvents(response.body, signal)) {
      sawStreamBytes = true
      if (data === '[DONE]') {
        sawDoneMarker = true
        break
      }
      let chunk: StreamChunk
      try {
        chunk = JSON.parse(data) as StreamChunk
      } catch {
        continue
      }
      if (isErrorBody(chunk)) {
        throw new ApiError('stream', chunk.error.message)
      }
      const choice = chunk.choices?.[0]
      if (!started && (choice?.delta || chunk.usage)) {
        started = true
        yield {
          type: 'message_start',
          message: {
            id: chunk.id ?? '',
            model: chunk.model ?? body.model,
            usage: {
              input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
              output_tokens: 0,
            },
          },
        }
      }
      const reasoning = choice?.delta?.reasoning_content
      if (reasoning && !blockThinking) {
        let block = state.open
        if (block?.kind !== 'thinking') {
          if (block) {
            yield { type: 'content_block_stop', index: block.index }
          }
          block = openNewBlock('thinking')
          yield {
            type: 'content_block_start',
            index: block.index,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: block.index,
          delta: { type: 'thinking_delta', thinking: reasoning },
        }
      }
      for (const call of choice?.delta?.tool_calls ?? []) {
        applyToolCallDelta(toolCallAcc, {
          index: typeof call.index === 'number' ? call.index : undefined,
          id: call.id,
          type: call.type,
          function: call.function
            ? { name: call.function.name, arguments: call.function.arguments }
            : undefined,
        })
      }
      const content = choice?.delta?.content
      if (content) {
        const routed = thinkFilter.feed(content)
        if (routed.thinking && !blockThinking) {
          let block = state.open
          if (block?.kind !== 'thinking') {
            if (block) {
              yield { type: 'content_block_stop', index: block.index }
            }
            block = openNewBlock('thinking')
            yield {
              type: 'content_block_start',
              index: block.index,
              content_block: { type: 'thinking', thinking: '', signature: '' },
            }
          }
          yield {
            type: 'content_block_delta',
            index: block.index,
            delta: { type: 'thinking_delta', thinking: routed.thinking },
          }
        }
        if (routed.visible) {
          let block = state.open
          if (block?.kind !== 'text') {
            if (block) {
              yield { type: 'content_block_stop', index: block.index }
            }
            block = openNewBlock('text')
            yield {
              type: 'content_block_start',
              index: block.index,
              content_block: { type: 'text', text: '' },
            }
          }
          yield {
            type: 'content_block_delta',
            index: block.index,
            delta: { type: 'text_delta', text: routed.visible },
          }
        }
      }
      if (chunk.usage) {
        usage = toUsage(chunk.usage)
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason
      }
    }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    if (error instanceof ApiError) {
      throw error
    }
    const message = error instanceof Error ? error.message : String(error)
    if (/SSE stream idle/i.test(message)) {
      throw new ApiError(
        'timeout',
        sawStreamBytes
          ? `Stream stalled: no data received mid-stream (idle timeout). ${message}`
          : `First-response timeout: the server accepted the connection but never sent a single event. ${message}`
      )
    }
    if (/SSE stream event-stall/i.test(message)) {
      throw new ApiError(
        'timeout',
        `Stream hung: keep-alive bytes kept flowing but the model produced no real events (event-stall timeout). ${message}`
      )
    }
    throw classifyNetworkFailure(error)
  }
  // S6 — قرار النهاية من سياسة البروتوكول الصرفة، لا من Boolean واحد:
  // EOF بلا finish_reason و بلا [DONE] = interrupted (رد مبتور)،
  // والنص الجزئي المستلم يُحفَظ (أُنزل أعلاه قبل هذا القرار).
  const termination = deriveStreamTermination({
    sawStreamEvents: started,
    sawDoneMarker,
    finishReason,
    hasToolCalls: toolCallAcc.slots.size > 0,
  })
  const stopReason = STOP_REASON_OF_TERMINATION[termination]
  if (!started) {
    throw new ApiError('interrupted', '')
  }
  {
    const flushed = thinkFilter.end()
    if (flushed.thinking && !blockThinking) {
      let block = state.open
      if (block?.kind !== 'thinking') {
        if (block) {
          yield { type: 'content_block_stop', index: block.index }
        }
        block = openNewBlock('thinking')
        yield {
          type: 'content_block_start',
          index: block.index,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        }
      }
      yield {
        type: 'content_block_delta',
        index: block.index,
        delta: { type: 'thinking_delta', thinking: flushed.thinking },
      }
    }
    if (flushed.visible) {
      let block = state.open
      if (block?.kind !== 'text') {
        if (block) {
          yield { type: 'content_block_stop', index: block.index }
        }
        block = openNewBlock('text')
        yield {
          type: 'content_block_start',
          index: block.index,
          content_block: { type: 'text', text: '' },
        }
      }
      yield {
        type: 'content_block_delta',
        index: block.index,
        delta: { type: 'text_delta', text: flushed.visible },
      }
    }
  }
  if (state.open) {
    yield { type: 'content_block_stop', index: state.open.index }
  }
  // الأدوات تُسلَّم فقط إذا كانت جولة الأدوات مكتملة دلاليًا (tool_calls):
  // تدفق مبتور لا ينفّذ أدوات بمعاملات قد تكون مبتورة.
  if (termination === 'tool_call_round_completed') {
    const calls = finalizeToolCalls(toolCallAcc)
    if (calls.length > 0) {
      yield { type: 'agent_tool_calls', calls }
    }
  }
  yield {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage,
  }
  yield { type: 'message_stop' }
}

export const estimateCost = (
  model: DiscoveredModel | null,
  usage: { input_tokens: number; cache_read_input_tokens: number; output_tokens: number }
): number | null => {
  if (!model || !model.pricing || model.pricing.prompt === null || model.pricing.completion === null) {
    return null
  }
  const cachedRate = model.pricing.cachedPrompt ?? model.pricing.prompt
  const cached = Math.max(0, Math.min(usage.cache_read_input_tokens, usage.input_tokens + usage.cache_read_input_tokens))
  const fresh = Math.max(0, usage.input_tokens)
  const promptCost = fresh * model.pricing.prompt + cached * cachedRate
  const completionCost = usage.output_tokens * model.pricing.completion
  return (promptCost + completionCost) / 1_000_000
}
