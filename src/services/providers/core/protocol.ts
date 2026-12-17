/**
 * Provider Core — protocol + authentication resolution.
 *
 * One place decides which wire protocol a provider speaks and which auth
 * headers it needs. Probes, model discovery, verification and helpers all use
 * these helpers instead of hard-coding `Authorization: Bearer` everywhere.
 *
 * v2.10 — 'openai-responses' joins the protocol set: GPT-6-era Codex
 * gateways (jarvisai.to) serve ONLY POST {base}/responses and reject
 * /chat/completions outright (verified live). They are auto-detected by host
 * so pasting the base URL is enough — the same way Anthropic hosts are.
 */

import type { ProviderKind } from '../types.js'

export type ProviderProtocol = 'openai-chat' | 'anthropic-messages' | 'openai-responses'

export type ProviderProtocolInput = {
  kind?: string | null
  baseUrl?: string | null
}

/** Anthropic native hosts (and explicit Anthropic gateways under /anthropic). */
export const isAnthropicHost = (baseUrl: string | null | undefined): boolean =>
  Boolean(baseUrl && /api\.anthropic\.com|\/anthropic(\/|$)/i.test(baseUrl))

/**
 * v2.10 — hosts known to speak ONLY the Responses API (wire_api = "responses"
 * in Codex CLI terms). Verified live on 2026-12-17: jarvisai.to answers
 * GET /v1/models, rejects POST /v1/chat/completions with
 * "unsupported_endpoint" and requires stream:true on POST /v1/responses.
 */
export const isResponsesHost = (baseUrl: string | null | undefined): boolean => {
  if (!baseUrl) {
    return false
  }
  try {
    const host = new URL(baseUrl.includes('://') ? baseUrl : `https://${baseUrl}`).hostname.toLowerCase()
    return host === 'jarvisai.to' || host.endsWith('.jarvisai.to')
  } catch {
    return false
  }
}

/** The protocol the provider actually speaks on the wire. */
export const resolveProviderProtocol = (provider: ProviderProtocolInput): ProviderProtocol => {
  if (provider.kind === 'responses' || isResponsesHost(provider.baseUrl)) {
    return 'openai-responses'
  }
  return provider.kind === 'anthropic' || isAnthropicHost(provider.baseUrl)
    ? 'anthropic-messages'
    : 'openai-chat'
}

/** Canonical persisted kind for a provider, derived from its base URL + hint. */
export const providerKindFor = (baseUrl: string, hint?: string | null): ProviderKind => {
  const protocol = resolveProviderProtocol({ kind: hint, baseUrl })
  if (protocol === 'anthropic-messages') {
    return 'anthropic'
  }
  return protocol === 'openai-responses' ? 'responses' : 'openai'
}

/** Auth headers for the protocol. Never mixes x-api-key with Bearer. */
export const providerAuthHeaders = (
  protocol: ProviderProtocol,
  apiKey: string | null | undefined
): Record<string, string> => {
  const key = apiKey?.trim()
  if (!key) {
    return {}
  }
  return protocol === 'anthropic-messages'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${key}` }
}

/** Exact endpoint URL for a provider protocol (models list or chat). */
export const providerEndpoint = (
  baseUrl: string,
  protocol: ProviderProtocol,
  resource: 'models' | 'chat'
): string => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (protocol === 'anthropic-messages') {
    return resource === 'models' ? `${base}/models` : `${base}/messages`
  }
  if (protocol === 'openai-responses') {
    // The Responses API has no [DONE] marker and streams by default; chat
    // requests always ask for the event stream.
    return resource === 'models' ? `${base}/models` : `${base}/responses`
  }
  return resource === 'models' ? `${base}/models` : `${base}/chat/completions`
}
