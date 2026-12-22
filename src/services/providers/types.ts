export type ProviderKind = 'openai' | 'openai-responses' | 'anthropic' | 'gemini'

export type ModelPricing = {
  prompt: number | null
  cachedPrompt: number | null
  completion: number | null
}

export type DiscoveredModel = {
  id: string
  name: string
  ownedBy: string | null
  ready: boolean
  contextLength: number | null
  maxOutputTokens: number | null
  inputModalities: string[]
  outputModalities: string[]
  streaming: boolean
  pricing: ModelPricing
  rateLimitPerMinute: number | null
}

export type Provider = {
  id: string
  name: string
  baseUrl: string
  kind: ProviderKind
  builtIn: boolean
  apiKey: string | null
  createdAt: number
  models: DiscoveredModel[]
  modelsFetchedAt: number | null
  defaultModel: string | null
}

export type ProviderStatus = 'unknown' | 'ok' | 'error'

export type ProviderContext = {
  id: string
  name: string
  baseUrl: string
  kind: ProviderKind
  apiKey: string
}
