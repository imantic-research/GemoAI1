import { isImageModel, type ImageOperation } from '../api/imageGen.js'
import {
  effectiveOperationRecord,
  imageSelectionClass,
  type OperationRegistryState,
} from './operationRegistry.js'
// v1.20.1（用户规格 2/3/6）：结构化模态分类 —— MiMo TTS / ASR / embedding 等
// 其它模态家族的模型在结构上就与图像生成不兼容（文档级事实，不是「未验证」）。
import { imageModalityClass, validateOperation } from './modelModality.js'

/**
 * v1.19.0.1 — Image Router 根因修复：唯一的图像目标解析层（纯函数，Node 可测）。
 *
 * 修复前（实测故障：「选择的是 Image Model，实际请求却打到了聊天模型」）：
 *   stream.ts 有两条互相独立的图像路由 —— 1) 激活聊天模型被元数据/正则判定为
 *   图像模型时，直接拿聊天服务商 + 聊天模型发 /images/generations（完全绕过
 *   用户显式配置的 Image Provider / Image Model）；2) 只有 1) 不命中时才读
 *   getImageGenTarget()。两条路径还会混用快照上下文与活体激活服务商。
 *   上游聚合网关（fireworks_ai/accounts/fireworks/routers/…）于是收到
 *   「聊天模型 + 图像端点」的组合，报「supports /chat/completions and
 *   /responses, but not /images/generations」。
 *
 * 修复后的解析契约（单一真源，显式操作类型贯穿）：
 *   0. 操作类型显式传入（chat.completion / image.generation / image.edit）——
 *      图像解析器只接受 image.generation；其它操作如实拒绝（unsupported operation）。
 *   1. 显式 Image Provider + 显式 Image Model → 逐字采用（用户权威，不二次猜疑；
 *      选错时由服务商给出真实错误 + 诊断面板展示所用目标）。
 *      v1.19.0.1 Capability Intelligence 追加（规格 7「Do not repeatedly send
 *      known-invalid requests」）：注册表里有该模型「服务商实测拒绝 image.generation」
 *      的非过期回执 → 本地拒绝、一个网络请求都不发；未验证（无证据）→ 仍然逐字采用
 *      （用户权威）。元数据声明（明示 text-only）不拦截显式选择 —— 目录错标正是本次
 *      缺陷的源头，元数据只约束自动层，绝不把用户的显式选择逼进死路。
 *      v1.19.0.1（规格 I「does not silently switch models」）：显式模型已不在该
 *      服务商目录里 → 如实拒绝（explicit-model-missing），绝不静默换成该服务商
 *      的另一个自动挑中的模型。
 *   2. 显式 Image Provider + 未选模型 → 仅在该服务商内部自动挑选图像模型；
 *      该服务商挑不出 → 如实拒绝（explicit-provider-no-image-model）——
 *      绝不静默改用聊天服务商的模型（旧行为的第二个静默替换源）。
 *      自动挑选按注册表分类排序：confirmed（元数据/回执证实）优先，unverified
 *      兜底，excluded（回执/元数据排除）绝不自动选用。
 *   3. 显式服务商已被删除 → 如实拒绝（explicit-provider-missing），不静默换家。
 *   4. 无显式配置：激活聊天模型本身具备图像输出（注册表确认为 confirmed）→
 *      用聊天服务商 + 聊天模型（真实图像聊天模型的既有行为保留）；被回执/元数据
 *      排除的聊天模型绝不进入这层 —— id 特征匹配不再是自动选用的证据。
 *   5. 无显式配置：聊天服务商注册表里第一个「未被排除」的图像模型（confirmed
 *      优先于 unverified；id-only 候选仅作 unverified 兜底，绝不冒充 confirmed）。
 *   6. 都没有 → null（调用方诚实告知，绝不用 SVG 顶替真图）。
 *
 * 铁律（需求 2/3 + Capability Intelligence 规格）：
 *   - 显式图像配置永远赢过聊天模型 —— 聊天模型永远不会覆写用户选定的图像模型；
 *   - 不因「图像服务商与聊天服务商相同」就把聊天模型当图像模型用；
 *   - 视觉输入（inputModalities 含 image）≠ 图像生成（outputModalities 含 image）；
 *   - 已知不兼容（回执/元数据）在本地拒绝，不拿真实付费请求当能力探针；
 *   - 未知能力 ≠ 已知兼容 —— unverified 候选只用一次真实请求说话，且绝不冒充已验证。
 */

/** 显式操作类型：定义在 api/imageGen.ts（适配器层单一真源），此处复用 */
export type { ImageOperation } from '../api/imageGen.js'

/** 解析层（诊断可见：运行时用的目标到底来自哪一层） */
export type ImageResolutionLayer =
  | 'explicit-model'
  | 'explicit-provider'
  | 'chat-model'
  | 'provider-auto'
  | 'none'

/** 能力依据：user-selected = 用户逐字指定；metadata = 注册表元数据；server-receipt = 服务商真实响应；id-pattern = id 特征（仅提示，永远不是确认） */
export type ImageCapabilityEvidence = 'user-selected' | 'metadata' | 'server-receipt' | 'id-pattern' | null

/** 选择器口径的能力分类（与 operationRegistry.imageSelectionClass 同一真源） */
export type ImageCapabilityStatus = 'confirmed' | 'unverified' | 'excluded' | null

export type ImageResolutionReason =
  | 'operation-unsupported'
  | 'explicit-provider-missing'
  | 'explicit-provider-no-image-model'
  | 'no-image-model'
  | 'explicit-model-unsupported'
  | 'explicit-model-missing'
  | 'no-verified-image-model'
  | 'model-modality-incompatible'

/** 解析出的目标（与服务商记录解耦的最小引用；store 层补全 Provider 与请求上下文） */
export type ImageTargetRef = {
  providerId: string
  providerName: string
  modelId: string
  source: 'explicit' | 'auto'
}

export type ImageResolution = {
  operation: ImageOperation
  layer: ImageResolutionLayer
  target: ImageTargetRef | null
  capability: ImageCapabilityEvidence
  /** v1.19.0.1 Capability Intelligence：选择器口径的能力分类（confirmed/unverified/excluded） */
  capabilityStatus: ImageCapabilityStatus
  /** 注册表给出的拒绝细节（服务商真实报错摘录 / 元数据声明）—— 诊断展示用 */
  registryDetail?: string
  reason?: ImageResolutionReason
  /** v1.20.1：操作预检的完整解释（模型模态不兼容时的精确事实 + 建议） */
  incompatibility?: { explanation: string; recommendation?: string }
}

/** 解析输入：最小结构（测试可传纯对象；Provider 记录只需这几个字段） */
export type ImageResolverProvider = {
  id: string
  name: string
  models: { id: string; outputModalities?: string[]; inputModalities?: string[] }[]
}

/** 能力注册表快照（纯数据；now 显式传入 —— 纯函数无时钟依赖） */
export type OperationRegistrySnapshot = {
  records: OperationRegistryState
  now: number
}

export type ResolveImageTargetInput = {
  operation: ImageOperation
  /** 用户显式配置（Settings → Providers → Image Model）；null = 跟随聊天服务商 */
  imageProviderId: string | null
  imageModelId: string | null
  providers: ImageResolverProvider[]
  /** 当前激活（聊天）服务商 id 与模型 id —— 仅用于第 4/5 层 */
  activeProviderId: string
  activeModelId: string
  /** 激活聊天模型的输出模态（注册表元数据；可能陈旧 —— 第 4 层如实采用并标注依据） */
  activeModelOutputModalities?: string[]
  /** v1.19.0.1 Capability Intelligence：操作能力注册表快照（缺省 = 全部 unverified —— 无证据不拒绝也不确认） */
  registry?: OperationRegistrySnapshot
}

const metadataEvidence = (model: { id: string; outputModalities?: string[] }): ImageCapabilityEvidence => {
  if ((model.outputModalities ?? []).includes('image')) {
    return 'metadata'
  }
  // isImageModel 为真但元数据没说 image —— 只能来自 id 特征正则
  return 'id-pattern'
}

/** 注册表口径的单模型图像能力分类（无注册表 = unverified：无证据，绝不确认） */
const classOf = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  modelId: string
): 'confirmed' | 'unverified' | 'excluded' =>
  registry
    ? imageSelectionClass(registry.records, providerId, modelId, registry.now)
    : 'unverified'

/** 注册表里该模型的 image.generation 记录（诊断细节用） */
const recordOf = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  modelId: string
) =>
  registry
    ? effectiveOperationRecord(registry.records, providerId, modelId, 'image.generation', registry.now)
    : null

/**
 * 服务商内部的自动图像候选（第 2/5 层共用）：先 confirmed，再 unverified；
 * excluded 永不自动选用（已知的坏候选不是候选）。
 * v1.20.1：结构化模态不兼容的模型（MiMo TTS / ASR / embedding / 视频家族 ——
 * 文档级事实）从自动候选中剔除 —— 自动层绝不把语音模型推给图像端点。
 */
const autoImageCandidates = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  models: { id: string; outputModalities?: string[] }[]
): { model: { id: string; outputModalities?: string[] }; evidence: ImageCapabilityEvidence; status: 'confirmed' | 'unverified' }[] => {
  // v1.50.0（用户实测 «مفيش موديل لتوليد الصور شغال» 根修 · 元数据谎报容忍）：
  // id 签名命中图像模型时，metadata-only 的 unsupported 不再是硬排除（代理
  // 目录把 flux/dall-e 标成 ['text'] 的谎报曾让自动层全线哑火）—— 只有
  // server-receipt（真实端点实测拒绝）保持排除。先试后证据化，自愈闭环。
  const usable = models.filter((model) => {
    if (!isImageModel(model) || imageModalityClass(model) === 'incompatible') {
      return false
    }
    const record = recordOf(registry, providerId, model.id)
    if (!record || record.status === 'supported') {
      return true
    }
    return record.evidence !== 'server-receipt'
  })
  const confirmed = usable.filter((model) => classOf(registry, providerId, model.id) === 'confirmed')
  const unverified = usable.filter((model) => classOf(registry, providerId, model.id) === 'unverified')
  const evidenceOf = (model: { id: string; outputModalities?: string[] }): ImageCapabilityEvidence => {
    const record = recordOf(registry, providerId, model.id)
    if (record?.status === 'supported' && record.evidence === 'server-receipt') {
      return 'server-receipt'
    }
    return metadataEvidence(model)
  }
  return [
    ...confirmed.map((model) => ({ model, evidence: evidenceOf(model), status: 'confirmed' as const })),
    ...unverified.map((model) => ({ model, evidence: evidenceOf(model), status: 'unverified' as const })),
  ]
}

const excludedImageCount = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  models: { id: string; outputModalities?: string[] }[]
): number =>
  models.filter((model) => isImageModel(model) && classOf(registry, providerId, model.id) === 'excluded').length

/**
 * 图像目标的唯一解析入口（纯函数）。
 * 每一层返回时都携带 layer + capability + capabilityStatus —— UI 与诊断面板据此
 * 展示「显示的即所用」，并区分「已验证 / 未验证 / 已排除」。
 */
export const resolveImageTarget = (input: ResolveImageTargetInput): ImageResolution => {
  const { operation, imageProviderId, imageModelId, providers, activeProviderId, activeModelId, activeModelOutputModalities, registry } = input
  // 0. 操作类型门：图像解析器只服务 image.generation；其余操作如实拒绝
  if (operation !== 'image.generation') {
    return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'operation-unsupported' }
  }

  // 1-3. 显式图像配置：服务商有效范围内解决，绝不跨服务商静默回退
  if (imageProviderId) {
    const provider = providers.find((item) => item.id === imageProviderId)
    if (!provider) {
      // 服务商已被删除：如实拒绝（不静默改用聊天服务商 —— 需求 3）
      return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'explicit-provider-missing' }
    }
    // 1a. 显式模型逐字采用（用户权威）—— 但注册表有「服务商实测拒绝」的非过期回执时
    // 本地拒绝（规格 7：known-invalid requests 不许反复撞墙）。注意：仅「实测回执」
    // 拒绝显式选择 —— 元数据声明（明示 text-only）可能说谎（聚合商目录经常错标图像
    // 模型，这正是本缺陷的源头），所以元数据排除只约束自动层，绝不把用户的显式选择
    // 逼进死路；此时照常逐字采用，但 capabilityStatus 如实标注 excluded（注册表分类）
    // + 依据 user-selected（用户权威覆盖），由服务商真实响应说话。
    if (imageModelId) {
      if (!provider.models.some((model) => model.id === imageModelId)) {
        // 规格I：显式选定的模型已不可用 → 如实拒绝，绝不静默换成别的模型
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: null,
          reason: 'explicit-model-missing',
        }
      }
      // v1.20.1（用户规格 3/6 操作预检）：结构化模态不兼容的显式选择 → 本地拒绝，
      // 一个网络请求都不发（MiMo TTS × /images/generations 这类组合绝不再撞墙）。
      // 这是「已知无效」的文档级事实 —— 与注册表回执拒绝同一层级的本地防线。
      const selectedModel = provider.models.find((model) => model.id === imageModelId)
      const preflight = validateOperation({
        operation,
        protocol: 'openai',
        baseUrl: '',
        modelId: imageModelId,
        modelModalities: selectedModel
          ? { inputModalities: selectedModel.inputModalities, outputModalities: selectedModel.outputModalities }
          : undefined,
      })
      // 只拦截「模态冲突」这一类预检失败 —— baseUrl 为空导致的端点推导失败在这里
      // 不判定（解析层没有真实 baseUrl；store 层补全后由 validateOperation 的完整
      // 调用与适配器端点探测如实处理）。
      if (preflight.reason === 'model-modality-incompatible') {
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: 'excluded',
          reason: 'model-modality-incompatible',
          incompatibility: { explanation: preflight.explanation, recommendation: preflight.recommendation },
        }
      }
      const record = recordOf(registry, provider.id, imageModelId)
      const receiptRejected = record?.status === 'unsupported' && record.evidence === 'server-receipt'
      if (receiptRejected) {
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: 'excluded',
          registryDetail: record?.detail,
          reason: 'explicit-model-unsupported',
        }
      }
      const status = classOf(registry, provider.id, imageModelId)
      const capability: ImageCapabilityEvidence =
        record?.status === 'supported' && record.evidence === 'server-receipt' ? 'server-receipt' : 'user-selected'
      return {
        operation,
        layer: 'explicit-model',
        target: { providerId: provider.id, providerName: provider.name, modelId: imageModelId, source: 'explicit' },
        capability,
        capabilityStatus: status === 'confirmed' ? 'confirmed' : status === 'excluded' ? 'excluded' : 'unverified',
      }
    }
    // 1b. 显式服务商内部自动挑选（仅图像模型；confirmed 优先，excluded 绝不自动选用）
    const candidates = autoImageCandidates(registry, provider.id, provider.models)
    if (candidates.length > 0) {
      const picked = candidates[0]
      return {
        operation,
        layer: 'explicit-provider',
        target: { providerId: provider.id, providerName: provider.name, modelId: picked.model.id, source: 'explicit' },
        capability: picked.evidence,
        capabilityStatus: picked.status,
      }
    }
    // 该服务商挑不出图像模型 → 如实拒绝（旧行为：静默落到聊天服务商 —— 根因之一）
    return {
      operation,
      layer: 'none',
      target: null,
      capability: null,
      capabilityStatus: null,
      reason: excludedImageCount(registry, provider.id, provider.models) > 0 ? 'no-verified-image-model' : 'explicit-provider-no-image-model',
    }
  }

  // 4. 无显式配置：激活聊天模型本身具备图像输出（且未被注册表排除）→ 它就是图像模型
  //（真实图像聊天模型的既有行为保留；id 特征匹配的聊天模型只有在注册表确认为
  //  confirmed 时才走这层 —— 纯 id 猜测不再自动劫持图像路由）。
  //  v1.20.1：结构化模态不兼容（TTS/ASR/embedding 家族）的聊天模型绝不进入这层。
  const chatModel = { id: activeModelId, outputModalities: activeModelOutputModalities }
  if (
    activeModelId &&
    isImageModel(chatModel) &&
    imageModalityClass(chatModel) !== 'incompatible' &&
    classOf(registry, activeProviderId, activeModelId) !== 'excluded'
  ) {
    const status = classOf(registry, activeProviderId, activeModelId)
    const record = recordOf(registry, activeProviderId, activeModelId)
    return {
      operation,
      layer: 'chat-model',
      target: {
        providerId: activeProviderId,
        providerName: providers.find((item) => item.id === activeProviderId)?.name ?? activeProviderId,
        modelId: activeModelId,
        source: 'auto',
      },
      capability: record?.status === 'supported' && record.evidence === 'server-receipt' ? 'server-receipt' : metadataEvidence(chatModel),
      capabilityStatus: status === 'confirmed' ? 'confirmed' : 'unverified',
    }
  }

  // 5. 自动发现：聊天服务商注册表里第一个「未被排除」的图像模型（confirmed 优先）
  // v1.50.0（根修）：扫描全部已配置服务商（激活的优先）—— 旧实现只看激活服务商，
  // 用户在另一个 provider（如 worker 代理）里配好的图像模型永远不被发现。
  const orderedProviders = [
    ...providers.filter((item) => item.id === activeProviderId),
    ...providers.filter((item) => item.id !== activeProviderId),
  ]
  for (const candidateProvider of orderedProviders) {
    const candidates = autoImageCandidates(registry, candidateProvider.id, candidateProvider.models)
    if (candidates.length > 0) {
      const picked = candidates[0]
      return {
        operation,
        layer: 'provider-auto',
        target: {
          providerId: candidateProvider.id,
          providerName: candidateProvider.name,
          modelId: picked.model.id,
          source: 'auto',
        },
        capability: picked.evidence,
        capabilityStatus: picked.status,
      }
    }
  }
  if (activeProviderId && orderedProviders.length > 0) {
    const active = orderedProviders.find((item) => item.id === activeProviderId)
    if (active && excludedImageCount(registry, active.id, active.models) > 0) {
      return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'no-verified-image-model' }
    }
  }

  // 6. 诚实拒绝：没有任何图像模型（调用方注入诚实告知，绝不拿 SVG 顶替）
  return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'no-image-model' }
}
