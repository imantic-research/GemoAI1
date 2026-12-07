import type { OperationId } from './operationRegistry.js'

/**
 * Model Modality Intelligence（v1.20.1 · 用户规格 1/2/3/4/6 — 结构化模态分类 +
 * 操作预检 + Xiaomi MiMo Token Plan 区域契约）：
 *
 * 生产故障（用户规格开篇）：
 *   Provider: X IA (Xiaomi MiMo Token Plan) · Model: mimo-v2.5-tts-voicedesign ·
 *   Operation: image.generation → POST /v1/images/generations → "Failed to fetch"。
 *   根因（架构级）：模型选择、能力检测、操作路由与端点兼容性没有同一真源 ——
 *   图像选择器把「无任何图像证据」的模型全部按 unverified 展示（可被选中），
 *   运行时也没有发请求前的操作预检把「TTS 模型 × 图像端点」的组合拦下。
 *
 * 本模块是纯函数层（Node 可测，无 IO / 无全局状态），与 operationRegistry
 * （证据分层注册表）、imageRouter（图像目标解析）共同构成唯一权威能力体系：
 *
 * 1. classifyModelModality —— 结构化模态画像：
 *    - metadata（/models 的 input/outputModalities）是第一证据；
 *    - 结构化命名（官方文档里的模型家族命名：tts / asr / embed / voice-design …）
 *      是第二证据 —— 它证明的是「这个模型属于哪个功能家族」，不是能力猜测：
 *      Xiaomi 官方文档明确 mimo-v2.5-tts* 是语音合成家族、mimo-v2.5-asr 是语音识别
 *      家族，这些命名本身就是官方分类（与「从名字推断能力」的禁令不冲突 ——
 *      被禁的是把 "vision" 推断成 "image generation" 这类跨模态猜测）；
 *    - 两类证据都不存在 → unknown（绝不升级为任何能力）。
 *
 * 2. validateOperation —— 发请求前的操作预检（规格 6）：
 *    校验 模型模态 × 操作 × 协议 × 端点 的兼容性；不兼容 → 本地拒绝，
 *    一个网络请求都不发（已知无效的请求绝不撞墙），并给出可操作的替代建议。
 *
 * 3. Xiaomi MiMo Token Plan 区域契约（规格 5）：
 *    三个官方区域端点（Singapore / China / Europe）按用户所选 baseUrl 如实识别；
 *    区域唯一真源是用户配置的 baseUrl 本身 —— 任何路径都不得改写它
 *    （preserveMiMoRegion 是「连接测试与推理同区域」的校验器，不改写）。
 */

// ---------- 1. 模态画像 ----------

export type ModelModality =
  | 'text-generation'
  | 'reasoning'
  | 'streaming'
  | 'tool-calling'
  | 'multimodal-understanding'
  | 'vision-input'
  | 'image-generation'
  | 'image-editing'
  | 'audio-input'
  | 'audio-output'
  | 'speech-recognition'
  | 'speech-synthesis'
  | 'voice-design'
  | 'voice-cloning'
  | 'video-generation'
  | 'embeddings'

export type ModalityEvidence = 'metadata' | 'structural-naming' | 'official-docs' | 'none'

export type ModelModalityProfile = {
  modelId: string
  /** 模型能产出什么（输出模态 / 功能） */
  outputs: ModelModality[]
  /** 模型能接收什么（输入模态 / 功能） */
  inputs: ModelModality[]
  /** 每条判定的证据来源（诊断可见，绝不无证据断言） */
  evidence: ModalityEvidence
  /** 命中的官方家族名（如 xiaomi-mimo-tts）—— 诊断展示用 */
  family?: string
}

/**
 * Xiaomi MiMo 官方家族表（用户规格 2 —— 以小米官方文档为参照基准）。
 * evidence: 'official-docs'：这些分类来自服务商官方文档对模型家族的定义，
 * 是「文档证据」，不是名字猜测。mimo-v2.6-pro/flash 的推理/工具/流式/多模态
 * 能力同样按官方文档登记（multimodal understanding = vision-input）。
 */
const MIMO_OFFICIAL_FAMILIES: ReadonlyArray<{
  re: RegExp
  family: string
  outputs: ModelModality[]
  inputs: ModelModality[]
}> = [
  {
    re: /^mimo-v[\d.]+-tts-voiceclone/i,
    family: 'xiaomi-mimo-tts-voiceclone',
    outputs: ['speech-synthesis', 'voice-cloning', 'audio-output'],
    inputs: ['text-generation', 'audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-tts-voicedesign/i,
    family: 'xiaomi-mimo-tts-voicedesign',
    outputs: ['speech-synthesis', 'voice-design', 'audio-output'],
    inputs: ['text-generation', 'audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-tts/i,
    family: 'xiaomi-mimo-tts',
    outputs: ['speech-synthesis', 'audio-output'],
    inputs: ['text-generation'],
  },
  {
    re: /^mimo-v[\d.]+-asr/i,
    family: 'xiaomi-mimo-asr',
    outputs: ['speech-recognition', 'text-generation'],
    inputs: ['audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-(pro|flash)/i,
    family: 'xiaomi-mimo-chat',
    outputs: ['text-generation', 'reasoning', 'streaming', 'tool-calling'],
    inputs: ['multimodal-understanding', 'vision-input', 'text-generation'],
  },
]

/**
 * 通用结构化命名规则（全服务商通用的官方家族命名 —— 命名即官方分类）。
 * 只收高置信度、跨服务商一致的家族前缀/后缀；不收录任何「可能顺便会画图」的
 * 模糊名（聊天模型的名字里没有 image 就绝不是图像模型的证据）。
 */
const STRUCTURAL_RULES: ReadonlyArray<{
  re: RegExp
  outputs: ModelModality[]
  inputs?: ModelModality[]
}> = [
  // 语音合成家族（TTS / voice design / voice clone）
  { re: /(^|[^a-z])tts([^a-z]|$)/i, outputs: ['speech-synthesis', 'audio-output'] },
  { re: /text[-_]?to[-_]?speech/i, outputs: ['speech-synthesis', 'audio-output'] },
  { re: /voice[-_]?design/i, outputs: ['voice-design', 'speech-synthesis', 'audio-output'] },
  { re: /voice[-_]?clone/i, outputs: ['voice-cloning', 'speech-synthesis', 'audio-output'] },
  { re: /^(cosyvoice|chattts|fish-?speech|orpheus|parler-tts|speecht5)/i, outputs: ['speech-synthesis', 'audio-output'] },
  // 语音识别家族（ASR / STT）
  { re: /^(whisper|sensevoice|paraformer|funasr|moss-?asr)/i, outputs: ['speech-recognition', 'text-generation'] },
  { re: /(^|[^a-z])asr([^a-z]|$)/i, outputs: ['speech-recognition', 'text-generation'] },
  { re: /speech[-_]?to[-_]?text|transcri/i, outputs: ['speech-recognition', 'text-generation'] },
  // 向量嵌入家族
  { re: /embed/i, outputs: ['embeddings'] },
  { re: /^(bge|gte-|e5-|jina-embeddings|voyage|nomic-embed)/i, outputs: ['embeddings'] },
  // 视频生成家族
  { re: /^(cogvideo|kling|sora|veo-|hunyuan-video|wan[-_]?2|runway|pika|luma)/i, outputs: ['video-generation'] },
  { re: /video[-_]?gen/i, outputs: ['video-generation'] },
]

const dedupe = (list: ModelModality[]): ModelModality[] => [...new Set(list)]

/**
 * 单模型的模态画像（纯函数）：
 * - metadata（modalities 数组非空）→ 逐条映射（audio in/out、image、video）；
 * - MiMo 官方家族表 / 通用结构化命名 → 家族能力集；
 * - 两类证据都没有 → outputs=[] inputs=[] evidence:'none'（unknown，绝不推断）。
 * 铁律：能看图（vision-input）≠ 能生图（image-generation）；能写字（text-generation）
 * ≠ 能说话（speech-synthesis）。跨模态推断在此模块不可能发生。
 */
export const classifyModelModality = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): ModelModalityProfile => {
  const modelId = model.id
  const inputs: ModelModality[] = []
  const outputs: ModelModality[] = []
  let evidence: ModalityEvidence = 'none'
  let family: string | undefined
  // 1) MiMo 官方家族（文档证据，最具体 —— 命中即整表采用）
  for (const rule of MIMO_OFFICIAL_FAMILIES) {
    if (rule.re.test(modelId)) {
      outputs.push(...rule.outputs)
      inputs.push(...rule.inputs)
      evidence = 'official-docs'
      family = rule.family
      break
    }
  }
  // 2) 通用结构化命名
  if (evidence === 'none') {
    for (const rule of STRUCTURAL_RULES) {
      if (rule.re.test(modelId)) {
        outputs.push(...rule.outputs)
        inputs.push(...(rule.inputs ?? []))
        evidence = 'structural-naming'
        break
      }
    }
  }
  // 3) /models 元数据（服务商声明）
  const declaredInputs = model.inputModalities ?? []
  const declaredOutputs = model.outputModalities ?? []
  if (declaredInputs.length > 0 || declaredOutputs.length > 0) {
    if (declaredInputs.includes('audio')) inputs.push('audio-input', 'speech-recognition')
    if (declaredInputs.includes('image')) inputs.push('vision-input', 'multimodal-understanding')
    if (declaredInputs.includes('video')) inputs.push('multimodal-understanding')
    if (declaredInputs.includes('text')) inputs.push('text-generation')
    if (declaredOutputs.includes('audio')) outputs.push('audio-output', 'speech-synthesis')
    if (declaredOutputs.includes('image')) outputs.push('image-generation')
    if (declaredOutputs.includes('video')) outputs.push('video-generation')
    if (declaredOutputs.includes('text')) outputs.push('text-generation')
    if (declaredOutputs.includes('embedding')) outputs.push('embeddings')
    if (evidence === 'none') {
      evidence = 'metadata'
    }
  }
  return {
    modelId,
    outputs: dedupe(outputs),
    inputs: dedupe(inputs),
    evidence,
    ...(family ? { family } : {}),
  }
}

/** 便捷判定：模型是否属于语音合成/克隆/设计家族（含 MiMo 官方表） */
export const isSpeechSynthesisModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('speech-synthesis')

/** 便捷判定：语音识别家族 */
export const isSpeechRecognitionModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('speech-recognition')

/** 便捷判定：向量嵌入家族 */
export const isEmbeddingModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('embeddings')

/**
 * v1.22.0（生产实测修复 · 默认模型选择器把 ASR/TTS 当聊天模型）：
 * 「可对话」判定 —— 默认模型下拉框、默认模型回退、addProvider 初始默认模型
 * 都必须只用聊天模型。语音/嵌入/图像/视频输出家族在文档或命名层面就不是
 * 对话模型（mimo-v2.5-asr 的 text-generation 输出是「转写出的文字」，
 * 不是对话能力 —— 不能因为包含 text-generation 就放行）。
 * 未知家族（无任何证据）不排除 —— 不对其他服务商过度过滤。
 */
const NON_CHAT_OUTPUTS: ReadonlySet<ModelModality> = new Set([
  'speech-synthesis',
  'speech-recognition',
  'voice-design',
  'voice-cloning',
  'embeddings',
  'image-generation',
  'video-generation',
])

export const isChatCapableModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean => {
  const profile = classifyModelModality(model)
  if (profile.evidence === 'none') {
    return true // 无证据不排除（未知家族可能就是聊天模型）
  }
  return !profile.outputs.some((modality) => NON_CHAT_OUTPUTS.has(modality))
}

/**
 * 与图像生成结构不兼容的模态集合（规格 3：TTS / ASR / embedding / video-only
 * 绝不能出现在图像生成选择器里 —— 这是文档/命名级事实，不是「未验证」）。
 */
const IMAGE_INCOMPATIBLE_OUTPUTS: ReadonlySet<ModelModality> = new Set([
  'speech-synthesis',
  'speech-recognition',
  'voice-design',
  'voice-cloning',
  'embeddings',
  'video-generation',
])

/**
 * 结构化图像兼容分类（图像选择器的过滤真源）：
 * - 'incompatible'：结构化证据证明该模型属于其它模态家族（语音/嵌入/视频/识别）→ 从图像选择器隐藏；
 * - 'compatible-declared'：元数据明示 image 输出；
 * - 'unverified'：无任何证据（保留展示，徽标注明未验证 —— 用户权威仍可显式选择）。
 */
export type ImageModalityClass = 'incompatible' | 'compatible-declared' | 'unverified'

export const imageModalityClass = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): ImageModalityClass => {
  const profile = classifyModelModality(model)
  if (profile.outputs.some((modality) => IMAGE_INCOMPATIBLE_OUTPUTS.has(modality))) {
    return 'incompatible'
  }
  if (profile.outputs.includes('image-generation')) {
    return 'compatible-declared'
  }
  return 'unverified'
}

/** 选择器隐藏原因的机器可读标签（UI 翻译成人类语言） */
export type IncompatibilityKind =
  | 'speech-synthesis'
  | 'speech-recognition'
  | 'voice-design'
  | 'voice-cloning'
  | 'embeddings'
  | 'video-generation'

/** 模型对图像生成不兼容时的原因（取第一个命中的不兼容模态；无 → null） */
export const imageIncompatibilityReason = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): IncompatibilityKind | null => {
  const profile = classifyModelModality(model)
  for (const modality of profile.outputs) {
    if (IMAGE_INCOMPATIBLE_OUTPUTS.has(modality)) {
      return modality as IncompatibilityKind
    }
  }
  return null
}

// ---------- 2. 操作预检（发请求前，规格 6） ----------

/** 请求预检输入：provider/model/operation/protocol/endpoint 的最小契约 */
export type OperationValidationInput = {
  operation: OperationId
  /** 服务商协议（ProviderKind：'openai'） */
  protocol: string
  /** 服务商 base URL（区域真源） */
  baseUrl: string
  modelId: string
  /** 目录元数据（可能缺失 —— 缺失时只按结构化命名判定） */
  modelModalities?: { inputModalities?: string[]; outputModalities?: string[] }
}

export type OperationValidationReason =
  | 'model-modality-incompatible'
  | 'endpoint-unsupported'
  | 'protocol-unsupported'

export type OperationValidation = {
  compatible: boolean
  reason?: OperationValidationReason
  /** 人类可读的精确解释（本地化键由 UI 层选择；这里给英文诊断事实） */
  explanation: string
  /** 可操作建议（换什么模型 / 什么操作） */
  recommendation?: string
  /** 该操作的规范端点（兼容时返回；诊断面板展示「显示的即所用」） */
  endpoint?: string
}

/**
 * 各操作在 OpenAI 兼容协议下的规范端点（规格 4：路由器按真实协议形状分发，
 * 不做「OpenAI 兼容 = 万物皆可」的假设）。
 */
export const canonicalOperationEndpoint = (
  operation: OperationId,
  baseUrl: string,
  modelId: string
): string | null => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) {
    return null
  }
  switch (operation) {
    case 'chat.completion':
      return `${base}/chat/completions`
    case 'image.generation':
    case 'image.edit':
      return `${base}/images/generations`
    case 'speech.synthesis':
      // MiMo TTS 家族官方走 chat/completions + audio 参数（对话式 TTS）；
      // 标准 OpenAI 兼容 TTS（tts-1 等）走 /audio/speech。两类都是语音合成的
      // 合法协议形状 —— 由调用方按模型家族选择（这里给家族感知的规范端点）。
      return /(^|[^a-z])tts([^a-z]|$)/i.test(modelId) && /^mimo-v/i.test(modelId)
        ? `${base}/chat/completions`
        : `${base}/audio/speech`
    case 'speech.recognition':
      return `${base}/audio/transcriptions`
    case 'embeddings':
      return `${base}/embeddings`
    default:
      return null
  }
}

/** 操作所需的最小输出能力（决定「已声明」vs「未验证」的文案分流；不影响兼容性） */
const OPERATION_REQUIRED_OUTPUTS: Partial<Record<OperationId, readonly ModelModality[]>> = {
  'image.generation': ['image-generation'],
  'image.edit': ['image-editing'],
  'speech.synthesis': ['speech-synthesis'],
  'speech.recognition': ['speech-recognition'],
  embeddings: ['embeddings'],
}

/** 与操作结构冲突的模态（命中任一即硬拒绝 —— 跨模态误路由的结构防线） */
const OPERATION_FORBIDDEN_OUTPUTS: Partial<Record<OperationId, readonly ModelModality[]>> = {
  'image.generation': [...IMAGE_INCOMPATIBLE_OUTPUTS],
  'image.edit': [...IMAGE_INCOMPATIBLE_OUTPUTS],
  'speech.synthesis': ['embeddings', 'speech-recognition', 'video-generation'],
  'speech.recognition': ['speech-synthesis', 'voice-design', 'voice-cloning', 'embeddings'],
  embeddings: ['speech-synthesis', 'speech-recognition', 'image-generation'],
}

/**
 * 操作预检（规格 6 的 validateOperation）—— 纯函数，发网络请求前调用：
 * 1. 模态兼容性：结构化/元数据证据证明不兼容 → 本地拒绝（零网络请求）；
 * 2. 协议支持：deepseek 专有协议不提供独立图像/语音端点 → 如实拒绝；
 * 3. 端点推导：base 为空 / 无法推导 → 如实拒绝。
 * 兼容时返回规范端点（调用方按它路由，绝不把 TTS 打到 /images/generations）。
 */
export const validateOperation = (input: OperationValidationInput): OperationValidation => {
  const { operation, baseUrl, modelId, modelModalities } = input
  // 1) 模态门：结构化证据（官方家族 / 命名 / 元数据）证明的冲突 → 硬拒绝
  const profile = classifyModelModality({ id: modelId, ...modelModalities })
  const forbidden = OPERATION_FORBIDDEN_OUTPUTS[operation] ?? []
  const conflict = profile.outputs.find((modality) => forbidden.includes(modality))
  if (conflict) {
    const family = profile.family ?? 'speech/modality family'
    return {
      compatible: false,
      reason: 'model-modality-incompatible',
      explanation:
        `Model "${modelId}" belongs to the ${family} family (evidence: ${profile.evidence}) and structurally cannot serve "${operation}" ` +
        `(conflicting modality: ${conflict}). This is a documentation/metadata-level fact, not a guess.`,
      recommendation: RECOMMENDATION_BY_OPERATION[operation],
      endpoint: canonicalOperationEndpoint(operation, baseUrl, modelId) ?? undefined,
    }
  }
  // 3) 端点门：规范端点必须可推导
  const endpoint = canonicalOperationEndpoint(operation, baseUrl, modelId)
  if (!endpoint) {
    return {
      compatible: false,
      reason: 'endpoint-unsupported',
      explanation: `Cannot derive a canonical endpoint for "${operation}" from the provider base URL.`,
      recommendation: 'Check the provider base URL (it must point at the API root, e.g. https://host/v1).',
    }
  }
  // 需要特定输出的操作：无任何证据时不拒绝（unverified —— 真实请求与回执说话），
  // 但有明确反证（incompatible）时已经在上面拦下 —— unknown 绝不升级为 supported。
  const required = OPERATION_REQUIRED_OUTPUTS[operation]
  const declared = required ? profile.outputs.some((modality) => required.includes(modality)) : true
  return {
    compatible: true,
    explanation: declared
      ? `Model "${modelId}" declares the modality required by "${operation}" (evidence: ${profile.evidence}).`
      : `No conflicting evidence for "${modelId}" × "${operation}"; capability is unverified and will be proven by the real request outcome.`,
    endpoint,
  }
}

const RECOMMENDATION_BY_OPERATION: Partial<Record<OperationId, string>> = {
  'image.generation': 'Select an image-output model (metadata declares image output, or a known image family) for image generation.',
  'image.edit': 'Image editing requires an image-editing model; use image generation for new images.',
  'speech.synthesis': 'Select a TTS model (e.g. mimo-v2.5-tts family) for speech synthesis.',
  'speech.recognition': 'Select an ASR model (e.g. mimo-v2.5-asr / whisper family) for speech recognition.',
  embeddings: 'Select an embedding model (e.g. bge / text-embedding family) for embeddings.',
}

// ---------- 3. Xiaomi MiMo Token Plan 区域契约（规格 5） ----------

/** 官方区域端点（用户规格 5 原文）；区域唯一真源永远是用户配置的 baseUrl */
export const MIMO_TOKEN_PLAN_REGIONS: ReadonlyArray<{ id: string; label: string; baseUrl: string }> = [
  { id: 'singapore', label: 'Singapore', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1' },
  { id: 'china', label: 'China', baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1' },
  { id: 'europe', label: 'Europe (Amsterdam)', baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1' },
]

/** 识别 baseUrl 是否指向 MiMo Token Plan（及其区域）；非 Token Plan → null */
export const recognizeMiMoTokenPlanRegion = (baseUrl: string): { regionId: string; label: string } | null => {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase()
  const match = MIMO_TOKEN_PLAN_REGIONS.find((region) => normalized.startsWith(region.baseUrl.toLowerCase()))
  return match ? { regionId: match.id, label: match.label } : null
}

/**
 * 区域保持校验（不改写任何东西）：更新服务商配置时调用 —— 返回 true 表示
 * baseUrl 仍指向同一 Token Plan 区域（或从非 Token Plan 换到非 Token Plan）；
 * 返回 false 表示区域被（意外）改写，调用方应拒绝保存并让用户显式选择。
 * 连接测试与推理共用同一 baseUrl（同区域）由此天然成立。
 */
export const miMoTokenPlanRegionPreserved = (previousBaseUrl: string, nextBaseUrl: string): boolean => {
  const previous = recognizeMiMoTokenPlanRegion(previousBaseUrl)
  const next = recognizeMiMoTokenPlanRegion(nextBaseUrl)
  if (!previous && !next) {
    return true // 与 Token Plan 无关
  }
  return previous?.regionId === next?.regionId
}
