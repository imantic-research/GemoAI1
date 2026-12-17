/**
 * Provider Core — model/provider registry (single source of truth).
 *
 * v2.10 — Gemo Cloud is multi-model: the original Gemo-2.7 channel plus the
 * Jarvis channel (GPT-6.1 Sol / GPT-6 Astra / GPT-6.3 Astra). Model ids and
 * display names are exactly what the upstreams declare (verified live
 * 2026-12-17: gemo-2.7 on discovery-api, the GPT-6 list on jarvisai.to
 * GET /v1/models). Other provider modules import from this file instead of
 * duplicating constants or hard-coding model lists.
 */

import type { CapabilityModelShape, ModelCapabilities, ModelDefinition } from './contracts.js'

export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'
export const GEMO_CLOUD_BASE_URL = '/v1'
export const GEMO_MODEL_ID = 'gemo-2.7'

/**
 * The Jarvis channel model ids — served through Gemo Cloud with the same
 * public ids the gateway declares. gpt-6.3-astra is currently paused upstream
 * (verified live); its honest provider error surfaces when selected.
 */
export const JARVIS_CLOUD_MODEL_IDS = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.3-astra'] as const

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

/**
 * The Jarvis channel definitions. Honest facts only (verified live against
 * the gateway on 2026-12-17):
 *  - context window: the gateway declares none in /models → null (the app
 *    falls back to its unknown-window budget), never an invented number;
 *  - reasoning: GPT-6 family — reasoning summaries stream as
 *    response.reasoning_summary_text.delta and efforts are accepted;
 *  - tool calling: proven with a real get_weather round-trip on
 *    gpt-6-astra and gpt-6.1-sol; gpt-6.3-astra is paused upstream so its
 *    toolCalling stays 'unknown' — no guessing.
 */
const jarvisCloudModelDefinition = (id: (typeof JARVIS_CLOUD_MODEL_IDS)[number]): ModelDefinition => ({
  id,
  name:
    id === 'gpt-6.1-sol'
      ? 'GPT-6.1 Sol'
      : id === 'gpt-6-astra'
        ? 'GPT-6 Astra'
        : 'GPT-6.3 Astra',
  capabilities: {
    contextWindow: null,
    maxOutputTokens: null,
    vision: 'unknown',
    toolCalling: id === 'gpt-6.3-astra' ? 'unknown' : 'supported',
    reasoning: 'supported',
    streaming: 'supported',
    structuredOutput: 'unknown',
    imageGeneration: 'unsupported',
    audio: 'unsupported',
    embeddings: 'unsupported',
  },
  evidence: {
    contextWindow: 'none',
    maxOutputTokens: 'none',
    vision: 'none',
    toolCalling: id === 'gpt-6.3-astra' ? 'none' : 'registry',
    reasoning: 'reasoning',
    streaming: 'metadata',
    structuredOutput: 'none',
    imageGeneration: 'none',
    audio: 'none',
    embeddings: 'none',
  },
})

/** The full Gemo Cloud catalog: the original channel first, then GPT-6. */
export const GEMO_CLOUD_MODEL_DEFINITIONS: readonly ModelDefinition[] = [
  GEMO_CLOUD_MODEL_DEFINITION,
  ...JARVIS_CLOUD_MODEL_IDS.map(jarvisCloudModelDefinition),
]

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
  // Verified live against jarvisai.to on 2026-12-17 (real get_weather
  // function_call round-trips). gpt-6.3-astra stays unknown: the gateway
  // has it paused, so no claim either way.
  'gpt-6-astra': true,
  'gpt-6.1-sol': true,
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

/** One cloud model as a discovered-model snapshot row. */
const cloudDiscoveredModel = (definition: ModelDefinition): CapabilityModelShape => ({
  id: definition.id,
  name: definition.name,
  ownedBy: definition.id === GEMO_MODEL_ID ? 'gemo' : 'jarvis',
  ready: true,
  contextLength: definition.capabilities.contextWindow,
  maxOutputTokens: definition.capabilities.maxOutputTokens,
  inputModalities:
    definition.id === GEMO_MODEL_ID ? ['text', 'image'] : ['text'],
  outputModalities: ['text'],
  streaming: true,
  pricing: { prompt: null, cachedPrompt: null, completion: null },
  rateLimitPerMinute: null,
})

/** Snapshot of the built-in Gemo Cloud models (consumed by the provider store). */
export const gemoCloudDiscoveredModels = (): CapabilityModelShape[] =>
  GEMO_CLOUD_MODEL_DEFINITIONS.map(cloudDiscoveredModel)
