/**
 * Provider Core — provider record helpers (no framework, no Zustand).
 *
 * Pure functions that turn persisted records into canonical providers and
 * request contexts. The Zustand store only keeps UI state and calls these.
 */

import type { DiscoveredModel, Provider, ProviderContext } from './types.js'
import {
  GEMO_CLOUD_BASE_URL,
  GEMO_CLOUD_PROVIDER_ID,
  GEMO_MODEL_ID,
  gemoCloudDiscoveredModels,
} from './core/registry.js'
import { providerKindFor, resolveProviderProtocol } from './core/protocol.js'

export const normalizeBaseUrl = (url: string): string => {
  const trimmed = url.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return ''
  }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

export const gemoCloudSnapshot = (): DiscoveredModel[] =>
  gemoCloudDiscoveredModels() as DiscoveredModel[]

export const builtinProviders = (): Provider[] => [
  {
    id: GEMO_CLOUD_PROVIDER_ID,
    // P0.1 — اسم محايد بلا أي علامة مزوّد خارجي (كان "Claude Gemo IA")
    name: 'Gemo Cloud',
    baseUrl: GEMO_CLOUD_BASE_URL,
    kind: 'openai',
    builtIn: true,
    apiKey: '',
    createdAt: 0,
    models: gemoCloudSnapshot(),
    modelsFetchedAt: null,
    defaultModel: GEMO_MODEL_ID,
  },
]

export const normalizeDiscoveredModel = (model: DiscoveredModel): DiscoveredModel => ({
  ...model,
  inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities : ['text'],
  outputModalities: Array.isArray(model.outputModalities) ? model.outputModalities : ['text'],
  ready: model.ready ?? true,
  streaming: model.streaming ?? true,
  pricing: model.pricing ?? { prompt: null, cachedPrompt: null, completion: null },
  contextLength: model.contextLength ?? null,
  maxOutputTokens: model.maxOutputTokens ?? null,
  rateLimitPerMinute: model.rateLimitPerMinute ?? null,
})

/** Build the request context for a provider record (pure, token passed in). */
export const providerContextFor = (provider: Provider, cloudToken: string | null): ProviderContext => {
  if (provider.id === GEMO_CLOUD_PROVIDER_ID) {
    return {
      id: provider.id,
      name: provider.name,
      baseUrl: GEMO_CLOUD_BASE_URL,
      kind: 'openai',
      apiKey: cloudToken ?? '',
    }
  }
  const kind = resolveProviderProtocol(provider) === 'anthropic-messages' ? 'anthropic' : 'openai'
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: normalizeBaseUrl(provider.baseUrl),
    kind,
    apiKey: provider.apiKey ?? '',
  }
}

/** Canonical persisted kind for a base URL + optional saved hint. */
export const resolveProviderKind = (baseUrl: string, hint?: string | null) =>
  providerKindFor(baseUrl, hint)
