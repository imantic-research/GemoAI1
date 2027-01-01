/**
 * Provider Core — unified base URL normalization, protocol detection,
 * authentication headers, endpoint resolution, and model-list parsing.
 *
 * One source of truth for:
 *   - openai-chat        (OpenAI-compatible /chat/completions: OpenAI, DeepSeek,
 *                         Groq, xAI, OpenRouter, Together, Fireworks, Ollama,
 *                         vLLM, LM Studio, Azure OpenAI, custom gateways)
 *   - openai-responses   (OpenAI Responses API /responses)
 *   - anthropic-messages (Anthropic native /v1/messages & compatible proxies)
 *   - gemini-native      (Google Gemini API /v1beta/models/:streamGenerateContent)
 */

import type { ProviderKind } from '../types.js'
import { deviceHeaders } from '../../auth/deviceCredential.js'
import { GEMO_CLOUD_BASE_URL } from './registry.js'

export type ProviderProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'gemini-native'

export type ProviderProtocolInput = {
  kind?: string | null
  baseUrl?: string | null
}

const LOCAL_HOST_RE =
  /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[^/]+\.local)(?::\d+)?(?:[/?#]|$)/i

const ENDPOINT_SUFFIX_RE =
  /(?:\/(?:chat\/completions|responses|messages|completions|models|api\/tags)|:(?:streamGenerateContent|generateContent))$/i

/** Hosts whose root URL omits `/v1` when entered bare by users. */
const AUTO_V1_HOSTS_RE =
  /^https?:\/\/(?:api\.openai\.com|api\.anthropic\.com|api\.deepseek\.com|api\.groq\.com|api\.x\.ai|api\.together\.(?:xyz|ai)|api\.fireworks\.ai|api\.mistral\.ai|api\.moonshot\.(?:ai|cn)|api\.siliconflow\.(?:cn|com)|api\.perplexity\.ai|api\.cerebras\.ai)(?::\d+)?$/i

/**
 * Split a URL string into base (without trailing slash), query string, and hash
 * while preserving relative paths (like `/v1`).
 */
const splitUrlParts = (raw: string): { path: string; search: string; hash: string } => {
  const hashIdx = raw.indexOf('#')
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : ''
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const queryIdx = withoutHash.indexOf('?')
  const search = queryIdx >= 0 ? withoutHash.slice(queryIdx) : ''
  const path = (queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash).replace(/\/+$/, '')
  return { path, search, hash }
}

/**
 * Normalize any user-supplied base URL safely:
 *   - preserves relative paths (`/v1`, `/api/v1`) instead of corrupting to `https:///v1`
 *   - infers `http://` for local hosts (`localhost:11434`, `127.0.0.1:1234`, `*.local`)
 *   - infers `https://` for bare public hostnames (`api.openai.com/v1`)
 *   - strips trailing slashes and accidental endpoint suffixes (`/chat/completions`,
 *     `/responses`, `/messages`, `/models`, `:streamGenerateContent`)
 *   - preserves query parameters (e.g. Azure `?api-version=2025-01-01`)
 */
export const normalizeProviderBaseUrl = (url: string): string => {
  const trimmed = (url ?? '').trim()
  if (!trimmed) {
    return ''
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  const isRelative = trimmed.startsWith('/') && !trimmed.startsWith('//')
  const withScheme = isRelative
    ? trimmed
    : hasScheme
      ? trimmed
      : trimmed.startsWith('//')
        ? `https:${trimmed}`
        : LOCAL_HOST_RE.test(trimmed)
          ? `http://${trimmed}`
          : `https://${trimmed}`

  const { path, search } = splitUrlParts(withScheme)
  let cleaned = path.replace(/\/+$/, '')
  // Strip accidental trailing endpoint suffix (repeat once for nested e.g. /models/foo:gen).
  if (ENDPOINT_SUFFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(ENDPOINT_SUFFIX_RE, '').replace(/\/+$/, '')
  }
  // OpenRouter bare root -> /api/v1
  if (/^https?:\/\/openrouter\.ai$/i.test(cleaned)) {
    cleaned = `${cleaned}/api/v1`
  } else if (/^https?:\/\/openrouter\.ai\/api$/i.test(cleaned)) {
    cleaned = `${cleaned}/v1`
  }
  // Known hosts entered without /v1 get /v1? Wait: leave explicit URLs intact when
  // comparing exact user-entered hosts only if normalized consistently in endpoint resolution.
  return search ? `${cleaned}${search}` : cleaned
}

/** Anthropic native hosts (and explicit Anthropic gateways under /anthropic or /messages). */
export const isAnthropicHost = (baseUrl: string | null | undefined): boolean =>
  Boolean(baseUrl && /api\.anthropic\.com|\/anthropic(\/|\?|$)|\/messages(\/|\?|$)/i.test(baseUrl))

/** Google Gemini native Generative Language hosts or explicit /v1beta/models patterns. */
export const isGeminiHost = (baseUrl: string | null | undefined): boolean =>
  Boolean(
    baseUrl &&
      /generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|:streamGenerateContent|:generateContent/i.test(
        baseUrl
      ) &&
      !/\/openai(\/|\?|$)/i.test(baseUrl)
  )

/** Explicit OpenAI Responses API endpoints (e.g. ending with /responses). */
export const isResponsesEndpoint = (baseUrl: string | null | undefined): boolean =>
  Boolean(baseUrl && /\/responses(\/|\?|$)/i.test(baseUrl))

/** True for Azure OpenAI endpoints that expect `api-key` header instead of Bearer. */
export const isAzureOpenAIHost = (baseUrl: string | null | undefined): boolean =>
  Boolean(baseUrl && /\.openai\.azure\.com(\/|\?|$|:)/i.test(baseUrl))

/** Detect the wire protocol from explicit hint + base URL. */
export const resolveProviderProtocol = (provider: ProviderProtocolInput): ProviderProtocol => {
  const hint = (provider.kind ?? '').toLowerCase()
  const rawUrl = provider.baseUrl ?? ''

  // Specific host signatures override generic 'openai' default hints.
  if (hint === 'anthropic' || isAnthropicHost(rawUrl)) {
    return 'anthropic-messages'
  }
  if (hint === 'gemini' || isGeminiHost(rawUrl)) {
    return 'gemini-native'
  }
  if (hint === 'openai-responses' || hint === 'responses' || isResponsesEndpoint(rawUrl)) {
    return 'openai-responses'
  }
  return 'openai-chat'
}

/** Canonical persisted kind for a provider, derived from its base URL + hint. */
export const providerKindFor = (baseUrl: string, hint?: string | null): ProviderKind => {
  const protocol = resolveProviderProtocol({ kind: hint, baseUrl })
  switch (protocol) {
    case 'anthropic-messages':
      return 'anthropic'
    case 'gemini-native':
      return 'gemini'
    case 'openai-responses':
      return 'openai-responses'
    default:
      return 'openai'
  }
}

/** Auth headers for the protocol. Never mixes x-api-key, x-goog-api-key, or Bearer. */
export const providerAuthHeaders = (
  protocol: ProviderProtocol,
  apiKey: string | null | undefined,
  baseUrl?: string | null
): Record<string, string> => {
  const key = apiKey?.trim()
  // v3.9 — the guest device credential travels with every Gemo Cloud (Worker)
  // request, signed in or not; the Worker ignores it for Firebase sessions.
  // Third-party providers never receive it (see services/auth/deviceCredential.ts).
  const device = baseUrl === GEMO_CLOUD_BASE_URL ? deviceHeaders() : {}
  if (!key) {
    return device
  }
  if (protocol === 'anthropic-messages') {
    return { ...device, 'x-api-key': key, 'anthropic-version': '2023-06-01' }
  }
  if (protocol === 'gemini-native') {
    return { ...device, 'x-goog-api-key': key }
  }
  if (isAzureOpenAIHost(baseUrl)) {
    return { ...device, 'api-key': key }
  }
  return { ...device, Authorization: `Bearer ${key}` }
}

/**
 * Compute an exact endpoint URL for any provider protocol and base URL shape.
 * Handles:
 *   - bare hosts missing `/v1` (`https://api.openai.com` -> `/v1/chat/completions`)
 *   - URLs that already include `/v1`, `/v1beta`, `/api/v1`, `/openai/v1`, etc.
 *   - URLs that accidentally include `/chat/completions`, `/responses`, `/messages`, `/models`
 *   - URLs with query strings (`?api-version=2025-01-01`)
 *   - relative proxy paths (`/v1`)
 */
export const providerEndpoint = (
  baseUrl: string,
  protocol: ProviderProtocol,
  resource: 'models' | 'chat',
  options?: { model?: string; stream?: boolean }
): string => {
  const normalized = normalizeProviderBaseUrl(baseUrl)
  if (!normalized) {
    return ''
  }
  const { path, search } = splitUrlParts(normalized)
  let base = path

  if (protocol === 'gemini-native') {
    // Strip trailing /models if user entered https://generativelanguage.googleapis.com/v1beta/models
    base = base.replace(/\/models$/i, '').replace(/\/+$/, '')
    const hasVersion = /\/v\d+(?:alpha|beta)?$/i.test(base)
    const root = hasVersion ? base : `${base}/v1beta`
    if (resource === 'models') {
      return `${root}/models${search}`
    }
    const rawModel = (options?.model ?? 'gemini-2.5-flash').trim().replace(/^models\//i, '')
    const encodedModel = encodeURIComponent(rawModel).replace(/%2F/gi, '/')
    const action = options?.stream === false ? 'generateContent' : 'streamGenerateContent'
    const baseQuery = search ? search.slice(1) : ''
    const query =
      action === 'streamGenerateContent'
        ? baseQuery
          ? baseQuery.includes('alt=sse')
            ? `?${baseQuery}`
            : `?${baseQuery}&alt=sse`
          : '?alt=sse'
        : baseQuery
          ? `?${baseQuery}`
          : ''
    return `${root}/models/${encodedModel}:${action}${query}`
  }

  // Known hosts missing /v1 (e.g. https://api.openai.com, https://api.anthropic.com)
  if (AUTO_V1_HOSTS_RE.test(base)) {
    base = `${base}/v1`
  }

  if (protocol === 'anthropic-messages') {
    return `${base}/${resource === 'models' ? 'models' : 'messages'}${search}`
  }
  if (protocol === 'openai-responses') {
    return `${base}/${resource === 'models' ? 'models' : 'responses'}${search}`
  }
  return `${base}/${resource === 'models' ? 'models' : 'chat/completions'}${search}`
}

/**
 * Extract the model array from any common provider models endpoint payload:
 *   - OpenAI / Anthropic: `{ data: [...] }`
 *   - Gemini / Ollama:    `{ models: [...] }`
 *   - Bare array:         `[...]`
 */
export const parseModelListPayload = (body: unknown): unknown[] => {
  if (Array.isArray(body)) {
    return body
  }
  if (!body || typeof body !== 'object') {
    return []
  }
  const record = body as Record<string, unknown>
  if (Array.isArray(record.data)) {
    return record.data
  }
  if (Array.isArray(record.models)) {
    return record.models
  }
  return []
}
