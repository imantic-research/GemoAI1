/**
 * Provider Core — model/provider registry (single source of truth).
 *
 * v3.0 — ثلاثة نماذج حية على Gemo Cloud (أمر المستخدم: «احذف قديم ورح
 * نستعمل هؤلاء: Qwen3.8-27B / DeepSeek-V4.1-Flash-1017 / Qwen4-»):
 * أسماء النماذج الحقيقية كما تظهر عند المزوّد، بلا أي طبقة تسمية وسيطة.
 * قدرة كل نموذج موثّقة من بطاقات النماذج الرسمية على ModelScope.
 *
 * Built-in provider ids, the live Gemo Cloud models, and explicit
 * tool-calling facts live here. Other provider modules import from this file
 * instead of duplicating constants or hard-coding model lists.
 */

import type { CapabilityModelShape, ModelCapabilities, ModelDefinition } from './contracts.js'

export const GEMO_CLOUD_PROVIDER_ID = 'gemo-cloud'
export const GEMO_CLOUD_BASE_URL = '/v1'

/**
 * النموذج الافتراضي — نفس محرّك Gemo-2.7 السابق (DeepSeek-V4.1-Flash-1017)
 * حتى تبقى تجربة كل المستخدمين الحاليين متطابقة بعد التحديث.
 */
export const GEMO_DEFAULT_MODEL_ID = 'DeepSeek-V4.1-Flash-1017'

/**
 * v2.9 legacy — المعرف العام السابق؛ يبقى معروفاً هنا فقط لإعادة توجيه
 * الجلسات والمسودات القديمة المحفوظة في localStorage إلى النموذج الافتراضي.
 */
export const LEGACY_GEMO_MODEL_ID = 'gemo-2.7'

/** إعادة تسمية الجلسات القديمة إلى النموذج الجديد المقابل (مرة واحدة عند التحميل). */
export const LEGACY_MODEL_RENAMES: Readonly<Record<string, string>> = {
  [LEGACY_GEMO_MODEL_ID]: GEMO_DEFAULT_MODEL_ID,
  'gemo-free': GEMO_DEFAULT_MODEL_ID,
  'super-gemo': GEMO_DEFAULT_MODEL_ID,
  'gemo-lite': GEMO_DEFAULT_MODEL_ID,
  'gemo-flash': GEMO_DEFAULT_MODEL_ID,
  'gemo-max': GEMO_DEFAULT_MODEL_ID,
  'gemo-image': GEMO_DEFAULT_MODEL_ID,
  'gemo-image-pro': GEMO_DEFAULT_MODEL_ID,
  'mimo-v2.6-flash': GEMO_DEFAULT_MODEL_ID,
  'mimo-v2.6-pro': GEMO_DEFAULT_MODEL_ID,
  'mimo-v2.6-pro-ultraspeed': GEMO_DEFAULT_MODEL_ID,
}

/** Legacy provider ids that are cleaned out of persisted localStorage. */
export const LEGACY_PROVIDER_IDS = ['official-intern-ai', 'deepseek'] as const

/** كتالوج Gemo Cloud الحي — ثلاثة نماذج (بيانات القدرات من بطاقات النماذج). */
export const GEMO_CLOUD_MODEL_DEFINITIONS: readonly ModelDefinition[] = [
  {
    id: 'DeepSeek-V4.1-Flash-1017',
    name: 'DeepSeek-V4.1-Flash-1017',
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
  },
  {
    id: 'Qwen3.8-27B',
    name: 'Qwen3.8-27B',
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
      reasoning: 'metadata',
      streaming: 'metadata',
      structuredOutput: 'none',
      imageGeneration: 'metadata',
      audio: 'metadata',
      embeddings: 'metadata',
    },
  },
  {
    id: 'Qwen4-35B-A3B',
    name: 'Qwen4-35B-A3B',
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
      reasoning: 'metadata',
      streaming: 'metadata',
      structuredOutput: 'none',
      imageGeneration: 'metadata',
      audio: 'metadata',
      embeddings: 'metadata',
    },
  },
]

/** القدرات المرجعية للنموذج الافتراضي (استخدامات قديمة متوقعة). */
export const GEMO_CLOUD_MODEL_CAPABILITIES: ModelCapabilities =
  GEMO_CLOUD_MODEL_DEFINITIONS[0].capabilities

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
  'qwen4-35b-a3b': true,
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

const toDiscovered = (definition: ModelDefinition): CapabilityModelShape => ({
  id: definition.id,
  name: definition.name,
  ownedBy: 'gemo',
  ready: true,
  contextLength: definition.capabilities.contextWindow,
  maxOutputTokens: definition.capabilities.maxOutputTokens,
  inputModalities:
    definition.capabilities.vision === 'supported' ? ['text', 'image'] : ['text'],
  outputModalities: ['text'],
  streaming: true,
  pricing: { prompt: null, cachedPrompt: null, completion: null },
  rateLimitPerMinute: null,
})

/** Snapshot of the built-in Gemo Cloud catalog (consumed by the provider store). */
export const gemoCloudDiscoveredModels = (): CapabilityModelShape[] =>
  GEMO_CLOUD_MODEL_DEFINITIONS.map(toDiscovered)

/** Compatibility export for older call sites: the default model snapshot. */
export const gemoCloudDiscoveredModel = (): CapabilityModelShape =>
  toDiscovered(GEMO_CLOUD_MODEL_DEFINITIONS[0])
