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

/**
 * 服务商注册表：多服务商配置与激活切换，存 localStorage。
 * 内置「官方发现服务」开箱即用；用户可自行添加任意 OpenAI 兼容端点。
 */

const PROVIDERS_KEY = 'chat-demo:providers'
const ACTIVE_KEY = 'chat-demo:active-provider'

export const OFFICIAL_PROVIDER_ID = 'official-intern-ai'
export const DEEPSEEK_PROVIDER_ID = 'deepseek'
export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'

/** Gemo Cloud 同源基址：/v1（Worker 与 SPA 同一 origin —— 无 CORS、无 Key 泄露） */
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

/** 内置服务商（v1.44.0 用户命令 «زيله ليش تضهر هذه Intern AI…يضهر فقط لما ضيفه من add provider»）：
 *  只保留 Gemo Cloud 一个内置项 —— Intern AI 从出厂列表移除；
 *  读取旧记录时同样被丢弃（readProviders 的 byId.delete），需要时用户可在
 *  「添加服务商 → Custom」自行填端点添加。 */
const builtinProviders = (): Provider[] => [
  {
    id: GEMO_CLOUD_PROVIDER_ID,
    name: 'Claude Gemo IA',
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

/**
 * v1.44.0 图像模型根治（客户端护栏）：Gemo Cloud 的图像模型（gemo-image /
 * gemo-image-pro）在任何目录写入后都必须在场 —— 旧缺陷：/models 刷新返回
 * 只有聊天模型的列表时整份覆盖，图像模型被抹掉，画图请求从此永远「诚实告知」。
 * Worker 端已同步把图像模型放进 /v1/models（双保险），此护栏兜底旧缓存。
 */
const withCloudImageModels = (models: DiscoveredModel[]): DiscoveredModel[] => {
  const missing = gemoCloudSnapshot().filter(
    (snapshotModel) =>
      snapshotModel.outputModalities.includes('image') &&
      !models.some((model) => model.id === snapshotModel.id)
  )
  return missing.length === 0 ? models : [...models, ...missing.map(normalizeModel)]
}

/** 读取时归一化模型记录：旧版本本地存储可能缺 modalities / pricing 等字段（防 TypeError） */
const normalizeModel = (model: DiscoveredModel): DiscoveredModel => ({
  ...model,
  inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities : ['text'],
  outputModalities: Array.isArray(model.outputModalities) ? model.outputModalities : ['text'],
  ready: model.ready ?? true,
  streaming: model.streaming ?? true,
  pricing: model.pricing ?? { prompt: null, cachedPrompt: null, completion: null }, // v1.1.0：补齐 ModelPricing 必填的 cachedPrompt（旧 fallback 缺字段）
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

/** 激活服务商：无模型列表时静默发现一次，结果走通知中心 */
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

/** 当前激活的服务商；注册表异常时回退到官方服务 */
export const getActiveProvider = (): Provider =>
  getState().providers.find((item) => item.id === getState().activeId) ??
  getState().providers[0] ??
  builtinProviders()[0]

/**
 * v1.57.3（发送/录音闸门的唯一真相）：只有 Gemo Cloud 通道需要登录 ——
 * 它的 apiKey 就是 Firebase ID token（未登录恒为空，请求注定失败）。
 * BYOK 服务商（用户自带 Key）登出即可用 —— 旧实现把闸门套在所有通道上，
 * 自定义通道的未登录用户按发送只会被打开登录窗（发送按钮看似失灵）。
 * 登录需求随通道而变，这一个函数是唯一判定点（ChatInput 发送/录音、
 * send.ts 排队 flusher 共用），绝不散落三处各自猜测。
 */
export const cloudChannelActive = (): boolean =>
  getActiveProvider().id === GEMO_CLOUD_PROVIDER_ID

/**
 * 请求上下文：DeepSeek 服务取 settings.apiKey，其余取各自记录的 Key。
 * 供聊天、验证、测试等调用方统一使用。
 */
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

/** 补全 Base URL：去掉结尾斜杠；无协议时补 https:// */
export const normalizeBaseUrl = (url: string) => {
  const trimmed = url.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return ''
  }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

/**
 * 新增自定义服务商（OpenAI 兼容）；保存后不自动激活，由用户在列表里切换。
 * v1.10.0：支持服务商目录预设 —— models 带目录快照（开箱即用的模型列表），
 * defaultModel 指向快照第一项；保存 Key 后刷新会用 /models 实时数据替换。
 */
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

/** 只更新 Key（输入框校验通过后保存） */
export const setProviderApiKey = (id: string, apiKey: string | null) => {
  updateProvider(id, (provider) => ({ ...provider, apiKey: apiKey?.trim() || null }))
}

/** 删除自定义服务商；删除激活项时回到官方服务 */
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

/** 记录模型列表；空列表视为失败，不清空旧数据。
 *  v1.44.0：Gemo Cloud 写入时强制并回内置图像模型（gemo-image / gemo-image-pro）——
 *  /models 刷新的列表即使没有它们也绝不抹掉（图像路由自动层的唯一支柱）。 */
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

/** 设置默认模型 */
export const setProviderDefaultModel = (id: string, modelId: string) => {
  const before = getState().providers.find((item) => item.id === id)?.defaultModel
  updateProvider(id, (provider) => ({ ...provider, defaultModel: modelId }))
  if (before && before !== modelId) {
    invalidateModel(id, before)
  }
}

/**
 * 校验服务商 Key：GET /models，通过即认为可用。
 * 返回 null 表示成功，否则返回错误。
 * v1.48.6（«Network Error. Please check your network status» 的根修）：实测
 * api.anthropic.com 对一切 CORS 预检直接 403 —— 浏览器直连的 Test 从未离开页面，
 * 服务商明明在线、Key 明明有效，却一律报「网络错误」。已登录时改为先把测试
 * 交给 Worker 服务端执行（同源 /v1/provider-test，无 CORS，结论如实返回），
 * 直连仅作为未登录时的回落。Gemo Cloud 本身就是 Worker，永远直连。
 */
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

/**
 * 拉取服务商的模型列表（OpenAI 兼容协议的 /models）。
 * 官方发现服务的 /models 预检（OPTIONS）目前返回 405，浏览器直连会失败；
 * 失败时按序回退：开发代理 -> 内置模型快照，保证开箱即用。
 */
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

/** 当前默认模型 id：defaultModel 缺失（或不是可对话模型 —— v1.22.0 生产实测：
 *  旧版本把 mimo-v2.5-asr 持久化成默认模型导致每个请求都打到 ASR）时取第一个可对话模型；
 *  v1.22.0：被服务商 400 真实拒绝过的模型（如 MiMo 目录里的 pro-ultraspeed）同样回落。 */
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

/** 按模型 id 取元数据（定价、上下文长度等）；未发现过为 null */
export const getActiveModelInfo = (modelId: string): DiscoveredModel | null =>
  getActiveProvider().models.find((model) => model.id === modelId) ?? null

/** v1.6.0（根修 M10）：指定服务商记录里的模型信息 —— 回退轮的窗口 / 预算判定
 *  必须查回退服务商自己的注册表；旧实现回退后仍读激活服务商的窗口
 * （200K 预算 vs 回退模型 32K 窗口 → trail 无界增长 → 中途 400）。 */
export const getModelInfoIn = (provider: Provider | null | undefined, modelId: string): DiscoveredModel | null =>
  provider ? provider.models.find((model) => model.id === modelId) ?? null : null

/**
 * 服务商列表里第一个图像生成模型 id（v1.19.0.1 Capability Intelligence 版）：
 * 注册表确认为 confirmed 的模型优先（元数据/回执证实），其次未验证候选；
 * 被回执/元数据排除的模型绝不自动选用。无则 null（调用方诚实告知）。
 */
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
  /** 发 /images/generations 时实际使用的请求上下文（独立服务商时与聊天服务商无关） */
  context: ProviderContext
  modelId: string
  /** explicit：用户在 Image Model 设置里手动指定；auto：从聊天服务商自动发现 */
  source: 'explicit' | 'auto'
  /** v1.19.0.1：解析出处（哪一层决定 + 依据 + 能力分类）—— UI 与诊断据此保证「显示即所用」 */
  resolution: {
    operation: ImageOperation
    layer: ImageResolutionLayer
    capability: ImageCapabilityEvidence
    capabilityStatus: ImageCapabilityStatus
  }
}

/** v1.19.0.1：带完整解析出处的结果（target 为 null 时 reason 说明精确原因） */
export type ImageGenResolution = {
  target: ImageGenTarget | null
  operation: ImageOperation
  layer: ImageResolutionLayer
  capability: ImageCapabilityEvidence
  /** v1.19.0.1 Capability Intelligence：选择器口径的能力分类 */
  capabilityStatus: ImageCapabilityStatus
  /** 注册表拒绝细节（服务商真实报错摘录 / 元数据声明）—— 诊断展示用 */
  registryDetail?: string
  reason?: ImageResolutionReason
  /** v1.20.1：操作预检的解释（模型模态不兼容时的精确事实 + 建议） */
  incompatibility?: { explanation: string; recommendation?: string }
}

export type GetImageGenTargetOptions = {
  /** v1.19.0.1：参与「聊天模型层」判定的模型 id（流式路径传请求快照的聊天模型，
   *  不传则用当前激活模型 —— 保证快照优先，不混用活体状态） */
  chatModelId?: string
  /** 该聊天模型的输出模态（注册表元数据；可能陈旧 —— 只影响第 4 层判定） */
  chatModelOutputModalities?: string[]
}

/**
 * 图像生成目标的唯一解析入口（v1.19.0.1 根因修复：单一权威解析层）。
 * 分层契约见 imageRouter.ts —— 显式 Image Provider/Model 永远赢过聊天模型；
 * 显式服务商挑不出图像模型时如实拒绝（绝不静默改用聊天服务商）；
 * 聊天模型只有在「无显式配置 + 自身真具备图像输出」时才参与图像路由。
 * 旧的三层行为（显式 → 聊天服务商自动发现 → null）全部保留，只是不再静默换家。
 */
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

/** 兼容入口（tools.ts / 设置页 / 流式路径共用）：只要目标，不要出处细节 */
export const getImageGenTarget = (options?: GetImageGenTargetOptions): ImageGenTarget | null =>
  resolveImageGen(options).target

/** 真实兼容性验证（v1.0.8 分类版；v1.19.0.1 诊断增强）：发一次极小的真实生成请求，
 *  端点按 imageGen 的候选推导顺序探测。返回图即兼容（并缓存实测端点）；
 *  失败时给出面向用户的原因分类 + 完整诊断（实际使用的服务商 / 模型 / 端点 /
 *  操作类型 / 服务商响应 —— 绝不含 API Key）。 */
export type ImageTestDiagnostics = {
  operation: ImageOperation
  /** 解析层：本次测试的目标到底来自哪一层（显式模型 / 显式服务商内自动 / 聊天模型 / 自动发现） */
  layer: ImageResolutionLayer
  capability: ImageCapabilityEvidence
  /** v1.19.0.1 Capability Intelligence：选择器口径的能力分类（confirmed/unverified/excluded） */
  capabilityStatus: ImageCapabilityStatus
  /** v1.19.0.1：本次测试是否真的把请求发给了服务商（诊断口径：「请求已发送」） */
  requestSent: boolean
  providerId: string
  providerName: string
  modelId: string
  /** 服务商 Base URL（诊断安全：永远不含 Key） */
  baseUrl: string
  /** 成功时 = 实测命中的端点；失败时 = 最后一次探测的端点（或 null） */
  endpoint: string | null
  /** 端点候选探测顺序（失败诊断用；与服务商记录一致） */
  attemptedEndpoints: string[]
  /** 服务商 HTTP 状态（失败时） */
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

/** 动画 / 视频生成模型 id 特征（v9.6.4 GIF 工具：优先这类模型出动图） */
const ANIMATED_MODEL_RE = /(cogvideo|kling|wanx|wan2|video|t2v|i2v|anim|gif)/i

/** v9.6.4：找一个动画 / 视频模型（GIF 模式优先；没有则回退普通图像模型） */
export const findAnimatedModelId = (provider?: Provider): string | null => {
  const target = provider ?? getActiveProvider()
  return target.models.find((model) => ANIMATED_MODEL_RE.test(model.id))?.id ?? null
}


/** 收藏注册表：providerId -> 已收藏的模型 id 列表 */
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

/** 收藏 / 取消收藏某个模型；未知模型 id 忽略 */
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

/** 设置某模型的推理力度；undefined 恢复自动 */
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

/** 当前激活模型的推理力度（请求时附带；模型不支持或档位已失效时返回 undefined） */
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
