import { create } from 'zustand'
import { buildCapabilityKey, getCapability, setCapability } from '../providers/capabilityCache.js'
import type {
  EffortLevel,
  ModelReasoningCapabilities,
  OffStrategy,
  ReasoningCapabilityContext,
  ReasoningDialect,
  ReasoningField,
  ReasoningProtocol,
} from './types.js'

export type { EffortLevel } from './types.js'

export const EFFORT_LEVEL_KEYS: Record<EffortLevel, string> = {
  minimal: 'modelEffortMinimal',
  low: 'modelEffortLow',
  medium: 'modelEffortMedium',
  high: 'modelEffortHigh',
  xhigh: 'modelEffortXHigh',
  max: 'modelEffortMax',
}

/**
 * Model Capability Resolver.
 *
 * Facts come from one of three places, in this order:
 *  1. an explicit model override (deployment-probed),
 *  2. a documented family rule (vendor protocol),
 *  3. unknown — no reasoning effort is granted to an unknown model.
 *
 * Learned server receipts (a real 400/422 rejection or a real success) can
 * refine or disable a capability per provider+model, with a 30-day TTL.
 */

const MINIMAL_LOW_MEDIUM_HIGH: EffortLevel[] = ['minimal', 'low', 'medium', 'high']
const LOW_MEDIUM_HIGH: EffortLevel[] = ['low', 'medium', 'high']
const LOW_HIGH: EffortLevel[] = ['low', 'high']
// Live-verified on discovery-api (2026-12-16): low, high, xhigh, max, and none
// are accepted; medium/minimal are rejected with 400.
const DEEPSEEK_V41: EffortLevel[] = ['low', 'high', 'xhigh', 'max']
const GPT51: EffortLevel[] = ['low', 'medium', 'high']
const GPT52: EffortLevel[] = ['low', 'medium', 'high', 'xhigh']
const CLAUDE_ADAPTIVE_46: EffortLevel[] = ['low', 'medium', 'high', 'max']
const CLAUDE_ADAPTIVE_47: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
const GPT_OSS: EffortLevel[] = ['low', 'medium', 'high']

type CapabilityOverride = Partial<
  Omit<ModelReasoningCapabilities, 'modelId' | 'source'>
> & {
  family: string
  protocol?: ReasoningProtocol
  dialect: ReasoningDialect
  supportsThinking: boolean
}

const FIELDS_OPENAI: ReasoningField[] = [
  'reasoning_content',
  'reasoning',
  'reasoning_text',
  'thinking',
]
const FIELDS_ANTHROPIC: ReasoningField[] = ['thinking_blocks', 'thinking', 'signature']
const FIELDS_GEMINI: ReasoningField[] = ['thought', 'thinking']

const openAiCompat = (
  family: string,
  efforts: readonly EffortLevel[],
  extra: Partial<CapabilityOverride> = {}
): CapabilityOverride => ({
  family,
  protocol: 'openai-chat',
  dialect: 'openai-compatible',
  supportsThinking: true,
  canDisable: true,
  offStrategy: 'omit',
  efforts,
  supportsBudget: false,
  adaptiveThinking: false,
  supportsStreaming: true,
  fields: FIELDS_OPENAI,
  alwaysThinks: false,
  ...extra,
})

const MODEL_OVERRIDES: Record<string, CapabilityOverride> = {
  'gemo-2.7': openAiCompat('deepseek', DEEPSEEK_V41, {
    dialect: 'deepseek',
    offStrategy: 'thinking-disabled',
    fields: ['reasoning_content', 'reasoning', 'reasoning_text'],
  }),
  'deepseek-v4.1-flash-1017': openAiCompat('deepseek', DEEPSEEK_V41, {
    dialect: 'deepseek',
    offStrategy: 'thinking-disabled',
    fields: ['reasoning_content', 'reasoning', 'reasoning_text'],
  }),
  // v3.2 — DeepSeek V4.1 Flash 1214 (ModelScope): نفس عائلة 1017 —
  // reasoning_content + مستويات الجهد نفسها (موثّق من العائلة والاختبار الحي).
  'deepseek-v4.1-flash-1214': openAiCompat('deepseek', DEEPSEEK_V41, {
    dialect: 'deepseek',
    offStrategy: 'thinking-disabled',
    fields: ['reasoning_content', 'reasoning', 'reasoning_text'],
  }),
  // v3.1 — نماذج Coarena Model API (مستويات الجهد موثّقة من
  // GET /api/v1/models مباشرة 2026-12-24): luna/terra/sol-1 من none إلى
  // xhigh، وsol-2 من low إلى max. لغة OpenAI القياسية reasoning_effort.
  'gpt-6-luna': openAiCompat('openai', GPT52),
  'gpt-6-1-terra': openAiCompat('openai', GPT52),
  'gpt-6-1-sol': openAiCompat('openai', GPT52),
  'gpt-6-2-sol': openAiCompat('openai', CLAUDE_ADAPTIVE_47),
  'atria-dawn': openAiCompat('atria-dawn', MINIMAL_LOW_MEDIUM_HIGH),
  'atria-dawn-preview': openAiCompat('atria-dawn', MINIMAL_LOW_MEDIUM_HIGH),
  'kimi-k3.1-pro': openAiCompat('kimi', MINIMAL_LOW_MEDIUM_HIGH, {
    dialect: 'moonshot',
    canDisable: false,
    offStrategy: 'unsupported',
    alwaysThinks: true,
    constraint:
      'Kimi K3.1 Pro has no off switch: reasoning stays available. Choose Minimal for the shortest reasoning.',
  }),
  'qwen3.8-27b': openAiCompat('qwen', LOW_MEDIUM_HIGH, {
    dialect: 'alibaba',
    offStrategy: 'enable-thinking-false',
    fields: ['reasoning_content', 'reasoning', 'reasoning_text', 'thinking'],
  }),
  // v3.0 — Qwen4-35B-A3B (موثّق في بطاقة النموذج): مستويات التفكير
  // "xhigh", "high", "low", "off" (الافتراضي high)، ومفتاح
  // enable_thinking=False مطابق لـ reasoning_effort="off".
  'qwen4-35b-a3b': openAiCompat('qwen', ['low', 'high', 'xhigh'], {
    dialect: 'alibaba',
    offStrategy: 'enable-thinking-false',
    fields: ['reasoning_content', 'reasoning', 'reasoning_text', 'thinking'],
  }),
  'agents-a1': openAiCompat('agents', MINIMAL_LOW_MEDIUM_HIGH),
  'sage-a1.5': openAiCompat('sage', MINIMAL_LOW_MEDIUM_HIGH),
  'sage-a1.5-taiyi': openAiCompat('sage', [], {
    canDisable: true,
    offStrategy: 'omit',
    supportsThinking: false,
  }),
  'sage-s2.1-flash': openAiCompat('sage', LOW_HIGH, {
    canDisable: false,
    offStrategy: 'unsupported',
    alwaysThinks: true,
  }),
  'intern-s2': openAiCompat('intern', LOW_MEDIUM_HIGH),
}

const unsupported = (
  modelId: string,
  family: string,
  dialect: ReasoningDialect = 'openai-compatible',
  protocol: ReasoningProtocol = 'openai-chat'
): ModelReasoningCapabilities => ({
  modelId,
  family,
  protocol,
  dialect,
  supportsThinking: false,
  canDisable: true,
  offStrategy: 'omit',
  efforts: [],
  supportsBudget: false,
  adaptiveThinking: false,
  supportsStreaming: true,
  fields: [],
  alwaysThinks: false,
  source: 'unknown',
})

/* -------------------------------------------------------------------------- */
/* Documented family rules (vendor protocols)                                 */
/* -------------------------------------------------------------------------- */

type ClaudeInfo = { family: string; major: number; minor: number }

const parseClaude = (id: string): ClaudeInfo | null => {
  const familyFirst = /(?:claude-)?(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[.-](\d+))?/i.exec(id)
  const versionFirst = /claude-(\d+)(?:[.-](\d+))?-(opus|sonnet|haiku|fable|mythos)/i.exec(id)
  if (!familyFirst && !versionFirst) {
    return null
  }
  const family = (familyFirst?.[1] ?? versionFirst?.[3] ?? '').toLowerCase()
  const major = Number(familyFirst?.[2] ?? versionFirst?.[1])
  const minor = Number(familyFirst?.[3] ?? versionFirst?.[2] ?? 0)
  return { family, major, minor }
}

const claudeCapabilities = (id: string): ModelReasoningCapabilities | null => {
  const info = parseClaude(id)
  if (!info) {
    return null
  }
  const always = info.family === 'fable' || info.family === 'mythos' || id.includes('mythos-preview')
  const base: ModelReasoningCapabilities = {
    modelId: id,
    family: 'claude',
    protocol: 'anthropic-messages',
    dialect: 'anthropic',
    supportsThinking: true,
    canDisable: !always,
    offStrategy: 'thinking-disabled',
    efforts: [],
    supportsBudget: true,
    thinkingBudget: { min: 1024, max: 32000 },
    adaptiveThinking: false,
    supportsStreaming: true,
    fields: FIELDS_ANTHROPIC,
    alwaysThinks: always,
    source: 'registry',
    ...(always
      ? {
          constraint:
            'This Claude model always reasons. It has no off switch; use a lower effort level to shorten reasoning.',
        }
      : {}),
  }
  // Claude 3.5 / 3.0 and older: no extended thinking.
  if (info.major < 3 || (info.major === 3 && info.minor < 7)) {
    return unsupported(id, 'claude', 'anthropic', 'anthropic-messages')
  }
  // Claude 3.7 and 4.0–4.5: manual extended thinking with a token budget.
  if (info.major === 3 || (info.major === 4 && info.minor < 6)) {
    return base
  }
  // Claude 4.6+: adaptive thinking + effort levels.
  return {
    ...base,
    adaptiveThinking: true,
    efforts:
      info.major === 4 && info.minor === 6 ? CLAUDE_ADAPTIVE_46 : CLAUDE_ADAPTIVE_47,
    source: 'registry',
  }
}

const openAiFamily = (id: string): ModelReasoningCapabilities | null => {
  const base = (
    family: string,
    efforts: EffortLevel[],
    extra: Partial<CapabilityOverride> = {}
  ): ModelReasoningCapabilities => ({
    modelId: id,
    family,
    protocol: 'openai-chat',
    dialect: 'openai',
    supportsThinking: true,
    canDisable: false,
    offStrategy: 'unsupported',
    efforts,
    supportsBudget: false,
    adaptiveThinking: false,
    supportsStreaming: true,
    fields: FIELDS_OPENAI,
    alwaysThinks: true,
    source: 'registry',
    ...extra,
  })

  // GPT-5.2+ adds xhigh and accepts none (off) on the chat protocol.
  if (/^gpt-5\.(?:[2-9]|\d{2,})/i.test(id)) {
    return base('openai-gpt5', GPT52, {
      canDisable: true,
      offStrategy: 'none-effort',
      alwaysThinks: false,
    })
  }
  // GPT-5.1 replaced minimal with none (a real off switch).
  if (/^gpt-5\.1/i.test(id)) {
    return base('openai-gpt5', GPT51, {
      canDisable: true,
      offStrategy: 'none-effort',
      alwaysThinks: false,
    })
  }
  if (/^gpt-5-pro/i.test(id)) {
    return base('openai-gpt5-pro', ['high'], {
      constraint: 'GPT-5 Pro always reasons at high effort; it has no off switch.',
    })
  }
  if (/^gpt-5[.-]?codex/i.test(id)) {
    return base('openai-gpt5-codex', ['low', 'medium', 'high'], {
      constraint: 'GPT-5 Codex is a reasoning model with no off switch.',
    })
  }
  if (/^gpt-5/i.test(id)) {
    return base('openai-gpt5', MINIMAL_LOW_MEDIUM_HIGH, {
      constraint:
        'GPT-5 is a reasoning model with no off switch. Choose Minimal for the fastest, shortest reasoning.',
    })
  }
  if (/^gpt-6/i.test(id)) {
    return base('openai-gpt6', GPT52, {
      canDisable: true,
      offStrategy: 'none-effort',
      alwaysThinks: false,
    })
  }
  if (/^gpt-oss/i.test(id)) {
    return base('openai-oss', GPT_OSS, {
      constraint: 'GPT-OSS is a reasoning model with no off switch.',
    })
  }
  if (/^(o[134](-|$)|o1-preview|o1-mini)/i.test(id)) {
    return base('openai-o', LOW_MEDIUM_HIGH, {
      constraint:
        'OpenAI o-series always reasons; it has no off switch. Choose Low for the shortest reasoning.',
    })
  }
  return null
}

const ruleCapabilities = (id: string): ModelReasoningCapabilities | null => {
  // Explicit per-deployment overrides win over every rule.
  const override = MODEL_OVERRIDES[id]
  if (override) {
    const supports = override.supportsThinking !== false
    return {
      modelId: id,
      family: override.family,
      protocol: override.protocol ?? 'openai-chat',
      dialect: override.dialect,
      supportsThinking: supports,
      canDisable: override.canDisable ?? true,
      offStrategy: override.offStrategy ?? 'omit',
      efforts: supports ? (override.efforts ?? []) : [],
      supportsBudget: override.supportsBudget ?? false,
      ...(override.thinkingBudget ? { thinkingBudget: override.thinkingBudget } : {}),
      adaptiveThinking: override.adaptiveThinking ?? false,
      supportsStreaming: override.supportsStreaming ?? true,
      fields: override.fields ?? (supports ? FIELDS_OPENAI : []),
      alwaysThinks: override.alwaysThinks ?? false,
      ...(override.constraint ? { constraint: override.constraint } : {}),
      source: 'override',
    }
  }

  const claude = claudeCapabilities(id)
  if (claude) {
    return claude
  }
  const openai = openAiFamily(id)
  if (openai) {
    return openai
  }

  // Anthropic-compatible open families (Kimi / Qwen / GLM via /messages).
  if (/^(kimi|moonshot)/i.test(id)) {
    return {
      modelId: id,
      family: 'kimi',
      protocol: 'openai-chat',
      dialect: 'moonshot',
      supportsThinking: true,
      canDisable: /^kimi[-.]?k2[.-]?[56]/i.test(id),
      offStrategy: /^kimi[-.]?k2[.-]?[56]/i.test(id) ? 'thinking-disabled' : 'unsupported',
      efforts: /kimi[-.]?k3/i.test(id) ? ['low', 'high', 'max'] : LOW_MEDIUM_HIGH,
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: FIELDS_OPENAI,
      alwaysThinks: !/^kimi[-.]?k2[.-]?[56]/i.test(id),
      ...(/^kimi[-.]?k3/i.test(id)
        ? { constraint: 'This Kimi model exposes no off switch; lower the effort to shorten reasoning.' }
        : {}),
      source: 'registry',
    }
  }
  if (/^(qwen3|qwen-?3)/i.test(id)) {
    return {
      modelId: id,
      family: 'qwen',
      protocol: 'openai-chat',
      dialect: 'alibaba',
      supportsThinking: true,
      canDisable: true,
      offStrategy: 'enable-thinking-false',
      efforts: LOW_MEDIUM_HIGH,
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: ['reasoning_content', 'reasoning', 'reasoning_text', 'thinking'],
      alwaysThinks: false,
      source: 'registry',
    }
  }
  // v3.0 — عائلة Qwen4: مستويات xhigh/high/low/off حسب البطاقة الرسمية.
  if (/^qwen(4|-4)/i.test(id)) {
    return {
      modelId: id,
      family: 'qwen',
      protocol: 'openai-chat',
      dialect: 'alibaba',
      supportsThinking: true,
      canDisable: true,
      offStrategy: 'enable-thinking-false',
      efforts: ['low', 'high', 'xhigh'],
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: ['reasoning_content', 'reasoning', 'reasoning_text', 'thinking'],
      alwaysThinks: false,
      source: 'registry',
    }
  }
  if (/^qwen(2|-2)/i.test(id)) {
    return unsupported(id, 'qwen')
  }
  if (/^(glm-[4-9](\.[5-9])?|glm-?5)/i.test(id)) {
    const latest = /^glm-?(?:5\.[3-9]|[6-9])/i.test(id)
    return {
      modelId: id,
      family: 'glm',
      protocol: 'openai-chat',
      dialect: 'zai',
      supportsThinking: true,
      canDisable: true,
      offStrategy: 'thinking-disabled',
      efforts: latest ? ['low', 'high', 'max'] : LOW_MEDIUM_HIGH,
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: FIELDS_OPENAI,
      alwaysThinks: false,
      source: 'registry',
    }
  }
  if (/^glm(-3|-4)?($|-chat|-4(-air|-flash|-plus|-x)?$)/i.test(id)) {
    return unsupported(id, 'glm')
  }
  if (/^(deepseek-)?r1/i.test(id) || /-reasoner$/i.test(id)) {
    return {
      modelId: id,
      family: 'deepseek-r1',
      protocol: 'openai-chat',
      dialect: 'deepseek',
      supportsThinking: true,
      canDisable: false,
      offStrategy: 'unsupported',
      efforts: [],
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: FIELDS_OPENAI,
      alwaysThinks: true,
      constraint: 'This reasoning model always thinks; it has no off switch.',
      source: 'registry',
    }
  }
  if (/^deepseek-(chat|v[2-9](\.[0-9])?|pro)/i.test(id)) {
    return {
      modelId: id,
      family: 'deepseek',
      protocol: 'openai-chat',
      dialect: 'deepseek',
      supportsThinking: true,
      canDisable: true,
      offStrategy: 'thinking-disabled',
      efforts: /deepseek-(chat|v[2-3])/i.test(id) ? LOW_HIGH : DEEPSEEK_V41,
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: ['reasoning_content', 'reasoning', 'reasoning_text'],
      alwaysThinks: false,
      source: 'registry',
    }
  }
  if (/^(agents-|atria|sage-|intern-?s)/i.test(id)) {
    return {
      modelId: id,
      family: 'gemo-family',
      protocol: 'openai-chat',
      dialect: 'openai-compatible',
      supportsThinking: true,
      canDisable: true,
      offStrategy: 'omit',
      efforts: /^intern-?s|^atria/i.test(id) ? LOW_MEDIUM_HIGH : MINIMAL_LOW_MEDIUM_HIGH,
      supportsBudget: false,
      adaptiveThinking: false,
      supportsStreaming: true,
      fields: FIELDS_OPENAI,
      alwaysThinks: false,
      source: 'registry',
    }
  }
  if (/^grok-[34]/i.test(id)) {
    return openAiCompat('grok', ['low', 'high'], { dialect: 'openai-compatible' }) as ModelReasoningCapabilities
  }
  if (/^gemini-(?:2\.5|3|4|helium)/i.test(id)) {
    const isLevelBased = /^gemini-(?:3|4|helium)/i.test(id)
    const isPro = /pro/i.test(id)
    return {
      modelId: id,
      family: 'gemini',
      protocol: 'gemini-native',
      dialect: 'gemini',
      supportsThinking: true,
      canDisable: !isLevelBased && !isPro,
      offStrategy: isLevelBased || isPro ? 'unsupported' : 'thinking-budget-zero',
      efforts: isLevelBased ? MINIMAL_LOW_MEDIUM_HIGH : LOW_MEDIUM_HIGH,
      supportsBudget: !isLevelBased,
      ...(isLevelBased ? {} : { thinkingBudget: { min: 0, max: isPro ? 32768 : 24576 } }),
      adaptiveThinking: isLevelBased,
      supportsStreaming: true,
      fields: FIELDS_GEMINI,
      alwaysThinks: isLevelBased || isPro,
      ...(isLevelBased || isPro
        ? {
            constraint:
              'This Gemini model uses built-in thinking; choose a lower level to shorten reasoning.',
          }
        : {}),
      source: 'registry',
    }
  }
  if (/^(grok(-2|$)|claude-3-5|claude-3-haiku|gemini-(1|2\.0|2$)|llama|mistral|mixtral|gpt-4|gpt-3)/i.test(id)) {
    return unsupported(id, 'non-reasoning')
  }
  // An unknown model does NOT get reasoning effort automatically.
  return null
}

const normalizeId = (modelId: string): string => {
  const lower = modelId.trim().toLowerCase()
  const withoutRoute = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
  return withoutRoute.replace(/:(free|beta|extended|thinking)$/i, '')
}

/* -------------------------------------------------------------------------- */
/* Learned server receipts (per provider+model, 30-day TTL)                    */
/* -------------------------------------------------------------------------- */

const UNSUPPORTED_KEY = 'chat-demo:effort-unsupported'
const EFFORT_VALUE_TTL_MS = 30 * 24 * 60 * 60 * 1000

const readUnsupported = (): Record<string, true> => {
  try {
    const raw = localStorage.getItem(UNSUPPORTED_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw)
    return typeof value === 'object' && value !== null ? (value as Record<string, true>) : {}
  } catch {
    return {}
  }
}

const writeUnsupported = (map: Record<string, true>) => {
  try {
    localStorage.setItem(UNSUPPORTED_KEY, JSON.stringify(map))
  } catch {
  }
}

type CapabilityState = { effortUnsupported: Record<string, true> }

export const useModelCapabilities = create<CapabilityState>(() => ({
  effortUnsupported: readUnsupported(),
}))

const capabilityId = (providerId: string, modelId: string) => `${providerId}::${modelId}`

const paramCacheKey = (providerId: string, modelId: string, capability = 'reasoning_effort') =>
  buildCapabilityKey({ providerId, modelId, endpoint: 'provider-default', capability })

const effortValueKey = (providerId: string, modelId: string, value: string) =>
  buildCapabilityKey({
    providerId,
    modelId,
    endpoint: 'provider-default',
    capability: `reasoning_effort:${value}`,
  })

export const markEffortUnsupported = (providerId: string, modelId: string) => {
  const key = capabilityId(providerId, modelId)
  setCapability(paramCacheKey(providerId, modelId), 'unsupported')
  if (useModelCapabilities.getState().effortUnsupported[key]) {
    return
  }
  useModelCapabilities.setState((state) => {
    const map: Record<string, true> = { ...state.effortUnsupported, [key]: true }
    writeUnsupported(map)
    return { effortUnsupported: map }
  })
}

export const markEffortValueUnsupported = (providerId: string, modelId: string, value: string) => {
  setCapability(effortValueKey(providerId, modelId, value), 'unsupported', {
    ttlMs: EFFORT_VALUE_TTL_MS,
  })
}

export const markEffortValueSupported = (providerId: string, modelId: string, value: string) => {
  setCapability(effortValueKey(providerId, modelId, value), 'supported', {
    ttlMs: EFFORT_VALUE_TTL_MS,
  })
}

/** null = unknown (not tried yet); true/false = learned fact. */
export const isEffortValueSupported = (
  providerId: string,
  modelId: string,
  value: string
): boolean | null => {
  const cached = getCapability(effortValueKey(providerId, modelId, value))
  return cached === 'supported' ? true : cached === 'unsupported' ? false : null
}

export const markEffortParamSupported = (providerId: string, modelId: string) => {
  const key = capabilityId(providerId, modelId)
  setCapability(paramCacheKey(providerId, modelId), 'supported', { ttlMs: EFFORT_VALUE_TTL_MS })
  if (useModelCapabilities.getState().effortUnsupported[key]) {
    useModelCapabilities.setState((state) => {
      const map = { ...state.effortUnsupported }
      delete map[key]
      writeUnsupported(map)
      return { effortUnsupported: map }
    })
  }
}

export const isEffortUnsupported = (providerId: string, modelId: string): boolean => {
  const cached = getCapability(paramCacheKey(providerId, modelId))
  if (cached === 'unsupported') {
    return true
  }
  if (cached === 'supported') {
    return false
  }
  return useModelCapabilities.getState().effortUnsupported[capabilityId(providerId, modelId)] === true
}

/** Learned rejection of a provider-specific reasoning param (`thinking`, `enable_thinking`).
 * v2 key: receipts written by older broad rejection matching are ignored, so a
 * poisoned receipt can never keep thinking ON after the user switched it off. */
const reasoningParamCapabilityKey = (param: string) => `reasoning_param:v2:${param}`

export const markReasoningParamUnsupported = (
  providerId: string,
  modelId: string,
  param: string
) => {
  setCapability(paramCacheKey(providerId, modelId, reasoningParamCapabilityKey(param)), 'unsupported', {
    ttlMs: EFFORT_VALUE_TTL_MS,
  })
}

export const markReasoningParamSupported = (
  providerId: string,
  modelId: string,
  param: string
) => {
  setCapability(paramCacheKey(providerId, modelId, reasoningParamCapabilityKey(param)), 'supported', {
    ttlMs: EFFORT_VALUE_TTL_MS,
  })
}

export const isReasoningParamUnsupported = (
  providerId: string,
  modelId: string,
  param: string
): boolean =>
  getCapability(paramCacheKey(providerId, modelId, reasoningParamCapabilityKey(param))) ===
  'unsupported'

/** Raw table resolution, before provider/learned adjustments. */
export const resolveModelReasoningCapabilities = (
  model: pick_model_input,
  context?: { providerId?: string; providerKind?: string; baseUrl?: string }
): ModelReasoningCapabilities => {
  const id = normalizeId(model.id)

  // Detect native Anthropic endpoints even when the model id is unusual.
  // An explicit provider endpoint that is NOT Anthropic means the Claude model
  // is served through an OpenAI-compatible gateway: use that dialect instead.
  const hasEndpointContext = Boolean(context?.providerKind || context?.baseUrl)
  const nativeAnthropic =
    context?.providerKind === 'anthropic' ||
    (context?.baseUrl ? /api\.anthropic\.com|\/anthropic/i.test(context.baseUrl) : false)
  const nativeGemini =
    context?.providerKind === 'gemini' ||
    (context?.baseUrl
      ? /generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com/i.test(context.baseUrl) &&
        !/\/openai/i.test(context.baseUrl)
      : false)
  const nativeResponses =
    context?.providerKind === 'openai-responses' ||
    (context?.baseUrl ? /\/responses(\/|\?|$)/i.test(context.baseUrl) : false)

  const resolved = ruleCapabilities(id) ?? unsupported(model.id, 'unknown')

  let base: ModelReasoningCapabilities = resolved
  if (resolved.protocol === 'anthropic-messages') {
    if (nativeAnthropic) {
      base = {
        ...resolved,
        dialect: 'anthropic',
        fields: resolved.supportsThinking ? FIELDS_ANTHROPIC : [],
      }
    } else if (hasEndpointContext) {
      // Claude through an OpenAI-compatible gateway (OpenRouter, LiteLLM, ...).
      base = {
        ...resolved,
        protocol: nativeResponses ? 'openai-responses' : 'openai-chat',
        dialect: nativeResponses ? 'openai-responses' : 'openai-compatible',
        // Anthropic-only fields (thinking:{type:disabled}, thinking blocks) are
        // not valid in a generic chat gateway: never send them there.
        offStrategy: 'omit',
        fields: resolved.supportsThinking ? FIELDS_OPENAI : [],
      }
    }
  } else if (resolved.protocol === 'gemini-native') {
    if (nativeGemini) {
      base = {
        ...resolved,
        dialect: 'gemini',
        fields: resolved.supportsThinking ? FIELDS_GEMINI : [],
      }
    } else if (hasEndpointContext) {
      // Gemini routed through an OpenAI-compatible endpoint (OpenRouter, /openai, etc.).
      base = {
        ...resolved,
        protocol: nativeResponses ? 'openai-responses' : 'openai-chat',
        dialect: nativeResponses ? 'openai-responses' : 'openai-compatible',
        offStrategy: resolved.canDisable ? 'none-effort' : 'omit',
        supportsBudget: false,
        adaptiveThinking: false,
        fields: resolved.supportsThinking ? FIELDS_OPENAI : [],
      }
    }
  } else if (nativeAnthropic && resolved.supportsThinking) {
    // Non-Claude model on an Anthropic-compatible endpoint.
    base = {
      ...resolved,
      protocol: 'anthropic-messages',
      dialect: 'anthropic',
      fields: FIELDS_ANTHROPIC,
    }
  } else if (nativeGemini && resolved.supportsThinking) {
    base = {
      ...resolved,
      protocol: 'gemini-native',
      dialect: 'gemini',
      fields: FIELDS_GEMINI,
    }
  } else if (nativeResponses && resolved.supportsThinking) {
    base = {
      ...resolved,
      protocol: 'openai-responses',
      dialect: 'openai-responses',
      fields: FIELDS_OPENAI,
    }
  }

  // Output modalities: image-only models do not expose chat reasoning controls.
  if ((model.outputModalities ?? []).includes('image') && !(model.outputModalities ?? []).includes('text')) {
    return { ...base, supportsThinking: false, efforts: [], canDisable: true, offStrategy: 'omit', alwaysThinks: false, constraint: undefined }
  }

  return base
}

type pick_model_input = ReasoningCapabilityContext['model']

/** Public resolver: table + learned provider adjustments. */
export const resolveReasoningCapabilities = (
  context: ReasoningCapabilityContext
): ModelReasoningCapabilities => {
  const base = resolveModelReasoningCapabilities(context.model, context)
  const providerId = context.providerId ?? ''
  if (!base.supportsThinking) {
    return base
  }

  // Coarse learned rejection: the provider rejected every reasoning_effort value.
  let efforts = [...base.efforts]
  if (providerId && isEffortUnsupported(providerId, context.model.id)) {
    efforts = []
  } else if (providerId) {
    efforts = efforts.filter(
      (level) => isEffortValueSupported(providerId, context.model.id, level) !== false
    )
  }

  // Learned rejection of a disable field: use the dialect's other real off
  // switch when one exists (DeepSeek: thinking disabled <-> reasoning_effort
  // "none"), otherwise report an honest "no off switch" instead of omitting
  // the field and letting the provider reason silently.
  let offStrategy: OffStrategy = base.offStrategy
  let canDisable = base.canDisable
  let alwaysThinks = base.alwaysThinks
  let constraint = base.constraint
  const markNoOffSwitch = () => {
    canDisable = false
    offStrategy = 'unsupported'
    alwaysThinks = true
    constraint =
      'The provider rejected the off switch for this model; thinking stays on. Lower the effort to shorten reasoning.'
  }
  if (providerId && base.canDisable) {
    const rejectedThinking = isReasoningParamUnsupported(
      providerId,
      context.model.id,
      'thinking'
    )
    const rejectedEnable = isReasoningParamUnsupported(
      providerId,
      context.model.id,
      'enable_thinking'
    )
    const rejectedNone =
      isEffortValueSupported(providerId, context.model.id, 'none') === false
    if (offStrategy === 'thinking-disabled' && rejectedThinking) {
      if (base.dialect === 'deepseek' && !rejectedNone) {
        offStrategy = 'none-effort'
      } else {
        markNoOffSwitch()
      }
    } else if (offStrategy === 'none-effort' && rejectedNone) {
      if (base.dialect === 'deepseek' && !rejectedThinking) {
        offStrategy = 'thinking-disabled'
      } else {
        markNoOffSwitch()
      }
    } else if (offStrategy === 'enable-thinking-false' && rejectedEnable) {
      markNoOffSwitch()
    }
  }

  if (!base.canDisable) {
    // Keep the model's honest "no off switch" fact even when efforts are learned.
    canDisable = false
  }

  return {
    ...base,
    efforts,
    offStrategy,
    canDisable,
    alwaysThinks,
    constraint,
  }
}

/* -------------------------------------------------------------------------- */
/* Compatibility helpers (used by UI — one answer for every screen)            */
/* -------------------------------------------------------------------------- */

type ProviderContextHint = { providerKind?: string; baseUrl?: string }

type CapabilityModelInput = {
  id: string
  outputModalities?: string[]
  contextLength?: number | null
  maxOutputTokens?: number | null
}

export const getSupportedEfforts = (
  providerId: string,
  model: CapabilityModelInput,
  context?: ProviderContextHint
): EffortLevel[] => [
  ...resolveReasoningCapabilities({
    providerId,
    providerKind: context?.providerKind,
    baseUrl: context?.baseUrl,
    model,
  }).efforts,
]

export const supportsThinking = (
  provider: { id: string; kind?: string; baseUrl?: string } | undefined,
  model: CapabilityModelInput | null | undefined
): boolean => {
  if (!provider || !model) {
    return false
  }
  return resolveReasoningCapabilities({
    providerId: provider.id,
    providerKind: provider.kind,
    baseUrl: provider.baseUrl,
    model,
  }).supportsThinking
}

export const canDisableThinking = (
  providerId: string,
  model: CapabilityModelInput,
  context?: ProviderContextHint
): boolean =>
  resolveReasoningCapabilities({
    providerId,
    providerKind: context?.providerKind,
    baseUrl: context?.baseUrl,
    model,
  }).canDisable

export const getValidEffort = (
  providerId: string,
  model: CapabilityModelInput,
  effort: EffortLevel | undefined,
  context?: ProviderContextHint
): EffortLevel | undefined => {
  if (effort === undefined) {
    return undefined
  }
  const supported = getSupportedEfforts(providerId, model, context)
  return supported.includes(effort) ? effort : undefined
}
