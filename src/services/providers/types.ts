/** 服务商协议类型：OpenAI 兼容（含官方发现服务）或 DeepSeek 专有兼容接口 */
export type ProviderKind = 'openai'

/** 模型定价（USD / token），来自 /models 的 pricing 字段；未知为 null */
export type ModelPricing = {
  prompt: number | null
  cachedPrompt: number | null
  completion: number | null
}

/** 从 /models 发现的模型元数据；发现接口不可用时各字段可为空 */
export type DiscoveredModel = {
  id: string
  name: string
  ownedBy: string | null
  ready: boolean
  /** 输入上下文长度（token） */
  contextLength: number | null
  /** 最大输出长度（token） */
  maxOutputTokens: number | null
  /** 支持的输入模态：text / image */
  inputModalities: string[]
  /** 支持的输出模态 */
  outputModalities: string[]
  /** 是否支持流式输出 */
  streaming: boolean
  pricing: ModelPricing
  /** 每分钟请求上限 */
  rateLimitPerMinute: number | null
}

/** 服务商：内置两个（官方发现服务、DeepSeek），可添加自定义 OpenAI 兼容服务 */
export type Provider = {
  id: string
  name: string
  baseUrl: string
  kind: ProviderKind
  /** 内置服务商不可删除 */
  builtIn: boolean
  /** OpenAI 兼容服务的 Key 存在这里；DeepSeek 服务沿用 settings.apiKey */
  apiKey: string | null
  createdAt: number
  /** 最近一次发现的模型列表；未发现过为空 */
  models: DiscoveredModel[]
  modelsFetchedAt: number | null
  /** 该服务商默认使用的模型 id；null 时取模型列表第一个 */
  defaultModel: string | null
}

/** 服务商连接状态：由「测试连接」或模型发现结果更新 */
export type ProviderStatus = 'unknown' | 'ok' | 'error'

/** 服务商请求上下文：聊天、上传等调用方统一从这里取连接信息 */
export type ProviderContext = {
  id: string
  name: string
  baseUrl: string
  kind: ProviderKind
  apiKey: string
}
