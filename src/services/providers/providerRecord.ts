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
  GEMO_DEFAULT_MODEL_ID,
  gemoCloudDiscoveredModels,
} from './core/registry.js'
import {
  normalizeProviderBaseUrl,
  providerKindFor,
} from './core/protocol.js'

export const normalizeBaseUrl = (url: string): string => normalizeProviderBaseUrl(url)

export const providerHost = (baseUrl: string): string => {
  const normalized = normalizeBaseUrl(baseUrl)
  if (!normalized) {
    return ''
  }
  try {
    return new URL(normalized).host || normalized
  } catch {
    return normalized
  }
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
    defaultModel: GEMO_DEFAULT_MODEL_ID,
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

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

export const normalizeProviderRecord = (provider: Provider): Provider => {
  const baseUrl = normalizeBaseUrl(provider.baseUrl)
  const isOpenRouter = baseUrl === OPENROUTER_BASE_URL
  const models = (Array.isArray(provider.models) ? provider.models : [])
    .map(normalizeDiscoveredModel)
    .filter((model) => isOpenRouter || !model.id.startsWith('openrouter/'))
  const name = provider.name === 'OpenRouter' && !isOpenRouter
    ? providerHost(baseUrl) || provider.name
    : provider.name
  const defaultModel = !isOpenRouter && provider.defaultModel?.startsWith('openrouter/')
    ? models[0]?.id ?? null
    : provider.defaultModel
  return {
    ...provider,
    name,
    baseUrl,
    kind: providerKindFor(baseUrl, provider.kind),
    models,
    defaultModel,
  }
}

export const dedupeProviders = (providers: Provider[], preferredId?: string | null): Provider[] => {
  const groups = new Map<string, Provider[]>()
  for (const provider of providers) {
    const key = normalizeBaseUrl(provider.baseUrl)
    const group = groups.get(key)
    if (group) {
      group.push(provider)
    } else {
      groups.set(key, [provider])
    }
  }
  return [...groups.values()].map((group) => {
    const canonical = group.find((item) => item.id === preferredId)
      ?? group.find((item) => item.builtIn)
      ?? group[0]!
    const models = new Map<string, DiscoveredModel>()
    for (const item of [canonical, ...group]) {
      for (const model of item.models) {
        if (!models.has(model.id)) {
          models.set(model.id, model)
        }
      }
    }
    const fallbackKey = group.find((item) => item.apiKey)?.apiKey
    const fallbackDefault = group.find((item) => item.defaultModel)?.defaultModel
    const fallbackFetch = group.find((item) => item.modelsFetchedAt)?.modelsFetchedAt
    return {
      ...canonical,
      apiKey: canonical.apiKey || fallbackKey || null,
      models: [...models.values()],
      defaultModel: canonical.defaultModel ?? fallbackDefault ?? null,
      modelsFetchedAt: canonical.modelsFetchedAt ?? fallbackFetch ?? null,
    }
  })
}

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
  const normalizedUrl = normalizeBaseUrl(provider.baseUrl)
  const kind = providerKindFor(normalizedUrl, provider.kind)
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: normalizedUrl,
    kind,
    apiKey: provider.apiKey ?? '',
  }
}

/** Canonical persisted kind for a base URL + optional saved hint. */
export const resolveProviderKind = (baseUrl: string, hint?: string | null) =>
  providerKindFor(baseUrl, hint)
