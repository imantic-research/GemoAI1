import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { currentToken } from '../auth/store.js'
import { listModels, providerProxyCall, verifyOpenAIKey, type ProviderProxyResult } from '../api/openai.js'
import { ApiError } from '../api/client.js'
import type { DiscoveredModel, Provider, ProviderContext, ProviderKind } from './types.js'
import { invalidateModel, invalidateProvider } from './capabilityCache.js'
import { isChatCapableModel } from './modelModality.js'
import { initKeyVault, isVaultReady, setVaultKey, vaultKeyOf } from './keyVault.js'
import {
  ingestCatalogForProvider,
  invalidateProviderCapabilities,
  isChatModelProviderRejected,
  operationRegistrySnapshot,
} from './operationRegistry.js'
import {
  GEMO_CLOUD_PROVIDER_ID,
  GEMO_DEFAULT_MODEL_ID,
  LEGACY_MODEL_RENAMES,
  LEGACY_PROVIDER_IDS,
} from './core/registry.js'
import { providerKindFor } from './core/protocol.js'
import { resolveSavedModelEffort, type ModelEffort } from './providerPreferences.js'
import { LEGACY_PROVIDER_KEYS, PROVIDER_KEYS, readStorageWithLegacy } from './storageKeys.js'
import {
  builtinProviders,
  gemoCloudSnapshot,
  dedupeProviders,
  normalizeBaseUrl,
  normalizeProviderRecord,
  providerContextFor,
} from './providerRecord.js'

export { GEMO_CLOUD_BASE_URL, GEMO_CLOUD_PROVIDER_ID, GEMO_DEFAULT_MODEL_ID } from './core/registry.js'
export { normalizeBaseUrl } from './providerRecord.js'
export {
  getModelEffort,
  isModelEnabled,
  isModelPinned,
  setModelEffort,
  setModelsEnabledBatch,
  toggleModelEnabled,
  togglePinnedModel,
  useDisabledModels,
  useModelEfforts,
  usePinnedModels,
  type ModelEffort,
} from './providerPreferences.js'

/**
 * v2.9 — Zustand slice = UI state (provider list + active id) only.
 *
 * Provider records come from `providerRecord.ts`; protocol/capability/
 * diagnostics logic lives in `core/*` and `capabilityRegistry.ts` and never
 * reads this store. Preferences (pinned models, efforts) live in
 * `providerPreferences.ts`.
 */

const readProviders = (): Provider[] | null => {
  try {
    const raw = readStorageWithLegacy(PROVIDER_KEYS.providers, LEGACY_PROVIDER_KEYS.providers)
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
        // v3.0 — قائمة النماذج المدمجة من الكود دائماً (ثلاثة نماذج حية)،
        // ومعرف النموذج المحفوظ القديم (gemo-2.7 وأخواتها) يُعاد توجيهه
        // إلى مكافئه الجديد حتى لا تفقد أي جلسة نموذجها المختار.
        mergedBase.models = gemoCloudSnapshot()
        mergedBase.name = preset.name
        if (mergedBase.defaultModel) {
          mergedBase.defaultModel = LEGACY_MODEL_RENAMES[mergedBase.defaultModel] ?? mergedBase.defaultModel
        }
        if (
          !mergedBase.defaultModel ||
          !mergedBase.models.some((model) => model.id === mergedBase.defaultModel)
        ) {
          mergedBase.defaultModel = GEMO_DEFAULT_MODEL_ID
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
    for (const legacyId of LEGACY_PROVIDER_IDS) {
      byId.delete(legacyId)
    }
    // الجولة 8 — إصلاح تكرار المزود المدمج: بعد دمج النسخة المحلية في builtin
    // يجب حذف مفاتيح builtin من byId وإلا صار المزود المدمج يُرسَم مرتين
    // ([builtin, local]) كل إقلاع بعد أول جلسة محفوظة.
    for (const preset of builtinProviders()) {
      byId.delete(preset.id)
    }
    const preferredId = readStorageWithLegacy(PROVIDER_KEYS.activeProvider, LEGACY_PROVIDER_KEYS.activeProvider)
    return dedupeProviders(
      [...builtins, ...byId.values()].map(normalizeProviderRecord),
      preferredId,
    )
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
    localStorage.setItem(PROVIDER_KEYS.providers, JSON.stringify(persisted))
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

const readActiveId = () => readStorageWithLegacy(PROVIDER_KEYS.activeProvider, LEGACY_PROVIDER_KEYS.activeProvider)

type ProviderState = {
  providers: Provider[]
  activeId: string
}

const initialProviders = readProviders() ?? builtinProviders()
if (!initialProviders.some((item) => item.id === GEMO_CLOUD_PROVIDER_ID)) {
  const cloud = builtinProviders().find((item) => item.id === GEMO_CLOUD_PROVIDER_ID)!
  initialProviders.unshift(cloud)
}
if (
  typeof window !== 'undefined' &&
  !readStorageWithLegacy(PROVIDER_KEYS.providers, LEGACY_PROVIDER_KEYS.providers)
) {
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
    localStorage.setItem(PROVIDER_KEYS.activeProvider, initialActiveId)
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

const isLocalProviderUrl = (baseUrl: string): boolean => {
  try {
    const host = new URL(normalizeBaseUrl(baseUrl)).hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local')
    )
  } catch {
    return false
  }
}

export const setActiveProvider = (id: string) => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider) {
    return
  }
  try {
    localStorage.setItem(PROVIDER_KEYS.activeProvider, id)
  } catch {
  }
  setState({ activeId: id })
  if (provider.models.length === 0 && (provider.apiKey || isLocalProviderUrl(provider.baseUrl))) {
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
  return providerContextFor(target, currentToken())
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
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  const existing = getState().providers.find((item) => normalizeBaseUrl(item.baseUrl) === baseUrl)
  if (existing) {
    return existing
  }
  const provider: Provider = {
    id: createId(),
    name: input.name.trim() || input.baseUrl,
    baseUrl,
    kind: providerKindFor(baseUrl, input.kind),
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
  input: { name: string; baseUrl: string; apiKey: string | null; kind?: ProviderKind }
) => {
  const before = getState().providers.find((item) => item.id === id)
  const normalizedBaseUrl = normalizeBaseUrl(input.baseUrl)
  const clash = getState().providers.find(
    (item) => item.id !== id && normalizeBaseUrl(item.baseUrl) === normalizedBaseUrl,
  )
  if (clash) {
    throw new Error(`Endpoint already added as ${clash.name}`)
  }
  const nextKind = providerKindFor(normalizedBaseUrl, input.kind ?? before?.kind)
  updateProvider(id, (provider) => ({
    ...provider,
    name: input.name.trim() || provider.name,
    baseUrl: normalizedBaseUrl,
    kind: input.kind !== undefined ? providerKindFor(normalizedBaseUrl, input.kind) : providerKindFor(normalizedBaseUrl, provider.kind),
    apiKey: input.apiKey?.trim() || null,
  }))
  if (before && (before.baseUrl !== normalizedBaseUrl || before.kind !== nextKind)) {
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

export const addCustomModel = (id: string, model: DiscoveredModel): boolean => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider) return false
  const cleanId = model.id.trim()
  if (!cleanId) return false
  if (provider.models.some((item) => item.id === cleanId)) return false
  updateProvider(id, (current) => ({
    ...current,
    models: [...current.models, { ...model, id: cleanId, name: model.name.trim() || cleanId }],
    defaultModel: current.defaultModel ?? cleanId,
  }))
  return true
}

export const removeCustomModel = (id: string, modelId: string): boolean => {
  const provider = getState().providers.find((item) => item.id === id)
  if (!provider) return false
  if (!provider.models.some((item) => item.id === modelId)) return false
  updateProvider(id, (current) => {
    const nextModels = current.models.filter((item) => item.id !== modelId)
    const nextDefault =
      current.defaultModel === modelId ? nextModels[0]?.id ?? null : current.defaultModel
    return { ...current, models: nextModels, defaultModel: nextDefault }
  })
  invalidateModel(id, modelId)
  return true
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
  const isLocal = isLocalProviderUrl(context.baseUrl)
  if (!context.apiKey && !isLocal) {
    return { models: [] as DiscoveredModel[], error: new Error('missing api key') }
  }
  if (id !== GEMO_CLOUD_PROVIDER_ID && !isLocal) {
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
    provider.models.find((model) => chatUsable(model.id))?.id ?? provider.models[0]?.id ?? GEMO_DEFAULT_MODEL_ID
  )
}

export const getActiveModelInfo = (modelId: string): DiscoveredModel | null =>
  getActiveProvider().models.find((model) => model.id === modelId) ?? null

export const getModelInfoIn = (provider: Provider | null | undefined, modelId: string): DiscoveredModel | null =>
  provider ? provider.models.find((model) => model.id === modelId) ?? null : null

export const getActiveModelEffort = (): ModelEffort | undefined => {
  const provider = getActiveProvider()
  const modelId = getActiveModelId()
  const model = provider.models.find((item) => item.id === modelId)
  return resolveSavedModelEffort(provider.id, model, modelId)
}
