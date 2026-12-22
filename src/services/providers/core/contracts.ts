/**
 * Provider Core — canonical capability contract.
 *
 * Every model must describe the same ten capability axes. A capability is only
 * `supported`/`unsupported` when there is evidence; otherwise it is `unknown`.
 * The provider layer never assumes every model supports the same features.
 */

export type CapabilityState = 'supported' | 'unsupported' | 'unknown'

export type CapabilitySource = 'metadata' | 'registry' | 'reasoning' | 'probe' | 'none'

export type ModelCapabilityAxis =
  | 'contextWindow'
  | 'maxOutputTokens'
  | 'vision'
  | 'toolCalling'
  | 'reasoning'
  | 'streaming'
  | 'structuredOutput'
  | 'imageGeneration'
  | 'audio'
  | 'embeddings'

export type ModelCapabilities = {
  contextWindow: number | null
  maxOutputTokens: number | null
  vision: CapabilityState
  toolCalling: CapabilityState
  reasoning: CapabilityState
  streaming: CapabilityState
  structuredOutput: CapabilityState
  imageGeneration: CapabilityState
  audio: CapabilityState
  embeddings: CapabilityState
}

export type CapabilityEvidence = Partial<Record<ModelCapabilityAxis, CapabilitySource>>

/** A resolved model definition: identity + capabilities + where each came from. */
export type ModelDefinition = {
  id: string
  name: string
  capabilities: ModelCapabilities
  evidence: CapabilityEvidence
}

export type ModelModalityInput = {
  id: string
  contextLength?: number | null
  maxOutputTokens?: number | null
  inputModalities?: string[]
  outputModalities?: string[]
  streaming?: boolean
}

/** Minimal JSON output shape shared with `DiscoveredModel` without a cycle. */
export type CapabilityModelShape = {
  id: string
  name: string
  ownedBy?: string | null
  ready?: boolean
  contextLength?: number | null
  maxOutputTokens?: number | null
  inputModalities?: string[]
  outputModalities?: string[]
  streaming?: boolean
  pricing?: { prompt: number | null; cachedPrompt: number | null; completion: number | null }
  rateLimitPerMinute?: number | null
}
