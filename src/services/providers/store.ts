import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { useSettings } from '../settings.js'
import { currentToken } from '../auth/store.js'
import { listModels, providerProxyCall, verifyOpenAIKey, type ProviderProxyResult } from '../api/openai.js'
import { isImageModel, type ImageErrorKind } from '../api/imageGen.js'
import { ApiError } from '../api/client.js'
import type { DiscoveredModel, Provider, ProviderContext, ProviderKind } from './types.js'
import { invalidateModel, invalidateProvider } from './capabilityCache.js'
import { getValidEffort } from './capabilities.js'
import { isChatCapableModel, miMoTokenPlanRegionPreserved, recognizeMiMoTokenPlanRegion } from './modelModality.js'
import {
  resolveImageTarget,
  type ImageCapabilityEvidence,
  type ImageCapabilityStatus,
  type ImageOperation,
  type ImageResolutionLayer,
  type ImageResolutionReason,
} from './imageRouter.js'
import {
  imageSelectionClass,
  ingestCatalogForProvider,
  invalidateProviderCapabilities,
  isChatModelProviderRejected,
  operationRegistrySnapshot,
  recordImageGenerationOutcome,
} from './operationRegistry.js'

const PROVIDERS_KEY = 'chat-demo:providers'
const ACTIVE_KEY = 'chat-demo:active-provider'

export const OFFICIAL_PROVIDER_ID = 'official-intern-ai'
export const DEEPSEEK_PROVIDER_ID = 'deepseek'
export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'

export const GEMO_CLOUD_BASE_URL = '/v1'

const gemoCloudSnapshot = (): DiscoveredModel[] => [
  {
    id: 'super-gemo',
    name: 'Super Gemo',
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
  {
    id: 'gemo-free',
    name: 'Gemo Free',
    ownedBy: 'gemo',
    ready: true,
    contextLength: 1048576,
    maxOutputTokens: 16384,
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    streaming: true,
    pricing: { prompt: null, cachedPrompt: null, completion: null },
    rateLimitPerMinute: null,
  },
  {
    id: 'gemo-lite',
    name: 'Gemo Lite',
    ownedBy: 'gemo',
    ready: true,
    contextLength: 32768,
    maxOutputTokens: 8192,
    inputModalities: ['text'],
    outputModalities: ['text'],
    streaming: true,
    pricing: { prompt: null, cachedPrompt: null, completion: null },
    rateLimitPerMinute: null,
  },
  {
    id: 'gemo-image',
    name: 'Gemo Image',
    ownedBy: 'gemo',
    ready: true,
    contextLength: null,
    maxOutputTokens: null,
    inputModalities: ['text'],
    outputModalities: ['image'],
    streaming: false,
    pricing: { prompt: null, cachedPrompt: null, completion: null },
    rateLimitPerMinute: null,
  },
  {
    id: 'gemo-image-pro',
    name: 'Gemo Image Pro',
    ownedBy: 'gemo',
    ready: true,
    contextLength: null,
    maxOutputTokens: null,
    inputModalities: ['text'],
    outputModalities: ['image'],
    streaming: false,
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
    defaultModel: 'super-gemo',
  },
]

const withCloudImageModels = (models: DiscoveredModel[]): DiscoveredModel[] => {
  const missing = gemoCloudSnapshot().filter(
    (snapshotModel) =>
      snapshotModel.outputModalities.includes('image') &&
      !models.some((model) => model.id === snapshotModel.id)
  )
  return missing.length === 0 ? models : [...models, ...missing.map(normalizeModel)]
}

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
        mergedBase.models = withCloudImageModels(Array.isArray(local?.models) ? local!.models : [])
        mergedBase.name = preset.name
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
    localStorage.setItem(PROVIDERS_KEY, JSON.stringify(providers))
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
  if (before && !miMoTokenPlanRegionPreserved(before.baseUrl, input.baseUrl)) {
    const region = recognizeMiMoTokenPlanRegion(before.baseUrl)
    throw new Error(
      `MiMo Token Plan region mismatch: the provider is currently bound to the ${region?.label ?? ''} region (${before.baseUrl}). ` +
        `Changing the base URL to "${input.baseUrl}" would silently move inference and connection tests to a different region. ` +
        'Update the region explicitly (and re-verify the API key belongs to that region) instead of relying on an accidental edit.'
    )
  }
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
    const finalModels = id === GEMO_CLOUD_PROVIDER_ID ? withCloudImageModels(models) : models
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
    provider.models.find((model) => chatUsable(model.id))?.id ?? provider.models[0]?.id ?? 'glm-5.3'
  )
}

export const getActiveModelInfo = (modelId: string): DiscoveredModel | null =>
  getActiveProvider().models.find((model) => model.id === modelId) ?? null

export const getModelInfoIn = (provider: Provider | null | undefined, modelId: string): DiscoveredModel | null =>
  provider ? provider.models.find((model) => model.id === modelId) ?? null : null

export const findImageModelId = (provider?: Provider): string | null => {
  const target = provider ?? getActiveProvider()
  const { records, now } = operationRegistrySnapshot()
  const usable = target.models.filter(
    (model) => isImageModel(model) && imageSelectionClass(records, target.id, model.id, now) !== 'excluded'
  )
  return (
    usable.find((model) => imageSelectionClass(records, target.id, model.id, now) === 'confirmed')?.id ??
    usable[0]?.id ??
    null
  )
}

export type ImageGenTarget = {
  provider: Provider
  context: ProviderContext
  modelId: string
  source: 'explicit' | 'auto'
  resolution: {
    operation: ImageOperation
    layer: ImageResolutionLayer
    capability: ImageCapabilityEvidence
    capabilityStatus: ImageCapabilityStatus
  }
}

export type ImageGenResolution = {
  target: ImageGenTarget | null
  operation: ImageOperation
  layer: ImageResolutionLayer
  capability: ImageCapabilityEvidence
  capabilityStatus: ImageCapabilityStatus
  registryDetail?: string
  reason?: ImageResolutionReason
  incompatibility?: { explanation: string; recommendation?: string }
}

export type GetImageGenTargetOptions = {
  chatModelId?: string
  chatModelOutputModalities?: string[]
}

export const resolveImageGen = (options?: GetImageGenTargetOptions): ImageGenResolution => {
  const { imageProviderId, imageModelId } = useSettings.getState()
  const { providers, activeId } = getState()
  const activeProvider = providers.find((item) => item.id === activeId) ?? providers[0]
  const chatModelId = options?.chatModelId ?? activeProvider?.defaultModel ?? activeProvider?.models[0]?.id ?? ''
  const chatModelInfo = activeProvider
    ? getModelInfoIn(activeProvider, chatModelId)
    : null
  const resolved = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId,
    imageModelId,
    providers,
    activeProviderId: activeProvider?.id ?? '',
    activeModelId: chatModelId,
    activeModelOutputModalities:
      options?.chatModelOutputModalities ?? chatModelInfo?.outputModalities ?? [],
    registry: operationRegistrySnapshot(),
  })
  if (!resolved.target) {
    return {
      target: null,
      operation: resolved.operation,
      layer: resolved.layer,
      capability: resolved.capability,
      capabilityStatus: resolved.capabilityStatus,
      ...(resolved.registryDetail ? { registryDetail: resolved.registryDetail } : {}),
      ...(resolved.incompatibility ? { incompatibility: resolved.incompatibility } : {}),
      reason: resolved.reason,
    }
  }
  const provider = providers.find((item) => item.id === resolved.target!.providerId)
  if (!provider) {
    return { target: null, operation: resolved.operation, layer: 'none', capability: null, capabilityStatus: null, reason: 'explicit-provider-missing' }
  }
  return {
    operation: resolved.operation,
    layer: resolved.layer,
    capability: resolved.capability,
    capabilityStatus: resolved.capabilityStatus,
    target: {
      provider,
      context: getProviderContext(provider),
      modelId: resolved.target.modelId,
      source: resolved.target.source,
      resolution: {
        operation: resolved.operation,
        layer: resolved.layer,
        capability: resolved.capability,
        capabilityStatus: resolved.capabilityStatus,
      },
    },
  }
}

export const getImageGenTarget = (options?: GetImageGenTargetOptions): ImageGenTarget | null =>
  resolveImageGen(options).target

export type ImageTestDiagnostics = {
  operation: ImageOperation
  layer: ImageResolutionLayer
  capability: ImageCapabilityEvidence
  capabilityStatus: ImageCapabilityStatus
  requestSent: boolean
  providerId: string
  providerName: string
  modelId: string
  baseUrl: string
  endpoint: string | null
  attemptedEndpoints: string[]
  status?: number
}

export type ImageTestResult =
  | { ok: true; src: string; endpoint: string; diagnostics: ImageTestDiagnostics }
  | { ok: false; reason: ImageErrorKind; error: string; diagnostics: ImageTestDiagnostics }

const imageTestDiagnostics = (
  target: ImageGenTarget,
  attemptedEndpoints: string[]
): Pick<ImageTestDiagnostics, 'operation' | 'layer' | 'capability' | 'capabilityStatus' | 'requestSent' | 'providerId' | 'providerName' | 'modelId' | 'baseUrl' | 'attemptedEndpoints'> => ({
  operation: target.resolution.operation,
  layer: target.resolution.layer,
  capability: target.resolution.capability,
  capabilityStatus: target.resolution.capabilityStatus,
  requestSent: true,
  providerId: target.provider.id,
  providerName: target.provider.name,
  modelId: target.modelId,
  baseUrl: target.context.baseUrl,
  attemptedEndpoints,
})

export const testImageGeneration = async (
  target: ImageGenTarget,
  signal?: AbortSignal
): Promise<ImageTestResult> => {
  const { validateOperation } = await import('./modelModality.js')
  const preflight = validateOperation({
    operation: 'image.generation',
    protocol: target.context.kind,
    baseUrl: target.context.baseUrl,
    modelId: target.modelId,
    modelModalities: {
      inputModalities: target.provider.models.find((model) => model.id === target.modelId)?.inputModalities,
      outputModalities: target.provider.models.find((model) => model.id === target.modelId)?.outputModalities,
    },
  })
  if (!preflight.compatible) {
    return {
      ok: false,
      reason: 'model',
      error: preflight.explanation,
      diagnostics: {
        operation: target.resolution.operation,
        layer: target.resolution.layer,
        capability: target.resolution.capability,
        capabilityStatus: 'excluded',
        endpoint: null,
        requestSent: false,
        providerId: target.provider.id,
        providerName: target.provider.name,
        modelId: target.modelId,
        baseUrl: target.context.baseUrl,
        attemptedEndpoints: [],
      },
    }
  }
  const { generateImage, imageEndpointCandidates, cachedImageEndpoint, classifyImageError } = await import('../api/imageGen.js')
  const cached = cachedImageEndpoint(target.context.id, target.context.baseUrl)
  const candidates = imageEndpointCandidates(target.context.baseUrl, target.modelId)
  const attemptedEndpoints = [...new Set([cached, ...candidates].filter(Boolean) as string[])]
  const base = imageTestDiagnostics(target, attemptedEndpoints)
  try {
    const result = await generateImage(
      target.context,
      target.modelId,
      'A single small red circle centered on a plain white background, minimal compatibility test.',
      signal
    )
    recordImageGenerationOutcome(target.context.id, target.modelId, {
      ok: true,
      endpoint: result.endpoint,
    })
    return {
      ok: true,
      src: result.src,
      endpoint: result.endpoint ?? '',
      diagnostics: { ...base, endpoint: result.endpoint ?? attemptedEndpoints[0] ?? null },
    }
  } catch (error) {
    const info = classifyImageError(error)
    recordImageGenerationOutcome(target.context.id, target.modelId, {
      ok: false,
      kind: info.kind,
      detail: info.message,
    })
    const lastAttempted = attemptedEndpoints[attemptedEndpoints.length - 1] ?? null
    return {
      ok: false,
      reason: info.kind,
      error: info.message || info.kind,
      diagnostics: { ...base, endpoint: lastAttempted, status: info.status },
    }
  }
}

const ANIMATED_MODEL_RE = /(cogvideo|kling|wanx|wan2|video|t2v|i2v|anim|gif)/i

export const findAnimatedModelId = (provider?: Provider): string | null => {
  const target = provider ?? getActiveProvider()
  return target.models.find((model) => ANIMATED_MODEL_RE.test(model.id))?.id ?? null
}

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

export type ModelEffort = 'low' | 'medium' | 'high' | 'minimal'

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
      if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'minimal') {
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
