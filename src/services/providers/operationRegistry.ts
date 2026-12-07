import { create } from 'zustand'
import type { DiscoveredModel } from './types.js'
// v1.50.0（图像路由根修）：id 签名判定 —— 目录谎报 text-only 的图像模型不再被
// 一刀切成 excluded（IMAGE_MODEL_RE 与运行时同一实现，无逻辑漂移）
import { isImageModel } from '../api/imageGen.js'

/**
 * Operation Capability Registry（v1.19.0.1 · Dynamic Provider & Model Capability
 * Intelligence）：操作级能力注册表 —— 每个「服务商 × 模型 × 操作」一条标准化
 * 能力记录，证据分层、可过期、可失效，绝不凭模型名/服务商名推断能力。
 *
 * 三态真相（与 capabilityRegistry.ts 同一契约）：
 *   'supported'   : 有证据证明能力存在（服务商元数据 / 真实服务端响应）；
 *   'unsupported' : 有证据证明能力不存在（服务商明示的输出模态 / 真实拒绝回执）；
 *   'unknown'     : 无任何证据 —— 永远不升级为 supported（名字匹配 ≠ 证据）。
 *
 * 证据等级（强 → 弱）：
 *   'server-receipt' : 真实服务端响应（成功生成 / 明确拒绝）—— 实测观察，最强；
 *   'metadata'       : 服务商 /models 明示的字段（outputModalities 非空时的声明）；
 *   （id 正则特征不进注册表 —— 它不是证据，只是排序提示，永远归 unverified。）
 *
 * 缓存与失效（规格 6）：
 *   - server-receipt 带 TTL（RECEIPT_TTL_MS），过期后如实回落 unknown（宁可重试，
 *     绝不把过期证据当现行事实）；
 *   - metadata 跟随目录刷新：每次 setProviderModels 重新摄取，目录变更即更新；
 *   - 模型从目录消失 → 记录清除（陈旧条目不残留）；
 *   - 服务商 baseUrl 变更 / 删除 → 该服务商全部记录清除（证据属于旧后端）；
 *   - 冲突规则：非过期的 server-receipt 永不被 metadata 覆盖（实测观察 > 声明）。
 *
 * 铁律：
 *   - 缓存条目绝不把 unknown 变成 confirmed（无证据 = 无确认）；
 *   - 账户级错误（401/403/402/429）绝不是能力证据（调用方不录入）；
 *   - 端点级失败（no-endpoint）是服务商级事实，不污染单个模型记录（调用方不录入）。
 */

/**
 * v1.20.1（用户规格 1）：操作全集扩展 —— 图像之外，语音合成 / 语音识别 / 向量嵌入
 * 进入同一权威注册表（禁止第二套能力逻辑）。旧记录（只有图像键）完全兼容。
 */
export type OperationId =
  | 'chat.completion'
  | 'image.generation'
  | 'image.edit'
  | 'speech.synthesis'
  | 'speech.recognition'
  | 'embeddings'

export type OperationStatus = 'supported' | 'unsupported' | 'unknown'

/** 能力证据来源（'none' 仅用于显式标 unknown 的占位记录，正常不落盘） */
export type OperationEvidence = 'server-receipt' | 'metadata' | 'none'

/** 单个「服务商 × 模型 × 操作」的能力记录 */
export type OperationRecord = {
  status: OperationStatus
  evidence: OperationEvidence
  /** supported 的 server-receipt：实测命中的端点（生成成功时回填） */
  endpoint?: string
  /** unsupported 的 server-receipt：服务商真实报错摘录（调用方负责不含 Key） */
  detail?: string
  verifiedAt: number
  /** 过期时间戳；0 = metadata 类（跟随目录刷新，无独立 TTL） */
  expiresAt: number
}

/** 一个「服务商 × 模型」的全部操作记录 */
export type ModelOperationRecord = {
  providerId: string
  modelId: string
  operations: Partial<Record<OperationId, OperationRecord>>
  updatedAt: number
}

/** 注册表状态：key = `${providerId}::${modelId}` */
export type OperationRegistryState = Record<string, ModelOperationRecord>

/** server-receipt 的存活时间（真实观察会过期 —— 服务商可能改了支持面） */
export const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const operationRecordKey = (providerId: string, modelId: string): string =>
  `${providerId}::${modelId}`

// ---------- 纯函数核心（Node 可测：全部输入输出显式，无全局副作用） ----------

/** 过期判定：expiresAt > 0 且已过期的记录不再代表现行事实 */
const isRecordExpired = (record: OperationRecord, now: number): boolean =>
  record.expiresAt > 0 && record.expiresAt <= now

const setOperationRecord = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  record: OperationRecord | null,
  now: number
): OperationRegistryState => {
  const key = operationRecordKey(providerId, modelId)
  const existing = state[key]
  const operations: Partial<Record<OperationId, OperationRecord>> = { ...existing?.operations }
  if (record === null) {
    delete operations[operation]
    if (Object.keys(operations).length === 0) {
      if (!existing) {
        return state
      }
      const { [key]: _removed, ...rest } = state
      return rest
    }
  } else {
    operations[operation] = record
  }
  return {
    ...state,
    [key]: {
      providerId,
      modelId,
      operations,
      updatedAt: now,
    },
  }
}

/**
 * 读取「现行有效」的操作记录：不存在或已过期 → null（= unknown，诚实回退）。
 * 过期的记录留在盘上仅供诊断展示（"上次实测是 X，已于 Y 过期"），不参与判定。
 */
export const effectiveOperationRecord = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  now: number
): OperationRecord | null => {
  const record = state[operationRecordKey(providerId, modelId)]?.operations[operation]
  if (!record || isRecordExpired(record, now)) {
    return null
  }
  return record
}

/**
 * 目录元数据摄取（规格 2：最强可用证据 = 服务商能力元数据 / 模型 API）。
 * 每次模型目录刷新（setProviderModels）调用：
 *   1. 目录里消失的模型 → 记录清除（陈旧条目失效）；
 *   2. outputModalities 非空且含 image → image.generation supported（evidence: metadata）；
 *   3. outputModalities 非空且不含 image → 明示只输出文本 → unsupported（evidence: metadata）；
 *      （模态列表为空 = 服务商没给元数据 = unknown，绝不据此断言）
 *   4. 非过期的 server-receipt 永不被 metadata 覆盖（实测观察 > 声明）。
 * 输入模态（vision input）与输出模态（image generation）完全独立 —— 规格铁律：
 * 能看图 ≠ 能生图。
 */
export const ingestCatalogMetadata = (
  state: OperationRegistryState,
  providerId: string,
  models: DiscoveredModel[],
  now: number
): OperationRegistryState => {
  let next = state
  // 1) 目录消失的模型 → 记录清除
  const presentKeys = new Set(models.map((model) => operationRecordKey(providerId, model.id)))
  for (const key of Object.keys(next)) {
    if (key.startsWith(`${providerId}::`) && !presentKeys.has(key)) {
      const { [key]: _stale, ...rest } = next
      next = rest
    }
  }
  // 2/3) 元数据摄取（非空模态才声明；server-receipt 优先保留）
  for (const model of models) {
    const modalities = model.outputModalities ?? []
    const inputModalities = model.inputModalities ?? []
    if (modalities.length === 0 && inputModalities.length === 0) {
      continue // 无元数据 → unknown：绝不写记录
    }
    // 图像生成：非空输出模态才声明（空 = 服务商没给输出元数据 → unknown）
    if (modalities.length > 0) {
      const existing = effectiveOperationRecord(next, providerId, model.id, 'image.generation', now)
      if (existing?.evidence !== 'server-receipt') {
        // 实测观察 > 声明（在 receipt 未过期期间）
        // v1.50.0（用户实测 «مفيش موديل لتوليد الصور شغال» 根修 · 代理 /models 谎报）：
        // 目录声明 text-only 但 id 签名命中图像模型（IMAGE_MODEL_RE）→ 视为
        // 「元数据不可信」，绝不下写 unsupported —— 旧逻辑把 worker 代理目录里
        // 被标成 ['text'] 的 flux/dall-e/gpt-image 一刀切成 excluded，图像路由
        // 全线哑火。这里：清掉旧的 metadata-unsupported 记录（升级回 unknown，
        // 自动层允许尝试），真实 server-receipt（实测拒绝）仍永不被覆盖。
        if (!modalities.includes('image') && isImageModel({ id: model.id, outputModalities: modalities })) {
          next = setOperationRecord(next, providerId, model.id, 'image.generation', null, now)
        } else {
          const declared = modalities.includes('image')
            ? { status: 'supported' as const }
            : { status: 'unsupported' as const }
          next = setOperationRecord(
            next,
            providerId,
            model.id,
            'image.generation',
            {
              ...declared,
              evidence: 'metadata',
              verifiedAt: now,
              expiresAt: 0, // 跟随目录刷新，无独立 TTL
            },
            now
          )
        }
      }
    }
    // v1.20.1：语音/向量操作的元数据摄取（同一证据分层：非空模态才声明，
    // server-receipt 永不被 metadata 覆盖；能听 ≠ 能说 —— 输入/输出独立判定）
    next = ingestModalityOperation(next, providerId, model.id, 'speech.synthesis', modalities, 'audio', now)
    next = ingestModalityOperation(next, providerId, model.id, 'speech.recognition', inputModalities, 'audio', now)
    next = ingestModalityOperation(next, providerId, model.id, 'embeddings', modalities, 'embedding', now)
  }
  return next
}

/**
 * v1.20.1：单操作的模态元数据摄取（image.generation 摄取逻辑的泛化形态）。
 * modalities 非空且含 target → supported；非空且不含 → unsupported；空 → 不写
 * （unknown）。非过期 server-receipt 永不被覆盖。
 */
const ingestModalityOperation = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  modalities: string[],
  target: string,
  now: number
): OperationRegistryState => {
  if (modalities.length === 0) {
    return state
  }
  const existing = effectiveOperationRecord(state, providerId, modelId, operation, now)
  if (existing?.evidence === 'server-receipt') {
    return state
  }
  const declared = modalities.includes(target)
    ? { status: 'supported' as const }
    : { status: 'unsupported' as const }
  return setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      ...declared,
      evidence: 'metadata',
      verifiedAt: now,
      expiresAt: 0,
    },
    now
  )
}

/**
 * 正面回执：真实生成成功 → supported（evidence: server-receipt，带 TTL + 端点）。
 * 这是把「试出来的能力」变成「注册表事实」的唯一合法入口之一。
 */
export const recordOperationPositive = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  endpoint: string | undefined,
  now: number
): OperationRegistryState =>
  setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      status: 'supported',
      evidence: 'server-receipt',
      ...(endpoint ? { endpoint } : {}),
      verifiedAt: now,
      expiresAt: now + RECEIPT_TTL_MS,
    },
    now
  )

/**
 * 负面回执：服务商对「该模型 + 该操作」的真实拒绝 → unsupported。
 * 调用方必须先分类（classifyImageError kind === 'model'）—— 账户错误 / 端点缺失 /
 * 配额问题不是模型能力证据，绝不录入。
 */
export const recordOperationNegative = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  detail: string | undefined,
  now: number
): OperationRegistryState =>
  setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      status: 'unsupported',
      evidence: 'server-receipt',
      ...(detail ? { detail: detail.slice(0, 200) } : {}),
      verifiedAt: now,
      expiresAt: now + RECEIPT_TTL_MS,
    },
    now
  )

/** 服务商删除 → 全部记录清除 */
export const purgeProviderRecords = (
  state: OperationRegistryState,
  providerId: string
): OperationRegistryState => {
  const prefix = `${providerId}::`
  const next: OperationRegistryState = {}
  let changed = false
  for (const [key, record] of Object.entries(state)) {
    if (key.startsWith(prefix)) {
      changed = true
      continue
    }
    next[key] = record
  }
  return changed ? next : state
}

/**
 * 图像模型选择器分类（规格 4：选择器按已解析能力过滤 —— 确认 / 未验证 / 排除）：
 *   'confirmed' : 注册表有非过期 supported 记录（metadata 或 server-receipt）；
 *   'excluded'  : 注册表有非过期 unsupported 记录（明示文本输出 / 服务商实测拒绝）；
 *   'unverified': 其余一切 —— 包括 id 特征匹配与完全未知。名字永远不等于确认。
 */
export type ImageSelectionClass = 'confirmed' | 'unverified' | 'excluded'

export const imageSelectionClass = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  now: number
): ImageSelectionClass => {
  const record = effectiveOperationRecord(state, providerId, modelId, 'image.generation', now)
  if (!record) {
    return 'unverified'
  }
  return record.status === 'supported' ? 'confirmed' : 'excluded'
}

// ---------- 持久化 + zustand（UI 订阅回执变化） ----------

const STORAGE_KEY = 'chat-demo:operation-capabilities'

const loadStoredState = (): OperationRegistryState => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as OperationRegistryState
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const persistState = (records: OperationRegistryState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

type OperationCapabilityStore = {
  records: OperationRegistryState
}

export const useOperationCapabilities = create<OperationCapabilityStore>(() => ({
  records: loadStoredState(),
}))

/** 当前注册表快照（解析层输入 —— 显式时间戳，杜绝同帧内 now 漂移） */
export const operationRegistrySnapshot = (): { records: OperationRegistryState; now: number } => ({
  records: useOperationCapabilities.getState().records,
  now: Date.now(),
})

/** 目录刷新后的元数据摄取（store.ts 的 setProviderModels 调用） */
export const ingestCatalogForProvider = (providerId: string, models: DiscoveredModel[]) => {
  const now = Date.now()
  const records = ingestCatalogMetadata(useOperationCapabilities.getState().records, providerId, models, now)
  useOperationCapabilities.setState({ records })
  persistState(records)
}

/**
 * 真实图像生成结果回执（stream.ts / store.ts 的 testImageGeneration 调用）：
 * ok → 正面回执；kind === 'model'（模型级不支持）→ 负面回执。
 * 其它失败类别（no-endpoint / auth / quota / network …）绝不是能力证据，绝不录入
 * —— 规格铁律：不把账户余额错误当模型兼容性错误。
 */
export const recordImageGenerationOutcome = (
  providerId: string,
  modelId: string,
  outcome: { ok: boolean; kind?: string; endpoint?: string; detail?: string }
) => {
  if (!providerId || !modelId) {
    return
  }
  const now = Date.now()
  let records = useOperationCapabilities.getState().records
  if (outcome.ok) {
    records = recordOperationPositive(records, providerId, modelId, 'image.generation', outcome.endpoint, now)
  } else if (outcome.kind === 'model') {
    records = recordOperationNegative(records, providerId, modelId, 'image.generation', outcome.detail, now)
  } else {
    return // 非模型级失败：不是能力证据
  }
  useOperationCapabilities.setState({ records })
  persistState(records)
}

/** 服务商配置变更（baseUrl 换后端）或删除时清除其全部记录 */
export const invalidateProviderCapabilities = (providerId: string) => {
  const records = purgeProviderRecords(useOperationCapabilities.getState().records, providerId)
  if (records !== useOperationCapabilities.getState().records) {
    useOperationCapabilities.setState({ records })
    persistState(records)
  }
}

// ---------- v1.22.0：聊天模型能力回执（生产实测根修） ----------

/**
 * 聊天补全的真实回执（v1.22.0 生产实测根修）：
 * MiMo /models 目录列出 mimo-v2.6-pro-ultraspeed，但 /chat/completions 对它
 * 返回 400 "Unsupported model" —— 目录说谎，真实请求才是证据。旧行为：错误
 * 只在界面上闪一次，模型选择器永远照常可选，用户每次选中都撞同一堵墙。
 * 现在：模型级拒绝（400 + 明确「模型不被支持」报文）作为 server-receipt 落
 * 注册表（chat.completion × unsupported），选择器据此把该模型标为不可用。
 * 只有模型级失败才算能力证据（限流/网络/配额/鉴权绝不落）。
 */
const CHAT_MODEL_REJECTION_RE =
  /unsupported model|model not (?:found|exist|supported|available)|not a (?:supported|valid|chat) model|invalid model|unknown model|no such model|model does not exist/i

export const classifyChatErrorKind = (message: string | null | undefined): 'model' | 'other' =>
  message && CHAT_MODEL_REJECTION_RE.test(message) ? 'model' : 'other'

export const recordChatCompletionOutcome = (
  providerId: string,
  modelId: string,
  outcome: { ok: boolean; status?: number; message?: string | null }
) => {
  if (!providerId || !modelId) {
    return
  }
  const now = Date.now()
  let records = useOperationCapabilities.getState().records
  if (outcome.ok) {
    records = recordOperationPositive(records, providerId, modelId, 'chat.completion', undefined, now)
  } else if (outcome.status === 400 && classifyChatErrorKind(outcome.message) === 'model') {
    records = recordOperationNegative(records, providerId, modelId, 'chat.completion', outcome.message ?? undefined, now)
  } else {
    return // 非模型级失败：不是能力证据
  }
  useOperationCapabilities.setState({ records })
  persistState(records)
}

/**
 * 选择器查询：该模型是否被服务商真实拒绝过聊天补全（server-receipt 未过期）。
 * true → 模型选择器按「服务商拒绝」诚实禁用，而不是让用户反复撞同一堵墙。
 */
export const isChatModelProviderRejected = (
  providerId: string,
  modelId: string,
  now = Date.now()
): boolean => {
  const record = effectiveOperationRecord(
    useOperationCapabilities.getState().records,
    providerId,
    modelId,
    'chat.completion',
    now
  )
  return record?.status === 'unsupported'
}
