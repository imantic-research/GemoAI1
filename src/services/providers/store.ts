import { create } from 'zustand'
import { createId } from '../../utils/id.js'
// v1.44.0：Intern AI 出厂退役 —— BUNDLED_OFFICIAL_KEY / 官方发现服务 / 内置快照
// 导入一并移除（OFFICIAL_PROVIDER_ID 常量仍用于丢弃旧本地记录）
import { useSettings } from '../settings.js'
// v1.40.0：Gemo Cloud 鉴权 —— 请求时从内存读取 Firebase ID token
import { currentToken } from '../auth/store.js'
import { listModels, providerProxyCall, verifyOpenAIKey, type ProviderProxyResult } from '../api/openai.js'
import { isImageModel, type ImageErrorKind } from '../api/imageGen.js'
import { ApiError } from '../api/client.js'
import type { DiscoveredModel, Provider, ProviderContext, ProviderKind } from './types.js'
import { invalidateModel, invalidateProvider } from './capabilityCache.js'
import { getValidEffort } from './capabilities.js'
// v1.20.1（用户规格 5）：MiMo Token Plan 区域契约 —— 区域保持校验（纯校验，不改写）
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
// v1.40.0：Gemo Cloud —— 内置的官方通道（同源 Worker /v1 代理 MiMo）。
// 鉴权不走本地 Key：getProviderContext 在请求时注入 Firebase ID token，
// 每用户每日 1,000,000 token 配额由 Worker 强制执行。
export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'

/** Gemo Cloud 同源基址：/v1（Worker 与 SPA 同一 origin —— 无 CORS、无 Key 泄露） */
export const GEMO_CLOUD_BASE_URL = '/v1'

const gemoCloudSnapshot = (): DiscoveredModel[] => [
  // v1.48.7（用户命令 «غير تسميه Gemo Max = Super Gemo and Gemo flash to Gemo
  // Free»）：canonical ids 改为 super-gemo / gemo-free —— OpenRouter 免费链
  // （worker models.ts 实测链）。旧持久 id gemo-max / gemo-flash 仍被 Worker
  // 别名路由到同一链，目录刷新后整体统一到新 id。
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
  // v1.48.0（用户命令 «موديل كلاود فلار @cf/mistralai/mistral-small-3.1-24b-instruct
  // يشتغل آخرين و يكون lite ضيفه معهم موحد»）: Gemo Lite —— 云家族第三档，跑在
  // Worker 内建 Workers AI 绑定上（同源 /v1/chat/completions 无感知转发），
  // 列表顺序最后（工作链末位）；/v1/models 同步返回，目录刷新不抹除。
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
  // v1.42.0：Gemo Cloud 内置图像模型 —— Cloudflare Workers AI 官方绑定
  // （@cf/black-forest-labs/flux-1-schnell / @cf/leonardo/phoenix-1.0，2026-12 实测编目），
  // 同源 /v1/images/generations 直出，无需用户任何图像 Key。
  // 图像路由（imageRouter provider-auto）据此把「画一张…」类请求落在这两个模型上。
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
    // v1.47.0（用户命令 «فقط ضهر انه Claude Gemo IA»）：内置通道的展示名 ——
    // Provider Center 与使用统计里统一呈现为 Claude Gemo IA。
    name: 'Claude Gemo IA',
    // 真实基址在 getProviderContext 解析（/v1 同源）——存储值仅作占位显示
    baseUrl: GEMO_CLOUD_BASE_URL,
    kind: 'openai',
    builtIn: true,
    // Key 来自 Firebase ID token（内存态），绝不落 localStorage
    apiKey: '',
    createdAt: 0,
    models: gemoCloudSnapshot(),
    // v1.40.0：内置快照即最终数据（Worker 同源 /models 可随时刷新覆盖）
    modelsFetchedAt: null,
    // v1.48.7：默认档随改名走 Super Gemo（旧持久值 gemo-max 由 Worker 别名兼容）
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
    // 与内置服务商合并：内置项保持 id 与 builtIn，用户改过的名称、Key、默认模型以本地为准；
    // 官方服务未发现过模型时补上内置快照
    // v1.1.0 修复：models 不是数组的损坏记录先归一成 []（normalizeModel 只护字段、
    // 不护数组本身）—— 旧实现在 `local.models.length` / `provider.models.map` 直接
    // TypeError，被外层 catch 捕获后整份记录返回 null → 全部自定义服务商静默丢弃。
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
      // v1.44.0：Gemo Cloud 的历史记录合并后补回图像模型（/models 刷新曾把
      // gemo-image / gemo-image-pro 整份抹掉 —— 画图「诚实告知」的根因）
      const mergedBase: Provider = { ...preset, ...local }
      if (preset.id === GEMO_CLOUD_PROVIDER_ID) {
        mergedBase.models = withCloudImageModels(Array.isArray(local?.models) ? local!.models : [])
        // v1.47.0：内置通道是受管品牌 —— 展示名永远由应用决定（旧记录里的
        // «Gemo Cloud» 等历史名被强制升级为当前品牌名 Claude Gemo IA）。
        mergedBase.name = preset.name
      }
      const merged = mergedBase
      // v1.1.0：损坏的 models 字段（非数组）归一成 [] —— 单条坏记录不再炸掉全部服务商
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
    // v1.44.0：Intern AI 出厂即退役 —— 旧本地记录一并丢弃（需要时用户从
    // 「添加服务商 → Custom」自行添加）；DeepSeek 历史记录同样移除
    byId.delete(OFFICIAL_PROVIDER_ID)
    byId.delete(DEEPSEEK_PROVIDER_ID)
    // 模型字段归一化：旧记录缺失的 modalities / streaming 等字段补默认值
    // v1.59.0：遗留 deepseek 协议已退役 —— 旧记录 kind='deepseek' 统一迁移为 openai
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
    // 存储不可用时只在内存中生效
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
// v1.40.0：gemo-cloud 是内置项 —— 老记录（v1.26 用户）里没有它，读取合并时补上
if (!initialProviders.some((item) => item.id === GEMO_CLOUD_PROVIDER_ID)) {
  const cloud = builtinProviders().find((item) => item.id === GEMO_CLOUD_PROVIDER_ID)!
  initialProviders.unshift(cloud)
}
// v1.1.0：读访问也走防御（硬化隐私模式下裸访问 localStorage 属性即抛错 ——
// 模块作用域抛错会把整个 providers 模块带崩，应用白屏）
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
  // v1.40.0：默认通道 = Gemo Cloud（登录即用，无需 Key 配置）
  return GEMO_CLOUD_PROVIDER_ID
})()

if (!readActiveId()) {
  try {
    localStorage.setItem(ACTIVE_KEY, initialActiveId)
  } catch {
    // 忽略存储失败
  }
}

export const useProviders = create<ProviderState>(() => ({
  providers: initialProviders,
  activeId: initialActiveId,
}))

const { getState, setState } = useProviders

// v1.19.0.1 Capability Intelligence：启动即对现有目录做一次元数据摄取 ——
// 内置快照 / 上次发现结果的图像模型立即成为 confirmed，无需等下一次刷新。
// （只 ingest builtIn + 已有记录；自定义服务商在目录刷新时摄取 —— 避免启动时
// 对每个服务商做多余的全量扫描；摄取是纯本地操作，无网络请求。）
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
    // 忽略存储失败
  }
  setState({ activeId: id })
  if (provider.models.length === 0 && provider.apiKey) {
    // v1.2.6：后台发现是尽力而为 —— listModels 内部已含错误，但 store 写入 /
    // 订阅者回调的意外拒绝不再外溢成 unhandled rejection。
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
  // v1.40.0：Gemo Cloud 通道 —— 基址固定同源 /v1；鉴权注入 Firebase ID token
  // （内存态，同步读取，不落盘）。其余服务商行为与历史版本完全一致。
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
  // v1.20.1（用户规格 5 · Xiaomi MiMo Token Plan 区域契约）：更新 baseUrl 时校验
  // Token Plan 区域未被意外改写 —— 区域唯一真源是用户配置的 baseUrl 本身。
  // 校验失败 → 拒绝保存并抛出精确错误（调用方展示），绝不静默替换用户所选区域，
  // 绝不混淆 Token Plan 凭据与按量付费凭据（Key 属于同一 baseUrl，一并拒绝）。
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
  // v1.19.0.1 Capability Intelligence：baseUrl 指向另一个后端 —— 旧后端的全部能力
  // 证据（回执/端点/元数据声明）对新后端没有意义，全部清除（缓存失效策略）。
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
  // v1.19.0.1 Capability Intelligence：服务商没了 → 其能力记录一并清除
  invalidateProviderCapabilities(id)
  invalidateProvider(id)
  if (getState().activeId === id) {
    // v1.47.0 根修：回落到真实存在的内置通道（旧代码回落 OFFICIAL_PROVIDER_ID ——
    // 该通道 v1.44.0 已退役，回落的 activeId 指向幽灵服务商，UI 读空）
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
  // v1.19.0.1 Capability Intelligence：目录刷新 = 元数据重新摄取（最强可用证据）
  // —— 新发现的图像模型无需改源码即成为 confirmed；目录移除的模型记录清除；
  // 非过期的服务端回执优先保留（实测观察 > 声明）。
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
      // 会话身份被 Worker 拒绝（auth_session）：如实上呈，绝不静默降级直连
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
  // v1.48.6 — 模型刷新同样走 Worker 代理（已登录时）：CORS 拦截的服务商
  // （Anthropic 等）在浏览器直连下永远拿不到 /models。Gemo Cloud 是 Worker
  // 本身，保持直连。代理不可用（未登录/Worker 不可达）时按原路径回落。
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
    // 失败时不覆盖旧目录（尽力而为 —— 内置快照已在场，图像模型不受影响）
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

// ---------- v1.0.7 Image Router：独立图像生成目标（服务商 + 模型 + 上下文） ----------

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
  // v1.19.0.1 Capability Intelligence：解析层拿到操作能力注册表快照 ——
  // 已知不兼容（回执/元数据）本地拒绝；自动挑选 confirmed 优先、excluded 绝不选用。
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
  // v1.20.1（用户规格 6 操作预检）：发送任何网络请求之前先做本地兼容性判定 ——
  // 结构化模态不兼容（MiMo TTS × 图像端点这类组合）→ 零网络请求 + 精确解释。
  // requestSent 如实标注 false（诊断口径：没有把请求发给服务商）。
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
  // v1.19.0.1：候选顺序本地复算（与 generateImage 完全一致）—— 失败诊断如实展示
  // 「探测过哪些端点」，无需改动 ApiError 契约。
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
    // v1.19.0.1 Capability Intelligence：真实成功 = 正面回执（supported · server-receipt）
    //—— 注册表学到「这个模型真的能生图」，之后的选择器/解析层用它做 confirmed 排序。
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
    // v1.19.0.1 Capability Intelligence：模型级真实拒绝 = 负面回执（unsupported ·
    // server-receipt）——「known-invalid requests are rejected locally」的依据。
    // 其余类别（no-endpoint / auth / quota / network…）不是模型能力证据，绝不录入。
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

// ---------- 模型收藏：每个服务商独立收藏，置顶展示 ----------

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
    // 存储不可用时只在内存中生效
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
      // 收藏清空时移除该键：重建对象避免动态删除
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

// ---------- 模型推理力度（Reasoning effort）：每个模型独立记忆 ----------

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
    // 存储不可用时只在内存中生效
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
