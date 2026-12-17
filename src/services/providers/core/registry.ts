/**
 * Provider Core — model/provider registry (single source of truth).
 *
 * Built-in provider ids, the live Gemo Cloud model, and explicit tool-calling
 * facts live here. Other provider modules import from this file instead of
 * duplicating constants or hard-coding model lists.
 */

import type { CapabilityModelShape, ModelCapabilities, ModelDefinition } from './contracts.js'

export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'
export const GEMO_CLOUD_BASE_URL = '/v1'
export const GEMO_MODEL_ID = 'gemo-2.7'

/** Legacy provider ids that are cleaned out of persisted localStorage. */
export const LEGACY_PROVIDER_IDS = ['official-intern-ai', 'deepseek'] as const

/**
 * Gemo-2.7 full definition (one live model, 1M context, image input, deep
 * thinking, tools, streaming). `maxOutputTokens: null` = the upstream declares
 * no output cap; the Worker strips output cap fields on purpose ("بلا حدود").
 */
export const GEMO_CLOUD_MODEL_DEFINITION: ModelDefinition = {
  id: GEMO_MODEL_ID,
  name: 'Gemo-2.7',
  capabilities: {
    contextWindow: 1_048_576,
    maxOutputTokens: null,
    vision: 'supported',
    toolCalling: 'supported',
    reasoning: 'supported',
    streaming: 'supported',
    structuredOutput: 'unknown',
    imageGeneration: 'unsupported',
    audio: 'unsupported',
    embeddings: 'unsupported',
  },
  evidence: {
    contextWindow: 'metadata',
    maxOutputTokens: 'metadata',
    vision: 'metadata',
    toolCalling: 'registry',
    reasoning: 'reasoning',
    streaming: 'metadata',
    structuredOutput: 'none',
    imageGeneration: 'metadata',
    audio: 'metadata',
    embeddings: 'metadata',
  },
}

export const GEMO_CLOUD_MODEL_CAPABILITIES: ModelCapabilities = GEMO_CLOUD_MODEL_DEFINITION.capabilities

/** Explicit tool-calling facts for models proven in real tests. No guessing. */
const TOOL_CALLING_FACTS: Readonly<Record<string, boolean>> = {
  'glm-5.3': true,
  'sage-a1.5-taiyi': false,
  'kimi-k3.1-pro': true,
  'qwen3.8-27b': true,
  'agents-a1': true,
  'atria-dawn': true,
  'sage-a1.5': true,
  'intern-s2': true,
  'deepseek-v4.1-flash-1017': true,
  'gemo-2.7': true,
}

/** Normalized model id used for fact lookups. */
export const normalizeModelLookupId = (modelId: string): string => {
  const lower = modelId.trim().toLowerCase()
  const withoutRoute = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
  return withoutRoute.replace(/:(free|beta|extended|thinking)$/i, '')
}

/** `true`/`false` when proven; `null` when unknown (never assumed). */
export const knownToolCalling = (modelId: string): boolean | null => {
  const value = TOOL_CALLING_FACTS[normalizeModelLookupId(modelId)]
  return value === undefined ? null : value
}

/** Snapshot of the built-in Gemo Cloud model (consumed by the provider store). */
export const gemoCloudDiscoveredModel = (): CapabilityModelShape => ({
  id: GEMO_CLOUD_MODEL_DEFINITION.id,
  name: GEMO_CLOUD_MODEL_DEFINITION.name,
  ownedBy: 'gemo',
  ready: true,
  contextLength: GEMO_CLOUD_MODEL_DEFINITION.capabilities.contextWindow,
  maxOutputTokens: GEMO_CLOUD_MODEL_DEFINITION.capabilities.maxOutputTokens,
  inputModalities: ['text', 'image'],
  outputModalities: ['text'],
  streaming: true,
  pricing: { prompt: null, cachedPrompt: null, completion: null },
  rateLimitPerMinute: null,
})
