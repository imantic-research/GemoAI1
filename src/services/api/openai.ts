import { ApiError, classifyNetworkFailure, request } from './client.js'
import { readServerSentEvents } from './sse.js'
import { buildCapabilityKey, getCapability } from '../providers/capabilityCache.js'
import { ThinkTagFilter } from './thinkFilter.js'
import type { MessageStreamEvent, MessageUsage } from './types.js'
import { createAggregationState, applyToolCallDelta, finalizeToolCalls } from '../agent/toolCallAggregator.js'
import type { DiscoveredModel, ProviderContext } from '../providers/types.js'
import { currentToken } from '../../services/auth/store.js'

/**
 * OpenAI 兼容协议客户端（含官方发现服务 discovery-api.intern-ai.org.cn）：
 * - GET /models 模型发现：兼容丰富元数据格式（模态、定价、容量）与普通 id 列表两种返回；
 * - POST /chat/completions 流式对话：把 chat.completion.chunk 逐个转换为应用内部的
 *   Messages 协议事件（message_start / content_block_* / message_delta / message_stop），
 *   上层的思考时间线、用量统计与续写逻辑无需感知协议差异；
 * - reasoning_content 增量映射为思考块，正文增量映射为文本块。
 */

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type OpenAIChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | OpenAIContentPart[] | null
  /** assistant 消息携带的客户端工具调用（Agent 模式） */
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  /** tool 消息对应的 tool_call id */
  tool_call_id?: string
  /** 可选的名字（部分服务端展示用） */
  name?: string
}

/** OpenAI 兼容 function 工具声明（Agent 模式） */
export type OpenAIToolSpec = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type OpenAIChatRequest = {
  model: string
  messages: OpenAIChatMessage[]
  max_tokens?: number
  temperature?: number
  /** 推理力度（Reasoning effort）：不支持的服务端会忽略；服务端拒绝时由调用方降级重发。
   *  v1.22.0：新增 'none' —— Thinking OFF 时显式关掉服务端推理（MiMo v2.6 等混合
   *  推理模型默认仍会思考并白烧推理 token；拒绝该值的严格服务商由 isEffortRejected
   *  重发路径自动剥离，行为安全）。 */
  reasoning_effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high'
  /** Agent 模式：客户端工具声明；服务端拒绝时由调用方去掉后重发 */
  tools?: OpenAIToolSpec[]
  tool_choice?: 'auto'
}

/**
 * v1.18.3 Thinking OFF 执行策略（随请求显式传递，绝不读全局设置）：
 * - 'block'：本请求 Thinking OFF —— reasoning_content 与内联 think 标签区间
 *   一律丢弃（不生成 thinking 块、绝不并入正文），文本与工具流原样通过；
 * - 'keep'（缺省）：本请求 Thinking ON 或轻量内部请求 —— 维持既有行为。
 * 混合推理模型（Kimi K3.1 Pro 等）在 OFF 时依旧会回 reasoning_content；
 * 旧实现把它无条件转成 thinking 块，用户关闭的开关被服务商数据绕过。
 */
export type ThinkingMode = 'keep' | 'block'

// ---------- 模型发现 ----------

type RawPricing = { type?: string; unit?: string; cost_usd?: string }[] | undefined

const readPricing = (pricing: RawPricing, kind: 'prompt' | 'cached_prompt' | 'completion') => {
  const item = Array.isArray(pricing) ? pricing.find((entry) => entry.type === kind) : undefined
  const cost = Number(item?.cost_usd)
  return item && Number.isFinite(cost) ? cost : null
}

/** v1.26.0：OpenRouter 风格平铺价格（pricing:{prompt:"0.0000015",completion:"…"}） */
const readFlatPricing = (pricing: unknown, kind: 'prompt' | 'completion'): number | null => {
  if (typeof pricing !== 'object' || pricing === null) {
    return null
  }
  const cost = Number((pricing as Record<string, unknown>)[kind])
  return Number.isFinite(cost) ? cost : null
}

/** 逐层取嵌套字段，终点必须是有限数字 */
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

/** 解析 /models 的单个条目：发现服务的丰富格式与普通 OpenAI 格式都支持。
 *  v1.26.0：同时理解 OpenRouter /models 形状 —— architecture.{input,output}_modalities
 *  （字符串数组）、顶层 context_length、平铺 pricing:{prompt,completion}。旧实现
 *  把 OpenRouter 的图像输出模型解析成空模态（outputModalities:[]），Image Router
 *  只能靠 id 正则兜底，gemini-3.1-flash-image / gpt-5.4-image-2 等能力被埋没。 */
/** v1.26.0：导出为纯函数供验收门直接驱动（OpenRouter 形状的契约锁定） */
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

/** GET /models：成功返回模型列表；失败返回空列表与错误 */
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

/** 校验 Key：先试 GET /models；网络层失败（如预检 405）时改用 chat/completions 探测——
 * 伪造模型名发最小请求，401 即 Key 无效，其余响应说明已通过鉴权。 */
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
    // 浏览器直连 /models 被预检拦截：用 chat/completions 探测鉴权结果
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
      // 404 model_not_available / 400 等都说明鉴权已通过
      return probeError instanceof ApiError && probeError.kind === 'network' ? probeError : null
    }
  }
}

// ---------- v1.48.6 — CORS-free provider test proxy (Gemo Cloud server-side) ----------

/**
 * Root fix for «Add Provider → Test → Network Error. Please check your network status»:
 * the browser cannot reach many providers at all (api.anthropic.com answers 403 to
 * every CORS preflight — proven live 2026-12-06), so the request never left the
 * page and the test was misread as a network outage even when the provider was
 * perfectly online and the key was valid.
 *
 * `providerProxyCall` sends the test to the Gemo Cloud Worker (same-origin
 * POST /v1/provider-test, Firebase-authenticated). The Worker performs the upstream
 * call server-side — no CORS applies — and returns the honest verdict. The caller's
 * api_key rides in the request body of the user's OWN worker deployment, is used
 * for exactly one upstream request, and is never stored or logged by the Worker.
 *
 * Returns null when the proxy path is unavailable (not signed in, or the Worker
 * itself unreachable) so callers transparently fall back to the historic direct
 * fetch. Auth-session rejections bubble up unchanged — they must surface as-is.
 */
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
  const token = currentToken()
  if (!token) {
    return null
  }
  try {
    const response = await request('/v1/provider-test', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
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
    // Session rejections must not be swallowed — the signed-in user deserves the
    // real auth_session error, not a silent downgrade to a CORS-blocked direct call.
    if (error instanceof ApiError && error.serverType === 'auth_session') {
      throw error
    }
    return null
  }
}

// ---------- 非流式补全（标题生成、测试等轻量请求） ----------

type CompletionChoice = {
  message?: { content?: string | null; reasoning_content?: string | null }
}

/** v1.0.3：推理模型的计划 JSON 兜底提取。
 *  Sage-S2.1-Flash 等推理模型在非流式补全里常把最终答案放进 content；但短任务
 *  （如「输出一个 JSON 计划」）会把 JSON 写进 reasoning_content、content 留空 ——
 *  旧实现直接返回空串，计划解析失败 → 「Plan 开着却从不规划」的实测缺陷。
 *  这里从 reasoning 里剥掉 <think> 块，取最后一个平衡的 {...} 作为候选。 */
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
  // 没有合法 JSON：原样返回（调用方的编号清单解析还能兜底）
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

// ---------- 流式对话：chunk → 内部事件 ----------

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
  prompt_tokens_details?: { cached_tokens?: number | null }
  completion_tokens_details?: { reasoning_tokens?: number | null }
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

const toStopReason = (
  finish: string | null | undefined
): 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use' => {
  if (finish === 'length') {
    return 'max_tokens'
  }
  if (finish === 'content_filter') {
    return 'refusal'
  }
  if (finish === 'tool_calls') {
    return 'tool_use'
  }
  return 'end_turn'
}

const toUsage = (usage: StreamUsage | null | undefined): MessageUsage | undefined => {
  if (!usage || typeof usage.prompt_tokens !== 'number') {
    return undefined
  }
  // v1.1.0：input_tokens 口径对齐 Anthropic 语义（未缓存部分）—— OpenAI 的
  // prompt_tokens 含 cached_tokens，旧实现直接透传导致「promptTokens 双计缓存」、
  // 与 DeepSeek 路径的统计不可比。
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0
  return {
    input_tokens: Math.max(0, usage.prompt_tokens - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: usage.completion_tokens ?? 0,
    reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? undefined,
  }
}

/**
 * POST /chat/completions（stream: true, include_usage），逐个产出内部协议事件。
 * 思考与正文各占一个内容块；finish_reason 到达或收到 [DONE] 时收尾。
 * v1.18.3：`options.thinking = 'block'`（请求级 Thinking OFF）时，reasoning_content
 * 增量与内联 think 标签区间被丢弃 —— 不产 thinking 块、绝不落入正文；流式、
 * 工具调用与用量统计完全不受影响。缺省 'keep' 维持 v1.6.0 以来的全部行为。
 */
/**
 * v1.20.1（用户规格 Phase 4 · 超时三区分）：连接建立超时 ——
 * 旧实现 fetch 无超时：服务商不回握时请求永久悬挂（会话卡 streaming，SSE 空闲
 * 计时器根本还没启动 —— 它只覆盖响应头到达之后）。现在：90s 无响应头 →
 * 抛 ApiError('timeout')，文案如实区分「连接建立」阶段（首响应 / 流空闲由
 * SSE idle timeout 覆盖，同样按阶段区分文案）。可配置（模块常量，与 SSE
 * idle timeout 同一风格）。
 */
export const CONNECT_TIMEOUT_MS = 90_000

export async function* streamOpenAIMessage(
  context: ProviderContext,
  body: OpenAIChatRequest,
  signal: AbortSignal,
  options: { thinking?: ThinkingMode; /** v1.20.1：连接建立超时（测试注入短值；生产缺省 CONNECT_TIMEOUT_MS） */ connectTimeoutMs?: number } = {}
): AsyncGenerator<MessageStreamEvent> {
  const blockThinking = options.thinking === 'block'
  const effectiveConnectTimeoutMs = Math.max(250, options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS)
  // 连接建立看门狗：独立内部控制器 —— 触发时只中止这一次 fetch，绝不污染
  // 外层 signal（用户 Stop 语义不受影响）；外层取消同样透传给内部控制器。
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
    // v1.42.0：Anthropic 兼容端点（api.anthropic.com/v1）—— Provider Center 的
    // Claude 预设直连。官方 OpenAI 兼容层：鉴权走 x-api-key（Bearer 同时保留），
    // 且不接受 stream_options（未知参数 400 会直接断流，必须按主机剥离）。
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
    // 看门狗中止时 fetch 以注入的 ApiError 拒绝 —— request 在 signal.aborted 时原样上抛。
    // 外层取消保持原始 AbortError 语义（上层按 stopped 收尾）。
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
  // v9.5.1：HTTP 200 但正文是普通 JSON 错误体（Intern AI 的 quota_exceeded 即如此）——
  // 不能当 SSE 读（会静默产出 0 个事件、得到空回复），先识别并抛出真实错误。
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
  let stopReason: 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use' | null = null
  let usage: MessageUsage | undefined
  /** Agent：按 index 聚合的 tool_calls 增量 */
  const toolCallAcc = createAggregationState()
  // v1.20.1：首响应与流空闲的阶段区分（SSE idle timeout 触发时报错文案按此分流）
  let sawStreamBytes = false
  // v1.6.0（根修 M5）：内联 <think> 标签路由 —— Qwen/R1 网关把推理内联进 content
  const thinkFilter = new ThinkTagFilter()
  /** 已打开的内容块：思考与正文各占一块，切换时先关闭旧块；用对象包裹避免闭包赋值的流分析误判 */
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
      // Agent：聚合 tool_calls 增量（id/name 首帧到达，arguments 逐段拼接）
      // v1.24.1（根修）：部分网关（OpenAI 兼容代理 / 部分混合推理端点）的
      // tool_call 增量不带 index —— 旧实现 `continue` 直接丢弃整个调用：
      // 模型明明请求了工具，引擎却什么都没执行，工具结果永远到不了模型
      // （「我有工具却用不了」的生产链条之一）。改为分级定位槽位：
      // 显式 index → 按 id 匹配 → 按函数名匹配 → 纯 arguments 续帧（归属最近
      // 一个槽）→ 新槽位。绝不因缺 index 丢调用。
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
        // v1.6.0（根修 M5）：内联 mdand…replicate 路由进 thinking 块，正文只留净文本。
        // v1.18.3：请求级 OFF（blockThinking）时 think 区间整体丢弃 —— 过滤器照常
        // 运行（跨 chunk 切开的标签依旧被扣住识别），但其 thinking 输出不再成块，
        // 也绝不漏进正文；visible 部分照常流式输出。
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
        stopReason = toStopReason(choice.finish_reason)
      }
    }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    if (error instanceof ApiError) {
      throw error
    }
    // v1.20.1：SSE 空闲超时（readServerSentEvents 抛出）按阶段如实区分 ——
    // 未收到任何字节 → 「首响应」超时；收到过字节 → 「流中空闲」超时。
    // 绝不笼统报「网络错误 / 服务商离线」。
    // v1.57.0：事件层僵死（keep-alive 字节仍在流动但没有任何真实 SSE 事件）——
    // 同样归入可恢复 timeout（与字节层同一恢复路径：自动重发/如实报错）。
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
  if (!started) {
    // 服务端没有返回任何数据帧
    throw new ApiError('interrupted', '')
  }
  // v1.6.0：流结束冲刷扣住的尾巴（未闭合 <think> 区间并入思考，其余按模式落定）
  {
    const flushed = thinkFilter.end()
    // v1.18.3：OFF 请求的未闭合 think 尾巴同样丢弃（不落正文、不成思考块）。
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
  // Agent：完整的 tool_calls 在 message_delta 之前一次性产出（applyEvent 会忽略本事件）
  const calls = finalizeToolCalls(toolCallAcc)
  if (calls.length > 0) {
    yield { type: 'agent_tool_calls', calls }
  }
  yield {
    type: 'message_delta',
    delta: { stop_reason: stopReason ?? 'end_turn', stop_sequence: null },
    usage,
  }
  yield { type: 'message_stop' }
}

/** 按模型定价估算单次请求费用（USD）；无定价数据返回 null。
 *  发现服务返回的 cost_usd 为每百万 Token 的美元单价。
 *  v1.1.0 根因修复：缓存命中部分按 cachedPrompt 单价计（无该定价则与全价一致），
 *  旧实现把 cached 部分按全价 prompt 计 —— 缓存重的会话输入成本虚高 4–10×，
 *  pricing.cachedPrompt 从入库起就是死数据。 */
export const estimateCost = (
  model: DiscoveredModel | null,
  usage: { input_tokens: number; cache_read_input_tokens: number; output_tokens: number }
): number | null => {
  // 防御式读取：旧本地记录可能缺 pricing 字段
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
