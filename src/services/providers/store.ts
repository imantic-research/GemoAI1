import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { currentToken } from '../auth/store.js'
import { listModels, providerProxyCall, verifyOpenAIKey, type ProviderProxyResult } from '../api/openai.js'
import { ApiError } from '../api/client.js'
import type { DiscoveredModel, Provider, ProviderContext, ProviderKind } from './types.js'
import { invalidateModel, invalidateProvider } from './capabilityCache.js'
import { getValidEffort, type EffortLevel } from '../reasoning/capabilities.js'
import { isChatCapableModel } from './modelModality.js'
import { initKeyVault, isVaultReady, setVaultKey, vaultKeyOf } from './keyVault.js'
import {
  ingestCatalogForProvider,
  invalidateProviderCapabilities,
  isChatModelProviderRejected,
  operationRegistrySnapshot,
} from './operationRegistry.js'

const PROVIDERS_KEY = 'chat-demo:providers'
const ACTIVE_KEY = 'chat-demo:active-provider'

export const OFFICIAL_PROVIDER_ID = 'official-intern-ai'
export const DEEPSEEK_PROVIDER_ID = 'deepseek'
export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'

export const GEMO_CLOUD_BASE_URL = '/v1'

/**
 * v2.9 (أمر «زيل من جذور تبع free gemo and lite and super gemo و غيرهم بي
 * Gemo-2.7») — نموذج مدمج واحد فقط: Gemo-2.7 على deepseek-v4.1-flash-1017.
 * موديلات الصور المدمجة أُزيلت مع ميزة التوليد كلياً.
 */
export const GEMO_MODEL_ID = 'gemo-2.7'

const gemoCloudSnapshot = (): DiscoveredModel[] => [
  {
    id: GEMO_MODEL_ID,
    name: 'Gemo-2.7',
    ownedBy: 'gemo',
    ready: true,
    contextLength: 1048576,
    maxOutputTokens: 32768,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    streaming: true,
    pricing: { prompt: null, cachedPrompt: null, completion: null },
    rateLimitPerMinute: null,
  },
]

const builtinProviders = (): Provider[] => [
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


const normalizeModel = (model: DiscoveredModel): DiscoveredModel => ({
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

const readProviders = (): Provider[] | null => {
  try {
    const raw = localStorage.getItem(PROVIDERS_KEY)
    if (!raw) {
      return null
    }
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return null
    }
    const locals = value.filter(
      (item): item is Provider =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Provider).id === 'string' &&
        typeof (item as Provider).baseUrl === 'string'
    )
    const byId = new Map(locals.map((item) => [item.id, item]))
    const builtins = builtinProviders().map((preset) => {
      const local = byId.get(preset.id)
      const mergedBase: Provider = { ...preset, ...local }
      if (preset.id === GEMO_CLOUD_PROVIDER_ID) {
        // v2.9 — قائمة المدمج من الكود دائماً: أي قائمة قديمة محلية
        // (gemo-free / super-gemo / gemo-image …) لا تعود تظهر إطلاقاً.
        mergedBase.models = gemoCloudSnapshot()
        mergedBase.name = preset.name
        if (
          !mergedBase.defaultModel ||
          !mergedBase.models.some((model) => model.id === mergedBase.defaultModel)
        ) {
          mergedBase.defaultModel = GEMO_MODEL_ID
        }
      }
      const merged = mergedBase
      if (!Array.isArray(merged.models)) {
        merged.models = []
      }
      return {
        ...merged,
        id: preset.id,
        baseUrl: local?.baseUrl ?? preset.baseUrl,
        builtIn: true,
      }
    })
    byId.delete(OFFICIAL_PROVIDER_ID)
    byId.delete(DEEPSEEK_PROVIDER_ID)
    // الجولة 8 — إصلاح تكرار المزود المدمج: بعد دمج النسخة المحلية في builtin
    // يجب حذف مفاتيح builtin من byId وإلا صار المزود المدمج يُرسَم مرتين
    // ([builtin, local]) كل إقلاع بعد أول جلسة محفوظة.
    for (const preset of builtinProviders()) {
      byId.delete(preset.id)
    }
    for (const provider of [...builtins, ...byId.values()]) {
      if ((provider as { kind?: string }).kind === 'deepseek') {
        (provider as { kind: string }).kind = 'openai'
      }
      provider.models = (Array.isArray(provider.models) ? provider.models : []).map(normalizeModel)
    }
    return [...builtins, ...byId.values()]
  } catch {
    return null
  }
}

const writeProviders = (providers: Provider[]) => {
  try {
    // Once the device vault is unlocked, API keys live only in memory + the
    // encrypted IndexedDB vault. localStorage receives the sanitized providers.
    const vaulted = isVaultReady()
    const persisted = vaulted
      ? providers.map((provider) => (provider.builtIn ? provider : { ...provider, apiKey: null }))
      : providers
    localStorage.setItem(PROVIDERS_KEY, JSON.stringify(persisted))
    if (vaulted) {
      for (const provider of providers) {
        if (!provider.builtIn) {
          void setVaultKey(provider.id, provider.apiKey ?? null)
        }
      }
    }
  } catch {
  }
}

const readActiveId = () => {
  try {
    return localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

type ProviderState = {
  providers: Provider[]
  activeId: string
}

const initialProviders = readProviders() ?? builtinProviders()
if (!initialProviders.some((item) => item.id === GEMO_CLOUD_PROVIDER_ID)) {
  const cloud = builtinProviders().find((item) => item.id === GEMO_CLOUD_PROVIDER_ID)!
  initialProviders.unshift(cloud)
}
const readRawProviders = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
if (typeof window !== 'undefined' && !readRawProviders(PROVIDERS_KEY)) {
  writeProviders(initialProviders)
}
const initialActiveId = (() => {
  const saved = readActiveId()
  if (saved && initialProviders.some((item) => item.id === saved)) {
    return saved
  }
  return GEMO_CLOUD_PROVIDER_ID
})()

if (!readActiveId()) {
  try {
    localStorage.setItem(ACTIVE_KEY, initialActiveId)
  } catch {
  }
}

export const useProviders = create<ProviderState>(() => ({
  providers: initialProviders,
  activeId: initialActiveId,
}))

const { getState, setState } = useProviders

for (const provider of initialProviders) {
  if (provider.models.length > 0) {
    ingestCatalogForProvider(provider.id, provider.models)
  }
}

const persist = () => writeProviders(getState().providers)

/**
 * Unlock the device vault at boot: decrypt stored provider keys into memory,
 * migrate legacy plaintext keys out of localStorage, then rewrite the
 * sanitized provider list. Safe to call when the vault is unavailable.
 */
export const hydrateProviderSecrets = async (): Promise<void> => {
  const { ready } = await initKeyVault()
  if (!ready) {
    return
  }
  const current = getState().providers
  for (const provider of current) {
    if (provider.builtIn) {
      continue
    }
    if (provider.apiKey) {
      await setVaultKey(provider.id, provider.apiKey)
    }
  }
  const providers = current.map((provider) => {
    if (provider.builtIn) {
      return provider
    }
    const key = provider.apiKey || vaultKeyOf(provider.id) || null
    return { ...provider, apiKey: key }
  })
  setState({ providers })
  persist()
}

const updateProvider = (id: string, update: (provider: Provider) => Provider) => {
  setState((state) => ({
    providers: state.providers.map((item) => (item.id === id ? update(item) : item)),
  }))
  persist()
}

export const setActiveProvider = (id: string) => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider) {
    return
  }
  try {
    localStorage.setItem(ACTIVE_KEY, id)
  } catch {
  }
  setState({ activeId: id })
  if (provider.models.length === 0 && provider.apiKey) {
    void refreshProviderModels(id).catch(() => {})
  }
}

export const getActiveProvider = (): Provider =>
  getState().providers.find((item) => item.id === getState().activeId) ??
  getState().providers[0] ??
  builtinProviders()[0]

export const cloudChannelActive = (): boolean =>
  getActiveProvider().id === GEMO_CLOUD_PROVIDER_ID

export const getProviderContext = (provider?: Provider): ProviderContext => {
  const target = provider ?? getActiveProvider()
  if (target.id === GEMO_CLOUD_PROVIDER_ID) {
    return {
      id: target.id,
      name: target.name,
      baseUrl: GEMO_CLOUD_BASE_URL,
      kind: 'openai',
      apiKey: currentToken(),
    }
  }
  const apiKey = target.apiKey ?? ''
  return {
    id: target.id,
    name: target.name,
    baseUrl: normalizeBaseUrl(target.baseUrl),
    kind: 'openai',
    apiKey,
  }
}

export const normalizeBaseUrl = (url: string) => {
  const trimmed = url.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return ''
  }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

export const addProvider = (input: {
  name: string
  baseUrl: string
  kind: ProviderKind
  apiKey: string | null
  models?: DiscoveredModel[]
  defaultModel?: string | null
}): Provider => {
  const models = input.models ?? []
  const provider: Provider = {
    id: createId(),
    name: input.name.trim() || input.baseUrl,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    kind: input.kind,
    builtIn: false,
    apiKey: input.apiKey?.trim() || null,
    createdAt: Date.now(),
    models,
    modelsFetchedAt: null,
    defaultModel: input.defaultModel ?? models[0]?.id ?? null,
  }
  setState((state) => ({ providers: [...state.providers, provider] }))
  persist()
  return provider
}

export const updateProviderInput = (
  id: string,
  input: { name: string; baseUrl: string; apiKey: string | null }
) => {
  const before = getState().providers.find((item) => item.id === id)
  updateProvider(id, (provider) => ({
    ...provider,
    name: input.name.trim() || provider.name,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    apiKey: input.apiKey?.trim() || null,
  }))
  if (before && before.baseUrl !== normalizeBaseUrl(input.baseUrl)) {
    invalidateProviderCapabilities(id)
    invalidateProvider(id)
  }
}

export const setProviderApiKey = (id: string, apiKey: string | null) => {
  updateProvider(id, (provider) => ({ ...provider, apiKey: apiKey?.trim() || null }))
}

export const removeProvider = (id: string) => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider || provider.builtIn) {
    return false
  }
  setState((state) => ({ providers: state.providers.filter((item) => item.id !== id) }))
  persist()
  void setVaultKey(id, null)
  invalidateProviderCapabilities(id)
  invalidateProvider(id)
  if (getState().activeId === id) {
    setActiveProvider(GEMO_CLOUD_PROVIDER_ID)
  }
  return true
}

export const setProviderModels = (id: string, models: DiscoveredModel[]) => {
  updateProvider(id, (provider) => {
    if (models.length === 0) {
      return provider
    }
    const finalModels = models
    return {
      ...provider,
      models: finalModels,
      modelsFetchedAt: Date.now(),
      defaultModel:
        provider.defaultModel && finalModels.some((model) => model.id === provider.defaultModel)
          ? provider.defaultModel
          : finalModels[0].id,
    }
  })
  if (models.length > 0) {
    ingestCatalogForProvider(id, models)
  }
}

export const setProviderDefaultModel = (id: string, modelId: string) => {
  const before = getState().providers.find((item) => item.id === id)?.defaultModel
  updateProvider(id, (provider) => ({ ...provider, defaultModel: modelId }))
  if (before && before !== modelId) {
    invalidateModel(id, before)
  }
}

export const verifyProvider = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<ApiError | null> => {
  if (context.id !== GEMO_CLOUD_PROVIDER_ID) {
    let proxied: ProviderProxyResult | null = null
    try {
      proxied = await providerProxyCall(context, 'verify', signal)
    } catch (error) {
      if (error instanceof ApiError) {
        return error
      }
      proxied = null
    }
    if (proxied) {
      if (proxied.ok) {
        return null
      }
      return new ApiError(
        proxied.status > 0 ? 'http' : 'network',
        proxied.message ?? 'provider test failed',
        proxied.status > 0 ? proxied.status : undefined
      )
    }
  }
  return verifyOpenAIKey(context, signal)
}

export const refreshProviderModels = async (id: string, signal?: AbortSignal) => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider) {
    return { models: [] as DiscoveredModel[], error: null }
  }
  const context = getProviderContext(provider)
  if (!context.apiKey) {
    return { models: [] as DiscoveredModel[], error: new Error('missing api key') }
  }
  if (id !== GEMO_CLOUD_PROVIDER_ID) {
    let proxied: ProviderProxyResult | null = null
    try {
      proxied = await providerProxyCall(context, 'models', signal)
    } catch (error) {
      if (error instanceof ApiError) {
        return { models: [] as DiscoveredModel[], error }
      }
      proxied = null
    }
    if (proxied) {
      if (proxied.ok && proxied.models) {
        setProviderModels(id, proxied.models)
        return { models: proxied.models, error: null }
      }
      return {
        models: [] as DiscoveredModel[],
        error: new ApiError(
          proxied.status > 0 ? 'http' : 'network',
          proxied.message ?? 'provider models refresh failed',
          proxied.status > 0 ? proxied.status : undefined
        ),
      }
    }
  }
  let result = await listModels(context, signal)
  if (result.error) {
  } else {
    setProviderModels(id, result.models)
  }
  return result
}

export const getActiveModelId = (): string => {
  const provider = getActiveProvider()
  const { now } = operationRegistrySnapshot()
  const chatUsable = (modelId: string): boolean => {
    const info = provider.models.find((model) => model.id === modelId)
    if (info && !isChatCapableModel(info)) {
      return false
    }
    return !isChatModelProviderRejected(provider.id, modelId, now)
  }
  if (provider.defaultModel && chatUsable(provider.defaultModel)) {
    return provider.defaultModel
  }
  return (
    provider.models.find((model) => chatUsable(model.id))?.id ?? provider.models[0]?.id ?? GEMO_MODEL_ID
  )
}

export const getActiveModelInfo = (modelId: string): DiscoveredModel | null =>
  getActiveProvider().models.find((model) => model.id === modelId) ?? null

export const getModelInfoIn = (provider: Provider | null | undefined, modelId: string): DiscoveredModel | null =>
  provider ? provider.models.find((model) => model.id === modelId) ?? null : null

type PinnedModelsState = {
  map: Record<string, string[]>
}

const PINNED_KEY = 'chat-demo:pinned-models'

const readPinned = (): Record<string, string[]> => {
  try {
    const raw = localStorage.getItem(PINNED_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const map: Record<string, string[]> = {}
    for (const [providerId, ids] of Object.entries(value)) {
      if (Array.isArray(ids)) {
        const valid = ids.filter((item): item is string => typeof item === 'string')
        if (valid.length > 0) {
          map[providerId] = valid
        }
      }
    }
    return map
  } catch {
    return {}
  }
}

const writePinned = (map: Record<string, string[]>) => {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(map))
  } catch {
  }
}

export const usePinnedModels = create<PinnedModelsState>(() => ({ map: readPinned() }))

export const togglePinnedModel = (providerId: string, modelId: string) => {
  usePinnedModels.setState((state) => {
    const current = state.map[providerId] ?? []
    const next = current.includes(modelId)
      ? current.filter((item) => item !== modelId)
      : [...current, modelId]
    const map = { ...state.map }
    let nextMap: Record<string, string[]>
    if (next.length > 0) {
      map[providerId] = next
      nextMap = map
    } else {
      const { [providerId]: _removed, ...rest } = map
      void _removed
      nextMap = rest
    }
    writePinned(nextMap)
    return { map: nextMap }
  })
}

export const isModelPinned = (providerId: string, modelId: string): boolean =>
  (usePinnedModels.getState().map[providerId] ?? []).includes(modelId)

export type ModelEffort = EffortLevel

type ModelEffortState = {
  map: Record<string, ModelEffort>
}

const EFFORT_KEY = 'chat-demo:model-efforts'

const effortId = (providerId: string, modelId: string) => `${providerId}::${modelId}`

const readEfforts = (): Record<string, ModelEffort> => {
  try {
    const raw = localStorage.getItem(EFFORT_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const map: Record<string, ModelEffort> = {}
    for (const [key, effort] of Object.entries(value)) {
      if (
        effort === 'minimal' ||
        effort === 'low' ||
        effort === 'medium' ||
        effort === 'high' ||
        effort === 'xhigh' ||
        effort === 'max'
      ) {
        map[key] = effort
      }
    }
    return map
  } catch {
    return {}
  }
}

const writeEfforts = (map: Record<string, ModelEffort>) => {
  try {
    localStorage.setItem(EFFORT_KEY, JSON.stringify(map))
  } catch {
  }
}

export const useModelEfforts = create<ModelEffortState>(() => ({ map: readEfforts() }))

export const setModelEffort = (
  providerId: string,
  modelId: string,
  effort: ModelEffort | undefined
) => {
  useModelEfforts.setState((state) => {
    const map = { ...state.map }
    const key = effortId(providerId, modelId)
    if (effort === undefined) {
      const { [key]: _removed, ...rest } = map
      void _removed
      writeEfforts(rest)
      return { map: rest }
    }
    map[key] = effort
    writeEfforts(map)
    return { map }
  })
}

export const getModelEffort = (providerId: string, modelId: string): ModelEffort | undefined =>
  useModelEfforts.getState().map[effortId(providerId, modelId)]

export const getActiveModelEffort = (): ModelEffort | undefined => {
  const provider = getActiveProvider()
  const modelId = getActiveModelId()
  const saved = getModelEffort(provider.id, modelId)
  if (saved === undefined) {
    return undefined
  }
  const model = provider.models.find((item) => item.id === modelId)
  return getValidEffort(provider.id, model ?? { id: modelId, outputModalities: [] }, saved)
}
