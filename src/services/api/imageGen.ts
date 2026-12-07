import { ApiError, request } from './client.js'
import type { ProviderContext } from '../providers/types.js'

/**
 * 图片生成（OpenAI 兼容 POST /images/generations）：
 * 当激活模型的输出模态包含 image，或模型 id 匹配常见图像模型时，
 * 聊天流程改走本模块：发送提示词，等待生成，返回图片（URL 或 base64）。
 *
 * v1.0.8 Image Router v2（404 根因修复）：
 * 不同服务商的图像端点路径并不统一 —— 聊天端点能用的 base 前缀，
 * 挂上 /images/generations 未必存在（DeepSeek、发现服务等聊天服务商
 * 根本不提供图像 API，直接 404）。旧实现只试一条路径，把服务端的
 * 「404 page not found」原文丢给用户，既看不出原因也无从下手。
 *
 * 现在的流程：
 * 1. 候选端点推导（imageEndpointCandidates）：标准路径 + 已知服务商家族变体；
 * 2. 顺序探测：404/405 → 端点不存在，换下一条；其它错误（401/403/429/400…）
 *    → 端点存在、是真实业务错误，立即抛出（不再盲试）；
 * 3. 成功的端点按服务商 id 持久化（localStorage），下次直连不再探测；
 * 4. 所有候选都 404 → 抛出带 localMessage 的 ApiError，UI 用用户的语言
 *    明确解释「该服务商没有图像 API」并给出可操作指引。
 */

export type GeneratedImage = {
  /** 可直接用于 <img src> 的地址：远程 URL 或 data URL */
  src: string
  /** v9.7.5：本张图实际使用的参数（降级重试后可能与请求不同，如实回传） */
  appliedParams?: { size?: string; quality?: string }
  /** v1.0.8：本张图实际命中的端点路径（如 /v1/images/generations）；已按服务商缓存 */
  endpoint?: string
}

/**
 * v1.19.0.1 显式操作类型（需求 2）：贯穿解析器 → 适配器 → 端点选择的契约。
 * 图像适配器只实现 image.generation；image.edit 未实现（如实拒绝，绝不静默
 * 换请求形状）；chat.completion 属于聊天适配器（api/openai.ts），列在这里
 * 仅为让「操作类型」在全链路可比较 —— 图像解析器收到它即拒绝。
 */
export type ImageOperation = 'chat.completion' | 'image.generation' | 'image.edit'

type ImageResponseItem = {
  url?: string
  b64_json?: string
}

type ImageResponseBody = {
  data?: ImageResponseItem[]
  error?: { message?: string; code?: string }
}

/**
 * 常见图像生成模型的 id 特征。
 * v1.12.0：加入 Gemini 图像家族（gemini-2.5-flash-image / 2.0-*-image-generation，
 * 俗称 Nano Banana）—— 旧正则认不出它们，导致用户选了 Gemini 图像模型后
 * 聊天侧 Image Router 也不把它当图像模型（报「没有图像 API」冤案）。
 * v1.26.0（实测冤案二）：OpenRouter 的现代图像家族 —— gpt-5-image /
 * gpt-5.4-image-2 / gpt-image-*（`gpt…image`）、recraft、ideogram —— 旧正则
 * 同样认不出，发现服务又没回 output_modalities 时图像模型被当成普通文本模型。
 */ // eslint-disable-next-line no-restricted-syntax
const IMAGE_MODEL_RE =
  /(cogview|cogvideo|dall[-_]?e|flux|stable[-_]?diffusion|imagen|kling|seedream|seededit|kolors|midjourney|sd3|wanx|image[-_]?gen|kimi[-_]?image|aria[-_]?image|glm[-_]?image|gemini[-_.0-9a-z]*image|nano[-_]?banana|gpt[-_.0-9a-z]*image|recraft|ideogram)/i

/** 模型是否具备图片输出能力（发现服务元数据或 id 特征） */
export const isImageModel = (model: {
  id: string
  outputModalities?: string[]
}): boolean =>
  (model.outputModalities ?? []).includes('image') || IMAGE_MODEL_RE.test(model.id)

// ---------- v1.0.8 端点推导与缓存 ----------

/** 端点缓存：providerId -> 实测可用的图像端点路径（绝对或相对 base 的完整 URL） */
const ENDPOINT_CACHE_KEY = 'chat-demo:image-endpoint'

type EndpointCache = Record<string, string>

const readEndpointCache = (): EndpointCache => {
  try {
    const raw = localStorage.getItem(ENDPOINT_CACHE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as EndpointCache
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const writeEndpointCache = (cache: EndpointCache) => {
  try {
    localStorage.setItem(ENDPOINT_CACHE_KEY, JSON.stringify(cache))
  } catch {
    // 存储不可用时只在本次页面内生效
  }
}

/** 记录某服务商实测可用的图像端点（Test 成功 / 一次真实生成成功后调用） */
export const rememberImageEndpoint = (providerId: string, endpoint: string) => {
  if (!providerId || !endpoint) {
    return
  }
  const cache = readEndpointCache()
  if (cache[providerId] === endpoint) {
    return
  }
  cache[providerId] = endpoint
  writeEndpointCache(cache)
}

/** 读取缓存端点（没有或 base 已改则视为失效，返回 null；
 *  v1.12.0：Gemini 缓存的是原生 {origin}/{version}/… 端点，而 base 可能指向
 *  /v1beta/openai 兼容层 —— 按 API 根校验，否则缓存永不命中） */
export const cachedImageEndpoint = (providerId: string, baseUrl: string): string | null => {
  const cached = readEndpointCache()[providerId]
  if (!cached) {
    return null
  }
  if (cached.startsWith(baseUrl)) {
    return cached
  }
  const gemini = geminiNativeRoot(baseUrl)
  return gemini && cached.startsWith(`${gemini.origin}/${gemini.version}/`) ? cached : null
}

// ---------- v1.12.0 Google Gemini 原生图像 API（用户实测 404 冤案的根因） ----------
// Gemini 的 OpenAI 兼容层（…/v1beta/openai）没有 /images/generations —— 旧实现
// 只会去探测 OpenAI 形状的路径，对 Gemini 永远 404，于是把「Google Gemini 没有图像
// 生成 API」的假话展示给用户。事实：Gemini 的图像能力只在原生 API 上：
//   - Gemini 图像模型（gemini-2.5-flash-image / 2.0-*-image-generation）：
//     POST {origin}/{version}/models/{model}:generateContent
//     body: { contents:[{parts:[{text}]}], generationConfig:{responseModalities:['TEXT','IMAGE']} }
//     响应: candidates[0].content.parts[].inlineData.{mimeType,data}（base64）
//   - Imagen 家族（imagen-3/4…）：POST {origin}/{version}/models/{model}:predict
//     body: { instances:[{prompt}], parameters:{sampleCount:1} }
//     响应: predictions[0].{bytesBase64Encoded,mimeType}
// 原生端点不接受 Bearer，用 x-goog-api-key 头；错误体与 OpenAI 同形状（{error:{message}}）。

const GEMINI_HOST_RE = /(^|\.)generativelanguage\.googleapis\.com$/i

type GeminiNativeRoot = { origin: string; version: string }

/** 识别 Gemini 原生 API 根（base 可能指向 /v1beta/openai 兼容层）；非 Gemini 返回 null */
export const geminiNativeRoot = (baseUrl: string): GeminiNativeRoot | null => {
  try {
    const url = new URL(baseUrl.trim())
    if (!GEMINI_HOST_RE.test(url.hostname)) {
      return null
    }
    const version =
      url.pathname.match(/\/(v1(?:beta)?)\//)?.[1] ??
      url.pathname.match(/\/(v1(?:beta)?)$/)?.[1] ??
      'v1beta'
    return { origin: url.origin, version }
  } catch {
    return null
  }
}

/** 端点协议风格（决定请求体 / 响应体 / 鉴权头的形状） */
type ImageEndpointStyle = 'openai' | 'gemini-generate' | 'gemini-predict'

const endpointStyle = (endpoint: string): ImageEndpointStyle => {
  if (endpoint.endsWith(':generateContent')) {
    return 'gemini-generate'
  }
  if (endpoint.endsWith(':predict')) {
    return 'gemini-predict'
  }
  return 'openai'
}

/**
 * 候选图像端点（按优先级去重）：
 * - Gemini 家族：原生 `:generateContent`（Gemini 图像模型）+ `:predict`
 *   （Imagen）；模型不支持图像时端点给出真实 400/404 业务错误，如实分类展示。
 *   兼容层 /images/generations 已知不存在，不再浪费一次注定 404 的探测。
 * - 标准 OpenAI 路径 `${base}/images/generations`（base 通常已带 /v1）；
 * - base 不带版本段（如 https://api.openai.com）→ 补 `${base}/v1/images/generations`；
 * - v1.26.0（实测冤案二 · OpenRouter）：OpenRouter 自 2026 起提供专用图像端点
 *   `POST {base}/images`（响应 `data[].url`/`b64_json`，与 OpenAI 形状解析兼容；
 *   官方文档明确「/images/generations 不存在」）。用户实测：OpenRouter 上
 *   Image Test 全部 404（只探测了 /images/generations）。按主机精确补充该候选
 *   —— 其他服务商不受影响（G3 断言 OpenAI 仍只有标准路径）。
 * - z.ai 家族：聊天常用 coding 前缀 `/api/coding/paas/v4` 只服务代码，
 *   图像端点在通用 PAAS `/api/paas/v4` 下 —— 按主机改写推导；
 * - OpenRouter 风格 `/api/v1`：base 已含 /v1 时标准路径即正确，无需额外候选。
 */
export const imageEndpointCandidates = (baseUrl: string, model = ''): string[] => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) {
    return []
  }
  const candidates: string[] = []
  const gemini = geminiNativeRoot(base)
  if (gemini && model) {
    const root = `${gemini.origin}/${gemini.version}/models/${encodeURIComponent(model)}`
    // Imagen 家族只支持 :predict；Gemini 图像模型走 :generateContent。
    // 两种候选都带上：另一形态 404/400 时按探测流程如实换下一条。
    if (/^imagen/i.test(model)) {
      candidates.push(`${root}:predict`, `${root}:generateContent`)
    } else {
      candidates.push(`${root}:generateContent`, `${root}:predict`)
    }
  } else {
    candidates.push(`${base}/images/generations`)
    // v1.26.0：OpenRouter 专用图像端点（探测顺序在前一条 404 后命中；命中即缓存）
    if (/openrouter\.ai/i.test(base)) {
      candidates.push(`${base}/images`)
    }
    // 不带版本段的服务商：补 /v1 前缀（OpenAI、SiliconFlow、DashScope 兼容层等）
    if (!/\/v\d+(?:\/|$)/.test(base)) {
      candidates.push(`${base}/v1/images/generations`)
    }
    // z.ai / Zhipu 家族：coding 端点不含图像 API，通用 PAAS 前缀才是真实路径
    if (/\/api\/coding\/paas\/v\d+/.test(base)) {
      candidates.push(base.replace('/api/coding/paas/v4', '/api/paas/v4/images/generations').replace('/api/coding/paas/v3', '/api/paas/v3/images/generations'))
    }
  }
  // v1.44.0（图像根治 · 冤案三）：候选过滤放行同源相对地址 —— Gemo Cloud 的
  // 基址是同源 `/v1`（Worker 与 SPA 同一 origin），旧过滤器 /^https?:\/\// 把
  // `/v1/images/generations` 整个丢掉 → 候选列表为空 → 内置图像生成从未真正
  // 打到 Worker（这就是「连接了 Worker 仍报 needs an image model」的根因之一）。
  // 绝对 http(s) 与同源相对路径（/ 开头）都合法。
  return [...new Set(candidates)].filter((url) => /^https?:\/\//.test(url) || url.startsWith('/'))
}

// ---------- v1.0.8 错误分类 ----------

export type ImageErrorKind =
  /** 所有候选端点都 404/405 —— 该服务商没有图像生成 API */
  | 'no-endpoint'
  /** 鉴权失败（401/403）：Key 无效或无权限 */
  | 'auth'
  /** 模型不存在 / 不属于该服务商（404 on a live endpoint、模型名报错） */
  | 'model'
  /** 配额 / 余额 / 限流（402/429） */
  | 'quota'
  /** 请求参数被拒（400，去参重试后仍拒绝） */
  | 'params'
  /** 服务端错误（5xx） */
  | 'server'
  /** 网络层失败（断网、跨域拦截） */
  | 'network'
  | 'unknown'

export type ImageErrorInfo = { kind: ImageErrorKind; message: string; status?: number }

/**
 * v1.19.0.1：聚合网关的「模型不支持图像端点」报文（实测故障原文形状）——
 * 「…supports /chat/completions and /responses, but not /images/generations」。
 * 两个端点路径同时出现 + 否定语气 = 模型级不支持（不是端点缺失、不是 Key 问题）：
 * 换图像模型才能解决，分类为 model，UI 给「换图像模型/服务商」指引。
 */
const IMAGE_UNSUPPORTED_OPERATION_RE =
  /images\/generations[\s\S]{0,160}(?:\/chat\/completions|\/responses)|(?:\/chat\/completions|\/responses)[\s\S]{0,160}images\/generations/i

/** 把捕获的错误映射为面向用户的分类（UI 按分类给指引，而不是照抄 404 原文） */
export const classifyImageError = (error: unknown): ImageErrorInfo => {
  if (error instanceof ApiError) {
    const message = error.message ?? ''
    // v1.19.0.1：先于一切状态码判断 —— 聚合网关把上游「模型不支持图像生成」
    // 包在 JSON body 里回传（HTTP 200/400/404 都有可能），按原文精确归类。
    if (IMAGE_UNSUPPORTED_OPERATION_RE.test(message) && /not\s+(?:supported|support)|but not|does not|doesn't|cannot|can't/i.test(message)) {
      return { kind: 'model', message, status: error.status }
    }
    if (error.status === 404 || error.status === 405) {
      // 端点存在与否由探测流程区分：这里只看单次响应 —— 404 且报文是路径NotFound
      // 风格（"404 page not found" / "Not Found"）即端点缺失；模型级 404 通常带模型名
      const endpointMissing = /page not found|not found|no route|unknown path|cannot (?:find|post)/i.test(message) || message.trim() === ''
      const modelMissing = /model|invalid model|no such model|does not exist|not exist/i.test(message)
      if (endpointMissing && !modelMissing) {
        return { kind: 'no-endpoint', message, status: error.status }
      }
      if (modelMissing) {
        return { kind: 'model', message, status: error.status }
      }
      return { kind: 'no-endpoint', message, status: error.status }
    }
    if (error.status === 401 || error.status === 403) {
      return { kind: 'auth', message, status: error.status }
    }
    if (error.status === 402 || error.status === 429) {
      return { kind: 'quota', message, status: error.status }
    }
    if (error.status === 400) {
      // v1.12.0：模型级拒绝（如 Gemini 文本模型被要求图像输出时 400
      // "Multi-modal output is not supported by model …"）→ 归类 model，
      // UI 给「换模型」指引 —— 比泛泛的「参数不兼容」更可操作
      if (/model[^\n]{0,80}(?:does not|doesn't|cannot|can't)\s+(?:exist|support)|multi[- ]?modal[^\n]{0,40}not supported|not supported[^\n]{0,40}by model/i.test(message)) {
        return { kind: 'model', message, status: error.status }
      }
      return { kind: 'params', message, status: error.status }
    }
    if (error.kind === 'network') {
      return { kind: 'network', message, status: error.status }
    }
    if (error.status !== undefined && error.status >= 500) {
      return { kind: 'server', message, status: error.status }
    }
    if (error.kind === 'protocol') {
      return { kind: 'server', message }
    }
    return { kind: 'unknown', message, status: error.status }
  }
  return { kind: 'unknown', message: error instanceof Error ? error.message : String(error) }
}

/** 服务端是否因不支持某个附加参数而拒绝（可去掉参数后重试） */
const isParamRejected = (error: ApiError): boolean =>
  error.status === 400 &&
  /size|quality|param|invalid_request|unknown field|not supported/i.test(error.message ?? '')

/** v9.7.5 高质量生成参数：请求体附加项（部分服务端不支持 → 收到 400 后自动降级重试） */
export type ImageGenOptions = {
  /** 输出尺寸，如 '1024x1024' / '1536x1024'；缺省不发（用服务商默认） */
  size?: string
  /** 质量档位（'high' / 'hd' / 'standard'…）；缺省不发 */
  quality?: string
  /** v1.19.0.1：显式操作类型（缺省 image.generation）；其它操作在发请求前如实拒绝 */
  operation?: ImageOperation
}

/** 端点是否不存在（可换下一条候选）：404/405，或 CORS 预检阶段直接失败 */
const isEndpointMissing = (error: ApiError): boolean =>
  error.status === 404 || error.status === 405

const postImage = (
  endpoint: string,
  context: ProviderContext,
  model: string,
  prompt: string,
  extras: ImageGenOptions,
  signal?: AbortSignal
): Promise<Response> => {
  const style = endpointStyle(endpoint)
  if (style === 'gemini-generate') {
    // Gemini 原生图像生成：响应模态必须显式包含 TEXT+IMAGE
    //（2.0 预览模型硬性要求两者；2.5-flash-image 兼容同一写法）
    return request(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': context.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      }),
      signal,
    })
  }
  if (style === 'gemini-predict') {
    return request(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': context.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { sampleCount: 1 } }),
      signal,
    })
  }
  return request(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${context.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      prompt,
      n: 1,
      ...(extras.size ? { size: extras.size } : {}),
      ...(extras.quality ? { quality: extras.quality } : {}),
    }),
    signal,
  })
}

type GeminiGenerateBody = {
  candidates?: {
    content?: {
      parts?: { inlineData?: { mimeType?: string; data?: string }; text?: string }[]
    }
  }[]
  promptFeedback?: { blockReason?: string }
}

type GeminiPredictBody = {
  predictions?: { bytesBase64Encoded?: string; mimeType?: string }[]
}

type SharedErrorBody = { error?: { message?: string } }

const readImageResponse = async (response: Response, endpoint: string): Promise<GeneratedImage> => {
  let json: unknown
  try {
    json = await response.json()
  } catch {
    throw new ApiError('protocol', '')
  }
  // Gemini 与 OpenAI 的错误体同形状（{error:{message}}）—— 统一先读错误
  const errorMessage = (json as SharedErrorBody).error?.message
  if (errorMessage) {
    throw new ApiError('stream', errorMessage)
  }
  const style = endpointStyle(endpoint)
  if (style === 'gemini-generate') {
    const blocked = (json as GeminiGenerateBody).promptFeedback?.blockReason
    if (blocked) {
      // Gemini 安全策略拒绝（PROHIBITED_CONTENT / SAFETY / …）：如实上报
      throw new ApiError('stream', `Gemini blocked the prompt (${blocked}).`)
    }
    const part = ((json as GeminiGenerateBody).candidates?.[0]?.content?.parts ?? []).find(
      (item) => typeof item.inlineData?.data === 'string' && item.inlineData.data.length > 0
    )
    if (part?.inlineData?.data) {
      return {
        src: `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`,
      }
    }
    throw new ApiError('protocol', '')
  }
  if (style === 'gemini-predict') {
    const prediction = (json as GeminiPredictBody).predictions?.[0]
    if (prediction?.bytesBase64Encoded) {
      return {
        src: `data:${prediction.mimeType || 'image/png'};base64,${prediction.bytesBase64Encoded}`,
      }
    }
    throw new ApiError('protocol', '')
  }
  const body = json as ImageResponseBody
  const item = body.data?.[0]
  if (item?.url) {
    return { src: item.url }
  }
  if (item?.b64_json) {
    return { src: `data:image/png;base64,${item.b64_json}` }
  }
  throw new ApiError('protocol', '')
}

// ---------- v1.26.0 chat-completions 图像回退（聚合网关冤案修复） ----------
// 事实链：部分聚合网关（OpenRouter 等）的图像能力只通过 /chat/completions 暴露
// （多模态输出模型在 message.images 里回传 data URL），专用 /images* 端点则可能
// 缺失。旧实现在所有 /images* 候选 404 后直接判「该服务商没有图像 API」——
// 把「路由层没料到」误报成「能力不存在」（用户实测 OpenRouter 冤案）。
// 现在的兜底：显式选中的模型本身就是图像模型时，先按聊天多模态形状真实试一次，
// 真的拿不到图才进入诚实报错。绝不把 SVG/占位图顶替真图（契约不变）。

type ChatImageResponseBody = {
  choices?: {
    message?: {
      content?: string | { type?: string; image_url?: { url?: string } }[]
      images?: { type?: string; image_url?: { url?: string } }[]
    }
  }[]
  error?: { message?: string }
}

/** 从聊天响应里提取第一张真实图片（data URL 或远程 URL）；没有则 null */
export const readChatImageFromResponse = (json: ChatImageResponseBody): string | null => {
  const message = json.choices?.[0]?.message
  if (!message) {
    return null
  }
  // OpenRouter / OpenAI 多模态输出形状：message.images[].image_url.url
  for (const image of message.images ?? []) {
    const url = image?.image_url?.url
    if (typeof url === 'string' && /^(data:image\/|https?:\/\/)/.test(url)) {
      return url
    }
  }
  // content 数组形状（部分网关把图直接放进 content parts）
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      const url = part?.image_url?.url
      if (typeof url === 'string' && /^(data:image\/|https?:\/\/)/.test(url)) {
        return url
      }
    }
    return null
  }
  // content 纯文本兜底：markdown/裸 data URL（一些模型把图内联在正文里）
  const text = typeof message.content === 'string' ? message.content : ''
  const inline = text.match(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{100,}/i)
  return inline ? inline[0] : null
}

/**
 * 经 chat/completions 生成一张图（仅当模型本身是多模态图像输出模型时调用）：
 * 请求带 modalities:['image','text']（OpenRouter 文档口径；不支持的服务端会忽略
 * 或如实报错）；响应按 message.images / content parts / 内联 data URL 依次解析。
 * 成功返回 GeneratedImage；网络/鉴权等真实错误向上抛；响应里没有图返回 null
 * （调用方继续走诚实报错路径）。
 */
export const generateImageViaChat = async (
  context: ProviderContext,
  model: string,
  prompt: string,
  signal?: AbortSignal
): Promise<GeneratedImage | null> => {
  const response = await request(`${context.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${context.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      modalities: ['image', 'text'],
    }),
    signal,
  })
  let json: ChatImageResponseBody
  try {
    json = (await response.json()) as ChatImageResponseBody
  } catch {
    return null
  }
  const errorMessage = json.error?.message
  if (errorMessage) {
    throw new ApiError('stream', errorMessage)
  }
  const src = readChatImageFromResponse(json)
  return src ? { src } : null
}

/**
 * 生成一张图片（v1.0.8 端点探测版；v1.12.0 加入 Gemini 原生家族；
 * v1.26.0 加入 OpenRouter /images 端点 + chat-completions 图像回退）：
 * - 候选端点顺序探测：404/405 → 下一条；缓存端点最先试；
 * - Gemini base 直接推导原生 :generateContent / :predict（兼容层无图像 API）；
 * - OpenRouter base 补专用 POST {base}/images（/images/generations 在该网关不存在）；
 * - 业务错误（401/403/400/429/5xx）→ 端点真实存在，立即抛出（附分类供 UI 指引）；
 * - 全部 /images* 候选 404 且显式模型本身是图像模型 → 用 chat/completions
 *   真实试一次多模态生成（聚合网关的图像能力常只经由聊天端点暴露）；
 * - size/quality 附加参数被 400 拒绝时，同端点去参重试一次（v9.7.5 行为保留；
 *   仅 OpenAI 形状端点 —— Gemini 请求体不带附加参数，无此分支）；
 * - 成功后把命中的端点按服务商 id 记入缓存，之后不再探测。
 */
export const generateImage = async (
  context: ProviderContext,
  model: string,
  prompt: string,
  signal?: AbortSignal,
  options?: ImageGenOptions
): Promise<GeneratedImage> => {
  // v1.19.0.1：操作类型门 —— 图像适配器只实现 image.generation；其它操作在
  // 触碰网络之前如实拒绝（需求 7「Unsupported operation」精确报错），绝不静默
  // 换一个请求形状去撞服务端。
  if (options?.operation && options.operation !== 'image.generation') {
    throw new ApiError(
      'http',
      `This provider adapter only implements "image.generation"; "${options.operation}" is not implemented, so no request was sent.`,
      400
    )
  }
  const cached = cachedImageEndpoint(context.id, context.baseUrl)
  const candidates = imageEndpointCandidates(context.baseUrl, model)
  const ordered = [...new Set([cached, ...candidates].filter(Boolean) as string[])]
  if (ordered.length === 0) {
    throw new ApiError('network', 'empty provider base url')
  }
  for (const endpoint of ordered) {
    let response: Response
    // v1.1.0 修复：appliedParams 如实回传 —— 参数被服务端拒绝后走「去参重试」
    // 成功的请求实际没用 size/quality；旧实现在返回前按原始 options 重建 extras，
    // 声称应用了并未应用的参数（违反 GeneratedImage.appliedParams 的契约注释
    // 「降级重试后可能与请求不同，如实回传」）。
    let appliedExtras: { size?: string; quality?: string } | undefined =
      options?.size || options?.quality
        ? { ...(options?.size ? { size: options.size } : {}), ...(options?.quality ? { quality: options.quality } : {}) }
        : undefined
    try {
      response = await postImage(endpoint, context, model, prompt, {
        size: options?.size,
        quality: options?.quality,
      }, signal)
    } catch (error) {
      if (error instanceof ApiError && isParamRejected(error) && (options?.size || options?.quality)) {
        // 服务端不认附加参数（400）→ 同端点去掉附加参数原样重试一次
        try {
          response = await postImage(endpoint, context, model, prompt, {}, signal)
          appliedExtras = undefined // 去参重试成功：本次生成未应用任何附加参数
        } catch (fallbackError) {
          if (fallbackError instanceof ApiError && isEndpointMissing(fallbackError)) {
            continue
          }
          throw fallbackError
        }
      } else if (error instanceof ApiError && isEndpointMissing(error)) {
        // 该路径不存在 → 换下一条候选
        continue
      } else if (error instanceof ApiError) {
        throw error
      } else {
        throw new ApiError('network', error instanceof Error ? error.message : String(error))
      }
    }
    const image = await readImageResponse(response, endpoint)
    rememberImageEndpoint(context.id, endpoint)
    return { ...image, appliedParams: appliedExtras, endpoint }
  }
  // v1.26.0：全部 /images* 候选 404 —— 显式模型本身是图像输出模型时先经
  // chat/completions 真实试一次（聚合网关的图像能力可能只经由聊天端点暴露；
  // OpenRouter gemini-image 家族多模态输出即此形状）。拿到真图 → 成功返回；
  // 请求级真实错误（鉴权/配额/模型级拒绝）如实上抛；其余情况进入诚实报错。
  if (isImageModel({ id: model })) {
    try {
      const viaChat = await generateImageViaChat(context, model, prompt, signal)
      if (viaChat) {
        const chatEndpoint = `${context.baseUrl}/chat/completions`
        // 记录的是「聊天端点承担了本次生成」的事实；postImage 的 OpenAI 形状
        // 请求体不适用于 chat 端点，故此处绝不写入端点缓存（每次仍先探测
        // /images*，命中即走专用端点，miss 才回退聊天）。
        return { ...viaChat, endpoint: chatEndpoint }
      }
    } catch (chatError) {
      if (chatError instanceof ApiError && (chatError.status === 404 || chatError.status === 405)) {
        // 聊天端点也不存在 → 保持原有的端点缺失语义
      } else {
        throw chatError
      }
    }
  }
  // 全部候选 404：如实告知「该服务商没有图像 API」—— 带 localMessage，
  // 聊天错误路径与设置页都能用界面语言给出可读解释与指引
  throw new ApiError(
    'http',
    { key: 'imageErrorNoEndpoint', params: { provider: context.name } },
    404
  )
}
