/**
 * Provider Core — protocol + authentication resolution.
 *
 * One place decides which wire protocol a provider speaks and which auth
 * headers it needs. Probes, model discovery, verification and helpers all use
 * these helpers instead of hard-coding `Authorization: Bearer` everywhere.
 */

import type { ProviderKind } from '../types.js'

export type ProviderProtocol = 'openai-chat' | 'anthropic-messages'

export type ProviderProtocolInput = {
  kind?: string | null
  baseUrl?: string | null
}

/** Anthropic native hosts (and explicit Anthropic gateways under /anthropic). */
export const isAnthropicHost = (baseUrl: string | null | undefined): boolean =>
  Boolean(baseUrl && /api\.anthropic\.com|\/anthropic(\/|$)/i.test(baseUrl))

/** The protocol the provider actually speaks on the wire. */
export const resolveProviderProtocol = (provider: ProviderProtocolInput): ProviderProtocol =>
  provider.kind === 'anthropic' || isAnthropicHost(provider.baseUrl)
    ? 'anthropic-messages'
    : 'openai-chat'

/** Canonical persisted kind for a provider, derived from its base URL + hint. */
export const providerKindFor = (baseUrl: string, hint?: string | null): ProviderKind =>
  resolveProviderProtocol({ kind: hint, baseUrl }) === 'anthropic-messages' ? 'anthropic' : 'openai'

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
  return resource === 'models' ? `${base}/models` : `${base}/chat/completions`
}
