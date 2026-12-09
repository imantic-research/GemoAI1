import { ApiError, request } from './client.js'
import type { ProviderContext } from '../providers/types.js'

export type GeneratedImage = {
  src: string
  appliedParams?: { size?: string; quality?: string }
  endpoint?: string
  /** P0.6 — حصة الصور من السيرفر عند التوليد عبر Gemo Cloud (إن وُجدت) */
  quota?: { used?: unknown; limit?: unknown; resetsInSeconds?: unknown }
}

export type ImageOperation = 'chat.completion' | 'image.generation' | 'image.edit'

type ImageResponseItem = {
  url?: string
  b64_json?: string
}

type ImageResponseBody = {
  data?: ImageResponseItem[]
  error?: { message?: string; code?: string }
  quota?: { images?: { used?: unknown; limit?: unknown }; resetsInSeconds?: unknown }
}

// eslint-disable-next-line no-restricted-syntax
const IMAGE_MODEL_RE =
  /(cogview|cogvideo|dall[-_]?e|flux|stable[-_]?diffusion|imagen|kling|seedream|seededit|kolors|midjourney|sd3|wanx|image[-_]?gen|kimi[-_]?image|aria[-_]?image|glm[-_]?image|gemini[-_.0-9a-z]*image|nano[-_]?banana|gpt[-_.0-9a-z]*image|recraft|ideogram)/i

export const isImageModel = (model: {
  id: string
  outputModalities?: string[]
}): boolean =>
  (model.outputModalities ?? []).includes('image') || IMAGE_MODEL_RE.test(model.id)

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
  }
}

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

//     POST {origin}/{version}/models/{model}:generateContent
//     body: { contents:[{parts:[{text}]}], generationConfig:{responseModalities:['TEXT','IMAGE']} }
//     body: { instances:[{prompt}], parameters:{sampleCount:1} }

const GEMINI_HOST_RE = /(^|\.)generativelanguage\.googleapis\.com$/i

type GeminiNativeRoot = { origin: string; version: string }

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

export const imageEndpointCandidates = (baseUrl: string, model = ''): string[] => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) {
    return []
  }
  const candidates: string[] = []
  const gemini = geminiNativeRoot(base)
  if (gemini && model) {
    const root = `${gemini.origin}/${gemini.version}/models/${encodeURIComponent(model)}`
    if (/^imagen/i.test(model)) {
      candidates.push(`${root}:predict`, `${root}:generateContent`)
    } else {
      candidates.push(`${root}:generateContent`, `${root}:predict`)
    }
  } else {
    candidates.push(`${base}/images/generations`)
    if (/openrouter\.ai/i.test(base)) {
      candidates.push(`${base}/images`)
    }
    if (!/\/v\d+(?:\/|$)/.test(base)) {
      candidates.push(`${base}/v1/images/generations`)
    }
    if (/\/api\/coding\/paas\/v\d+/.test(base)) {
      candidates.push(base.replace('/api/coding/paas/v4', '/api/paas/v4/images/generations').replace('/api/coding/paas/v3', '/api/paas/v3/images/generations'))
    }
  }
  return [...new Set(candidates)].filter((url) => /^https?:\/\//.test(url) || url.startsWith('/'))
}

export type ImageErrorKind =
  | 'no-endpoint'
  | 'auth'
  | 'model'
  | 'quota'
  | 'params'
  | 'server'
  | 'network'
  | 'unknown'

export type ImageErrorInfo = { kind: ImageErrorKind; message: string; status?: number }

const IMAGE_UNSUPPORTED_OPERATION_RE =
  /images\/generations[\s\S]{0,160}(?:\/chat\/completions|\/responses)|(?:\/chat\/completions|\/responses)[\s\S]{0,160}images\/generations/i

export const classifyImageError = (error: unknown): ImageErrorInfo => {
  if (error instanceof ApiError) {
    const message = error.message ?? ''
    if (IMAGE_UNSUPPORTED_OPERATION_RE.test(message) && /not\s+(?:supported|support)|but not|does not|doesn't|cannot|can't/i.test(message)) {
      return { kind: 'model', message, status: error.status }
    }
    if (error.status === 404 || error.status === 405) {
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

const isParamRejected = (error: ApiError): boolean =>
  error.status === 400 &&
  /size|quality|param|invalid_request|unknown field|not supported/i.test(error.message ?? '')

export type ImageGenOptions = {
  size?: string
  quality?: string
  operation?: ImageOperation
}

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
  const errorMessage = (json as SharedErrorBody).error?.message
  if (errorMessage) {
    throw new ApiError('stream', errorMessage)
  }
  const style = endpointStyle(endpoint)
  if (style === 'gemini-generate') {
    const blocked = (json as GeminiGenerateBody).promptFeedback?.blockReason
    if (blocked) {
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
  const quota = body.quota?.images
  const resets = quota ? { ...quota, resetsInSeconds: body.quota?.resetsInSeconds } : undefined
  if (item?.url) {
    return { src: item.url, ...(quota ? { quota: resets } : {}) }
  }
  if (item?.b64_json) {
    return { src: `data:image/png;base64,${item.b64_json}`, ...(quota ? { quota: resets } : {}) }
  }
  throw new ApiError('protocol', '')
}

type ChatImageResponseBody = {
  choices?: {
    message?: {
      content?: string | { type?: string; image_url?: { url?: string } }[]
      images?: { type?: string; image_url?: { url?: string } }[]
    }
  }[]
  error?: { message?: string }
}

export const readChatImageFromResponse = (json: ChatImageResponseBody): string | null => {
  const message = json.choices?.[0]?.message
  if (!message) {
    return null
  }
  for (const image of message.images ?? []) {
    const url = image?.image_url?.url
    if (typeof url === 'string' && /^(data:image\/|https?:\/\/)/.test(url)) {
      return url
    }
  }
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      const url = part?.image_url?.url
      if (typeof url === 'string' && /^(data:image\/|https?:\/\/)/.test(url)) {
        return url
      }
    }
    return null
  }
  const text = typeof message.content === 'string' ? message.content : ''
  const inline = text.match(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{100,}/i)
  return inline ? inline[0] : null
}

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

export const generateImage = async (
  context: ProviderContext,
  model: string,
  prompt: string,
  signal?: AbortSignal,
  options?: ImageGenOptions
): Promise<GeneratedImage> => {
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
        try {
          response = await postImage(endpoint, context, model, prompt, {}, signal)
          appliedExtras = undefined
        } catch (fallbackError) {
          if (fallbackError instanceof ApiError && isEndpointMissing(fallbackError)) {
            continue
          }
          throw fallbackError
        }
      } else if (error instanceof ApiError && isEndpointMissing(error)) {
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
  if (isImageModel({ id: model })) {
    try {
      const viaChat = await generateImageViaChat(context, model, prompt, signal)
      if (viaChat) {
        const chatEndpoint = `${context.baseUrl}/chat/completions`
        return { ...viaChat, endpoint: chatEndpoint }
      }
    } catch (chatError) {
      if (chatError instanceof ApiError && (chatError.status === 404 || chatError.status === 405)) {
      } else {
        throw chatError
      }
    }
  }
  throw new ApiError(
    'http',
    { key: 'imageErrorNoEndpoint', params: { provider: context.name } },
    404
  )
}
