import { ApiError, request } from './client.js'
import type { DiscoveredModel, ProviderContext } from '../providers/types.js'
import { currentToken } from '../../services/auth/store.js'
import {
  providerAuthHeaders,
  providerEndpoint,
  resolveProviderProtocol,
} from '../providers/core/protocol.js'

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
  /** Reasoning wire fields for auxiliary calls (title, memory, compact, research helpers). */
  reasoning?: Record<string, unknown>
  tools?: OpenAIToolSpec[]
  tool_choice?: 'auto'
}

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
    name:
      typeof record.name === 'string' && record.name
        ? record.name
        : typeof record.display_name === 'string' && record.display_name
          ? record.display_name
          : id,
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
    const protocol = resolveProviderProtocol(context)
    const response = await request(providerEndpoint(context.baseUrl, protocol, 'models'), {
      method: 'GET',
      headers: providerAuthHeaders(protocol, context.apiKey),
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
  const protocol = resolveProviderProtocol(context)
  const headers = providerAuthHeaders(protocol, context.apiKey)
  try {
    await request(providerEndpoint(context.baseUrl, protocol, 'models'), {
      method: 'GET',
      headers,
      signal,
    })
    return null
  } catch (error) {
    if (error instanceof ApiError && error.kind !== 'network') {
      return error
    }
    try {
      await request(providerEndpoint(context.baseUrl, protocol, 'chat'), {
        method: 'POST',
        headers: {
          ...headers,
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

const anthropicTextOf = (content: OpenAIChatMessage['content']): string => {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
}

export const completeText = async (
  context: ProviderContext,
  completionRequest: OpenAIChatRequest,
  signal?: AbortSignal
): Promise<string> => {
  const { reasoning: reasoningFields, ...rest } = completionRequest
  const protocol = resolveProviderProtocol(context)
  if (protocol === 'anthropic-messages') {
    const system = rest.messages
      .filter((message) => message.role === 'system')
      .map((message) => anthropicTextOf(message.content))
      .filter(Boolean)
      .join('\n\n')
    const messages = rest.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: anthropicTextOf(message.content),
      }))
    const maxTokens =
      rest.max_tokens ?? rest.max_completion_tokens ?? rest.max_output_tokens ?? 1024
    const response = await request(providerEndpoint(context.baseUrl, protocol, 'chat'), {
      method: 'POST',
      headers: {
        ...providerAuthHeaders(protocol, context.apiKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: rest.model,
        messages,
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        ...(typeof rest.temperature === 'number' ? { temperature: rest.temperature } : {}),
        ...reasoningFields,
      }),
      signal,
    })
    const payload = (await response.json()) as {
      content?: { type?: string; text?: string }[]
    }
    return (payload.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
      .trim()
  }
  const response = await request(providerEndpoint(context.baseUrl, protocol, 'chat'), {
    method: 'POST',
    headers: {
      ...providerAuthHeaders(protocol, context.apiKey),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      reasoningFields ? { ...rest, ...reasoningFields, stream: false } : { ...rest, stream: false }
    ),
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
