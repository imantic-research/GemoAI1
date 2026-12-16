import type { Usage } from '../protocol.js'

/**
 * Provider capability model. A capability is declared only when the provider
 * documents it or the app verified it; the engine never assumes a capability.
 */
export type ProviderCapabilities = {
  streaming: boolean
  toolCalling: boolean
  parallelToolCalls: boolean
  vision: boolean
  structuredOutput: boolean
  reasoning: boolean
  usageReporting: boolean
}

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type ChatMessage = {
  role: ChatRole
  content: string | ContentPart[] | null
  toolCalls?: { id: string; name: string; arguments: string }[]
  toolCallId?: string
  /** Reasoning blocks from an earlier assistant round (with provider signature when the provider requires it). */
  reasoning?: { text: string; signature?: string }[]
}

export type ToolSpec = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type ProviderRequest = {
  model: string
  messages: ChatMessage[]
  tools?: ToolSpec[]
  temperature?: number
  maxOutputTokens?: number
  /** Exact output-cap field name for this provider/model. */
  maxOutputField?: string
  /** Provider-specific body fields (for example reasoning_effort, thinking). */
  extraBody?: Record<string, unknown>
  signal: AbortSignal
}

export type FinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'content_filter'
  | 'interrupted'

/** Normalized provider output. The engine maps these to protocol events. */
export type ProviderEvent =
  | { type: 'text.delta'; text: string }
  | { type: 'reasoning.delta'; text: string }
  | { type: 'reasoning.signature'; signature: string }
  | { type: 'tool_call.delta'; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'finish'; reason: FinishReason }

export type ProviderAdapter = {
  readonly id: string
  capabilities(model: string): ProviderCapabilities
  stream(request: ProviderRequest): AsyncGenerator<ProviderEvent>
}
