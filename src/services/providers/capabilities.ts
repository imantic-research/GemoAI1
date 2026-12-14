import { create } from 'zustand'
import type { DiscoveredModel } from './types.js'
import { buildCapabilityKey, getCapability, setCapability } from './capabilityCache.js'

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high'

export const EFFORT_LEVEL_KEYS: Record<EffortLevel, string> = {
  minimal: 'modelEffortMinimal',
  low: 'modelEffortLow',
  medium: 'modelEffortMedium',
  high: 'modelEffortHigh',
}

export const EFFORT_LEVEL_ICONS: Record<EffortLevel, string> = {
  minimal: 'feather',
  low: 'feather',
  medium: 'wind',
  high: 'flame',
}

const LOW_MEDIUM_HIGH: EffortLevel[] = ['low', 'medium', 'high']
const MINIMAL_LOW_MEDIUM_HIGH: EffortLevel[] = ['minimal', 'low', 'medium', 'high']
const LOW_HIGH: EffortLevel[] = ['low', 'high']

const MODEL_EFFORT_OVERRIDES: Record<string, EffortLevel[] | null> = {
  'gemo-2.7': LOW_HIGH, // same live engine: deepseek-v4.1-flash-1017
  'agents-a1': MINIMAL_LOW_MEDIUM_HIGH,
  'atria-dawn': MINIMAL_LOW_MEDIUM_HIGH,
  'atria-dawn-preview': MINIMAL_LOW_MEDIUM_HIGH,
  'sage-a1.5': MINIMAL_LOW_MEDIUM_HIGH,
  'sage-a1.5-taiyi': null,
  'sage-s2.1-flash': LOW_HIGH,
  'deepseek-v4.1-flash-1017': LOW_HIGH,
  'glm-5.3': MINIMAL_LOW_MEDIUM_HIGH,
  'intern-s2': LOW_MEDIUM_HIGH, // minimal → 422
  'kimi-k3.1-pro': MINIMAL_LOW_MEDIUM_HIGH,
  'qwen3.8-27b': LOW_MEDIUM_HIGH,
}

const EFFORT_RULES: { re: RegExp; levels: EffortLevel[] | null }[] = [
  { re: /^(o[134](-|$)|o1-preview|o1-mini)/, levels: LOW_MEDIUM_HIGH },
  { re: /^(gpt-5|gpt-6)/, levels: MINIMAL_LOW_MEDIUM_HIGH },
  { re: /^gpt(-4(\.5)?|-4o|-4\.1)?(-mini|-turbo)?(-preview)?$/, levels: null },
  { re: /^gpt-oss/, levels: LOW_MEDIUM_HIGH },
  { re: /^(qwen3|qwen-?3)/, levels: LOW_MEDIUM_HIGH },
  { re: /^qwen(2|-2)/, levels: null },
  { re: /^(glm-[4-9](\.[5-9])?|glm-?5)/, levels: LOW_MEDIUM_HIGH },
  { re: /^glm(-3|-4)?($|-chat|-4(-air|-flash|-plus|-x)?$)/, levels: null },
  { re: /^kimi/, levels: LOW_MEDIUM_HIGH },
  { re: /^agents-/i, levels: LOW_MEDIUM_HIGH },
  { re: /^atria/i, levels: LOW_MEDIUM_HIGH },
  { re: /^sage-/i, levels: LOW_MEDIUM_HIGH },
  { re: /^intern-?s/, levels: LOW_MEDIUM_HIGH },
  { re: /^(deepseek-)?r1/, levels: null },
  { re: /-reasoner$/, levels: null },
  { re: /^deepseek-(chat|v[23](\.[0-9])?|pro)/, levels: null },
  { re: /^grok-[34]/, levels: ['low', 'high'] },
  { re: /^grok(-2|$)/, levels: null },
  { re: /^claude/, levels: null },
  { re: /^gemini/, levels: null },
  { re: /^(llama|mistral|mixtral)/, levels: null },
]

export const exactEffortOverride = (modelId: string): EffortLevel[] | null | undefined => {
  const exact = MODEL_EFFORT_OVERRIDES[modelId.toLowerCase()]
  if (exact !== undefined) {
    return exact
  }
  for (const rule of EFFORT_RULES) {
    if (rule.re.test(modelId.toLowerCase())) {
      return rule.levels ?? null
    }
  }
  return undefined
}

export const declaredNoEffortSupport = (modelId: string): boolean => exactEffortOverride(modelId) === null

const inferEfforts = (modelId: string): EffortLevel[] => {
  const id = modelId.toLowerCase()
  const exact = MODEL_EFFORT_OVERRIDES[id]
  if (exact !== undefined) {
    return exact ?? []
  }
  for (const rule of EFFORT_RULES) {
    if (rule.re.test(id)) {
      return rule.levels ?? []
    }
  }
  return LOW_MEDIUM_HIGH
}

const UNSUPPORTED_KEY = 'chat-demo:effort-unsupported'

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

type CapabilityState = {
  effortUnsupported: Record<string, true>
}

export const useModelCapabilities = create<CapabilityState>(() => ({
  effortUnsupported: readUnsupported(),
}))

const capabilityId = (providerId: string, modelId: string) => `${providerId}::${modelId}`

export const markEffortUnsupported = (providerId: string, modelId: string) => {
  const key = capabilityId(providerId, modelId)
  const cacheKey = buildCapabilityKey({ providerId, modelId, endpoint: 'provider-default', capability: 'reasoning_effort' })
  setCapability(cacheKey, 'unsupported')
  if (useModelCapabilities.getState().effortUnsupported[key]) {
    return
  }
  useModelCapabilities.setState((state) => {
    const map: Record<string, true> = { ...state.effortUnsupported, [key]: true }
    writeUnsupported(map)
    return { effortUnsupported: map }
  })
}

/**
 * v2.2.0-update (R1) — إصلاح جذري لمشكلة «Recovering from an error» من أول رسالة:
 * بعض المزودات تقبل معاملة reasoning_effort لكنها ترفض قيمة بعينها
 * («unknown variant `none`, expected one of low/medium/high» — 400/422)،
 * وبعضها يرفض المعاملة كلها («Unsupported chat parameter»). الدلالتان مختلفتان
 * والوسم الخشن السابق كان يسمّ النموذج كله «بلا جهد تفكير» فيكسر مفتاح
 * Thinking لموديلات تدعم low/medium/high فعلًا.
 *
 * هنا نتعلّم على مستوى القيمة (value-level) بذاكرة 30 يومًا عبر capabilityCache:
 * - markEffortValueSupported/Unsupported لقيمة محددة مثل 'none'.
 * - markEffortParamSupported يوثّق أن المعاملة نفسها مقبولة، ويصلح تسميم
 *   الوسم الخشن القديم (unmarkEffortUnsupported) الذي خلّفته النسخ السابقة.
 */
const EFFORT_VALUE_TTL_MS = 30 * 24 * 60 * 60 * 1000

const effortValueKey = (providerId: string, modelId: string, value: string) =>
  buildCapabilityKey({ providerId, modelId, endpoint: 'provider-default', capability: `reasoning_effort:${value}` })

export const markEffortValueUnsupported = (providerId: string, modelId: string, value: string) => {
  setCapability(effortValueKey(providerId, modelId, value), 'unsupported', { ttlMs: EFFORT_VALUE_TTL_MS })
}

export const markEffortValueSupported = (providerId: string, modelId: string, value: string) => {
  setCapability(effortValueKey(providerId, modelId, value), 'supported', { ttlMs: EFFORT_VALUE_TTL_MS })
}

/** null = مجهول (لم نجرّب بعد) — true/false = معلومة متعلَّمة */
export const isEffortValueSupported = (providerId: string, modelId: string, value: string): boolean | null => {
  const cached = getCapability(effortValueKey(providerId, modelId, value))
  return cached === 'supported' ? true : cached === 'unsupported' ? false : null
}

export const markEffortParamSupported = (providerId: string, modelId: string) => {
  const key = capabilityId(providerId, modelId)
  const cacheKey = buildCapabilityKey({ providerId, modelId, endpoint: 'provider-default', capability: 'reasoning_effort' })
  setCapability(cacheKey, 'supported', { ttlMs: EFFORT_VALUE_TTL_MS })
  // إصلاح التسميم القديم: المعاملة مقبولة فعلًا → أزل الوسم الخشن من الخريطة الدائمة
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
  const key = buildCapabilityKey({ providerId, modelId, endpoint: 'provider-default', capability: 'reasoning_effort' })
  const cached = getCapability(key)
  if (cached === 'unsupported') {
    return true
  }
  if (cached === 'supported') {
    return false
  }
  return useModelCapabilities.getState().effortUnsupported[capabilityId(providerId, modelId)] === true
}

export const getSupportedEfforts = (
  providerId: string,
  model: { id: string; outputModalities?: string[] }
): EffortLevel[] => {
  if (isEffortUnsupported(providerId, model.id)) {
    return []
  }
  if ((model.outputModalities ?? []).includes('image')) {
    return []
  }
  return inferEfforts(model.id)
}

export const getValidEffort = (
  providerId: string,
  model: Pick<DiscoveredModel, 'id' | 'outputModalities'>,
  effort: EffortLevel | undefined
): EffortLevel | undefined => {
  if (effort === undefined) {
    return undefined
  }
  const supported = getSupportedEfforts(providerId, model)
  return supported.includes(effort) ? effort : undefined
}

export const supportsThinking = (
  provider: { id: string; kind: string } | undefined,
  model: { id: string; outputModalities?: string[] } | undefined
): boolean => {
  if (!provider) {
    return false
  }
  return model ? getSupportedEfforts(provider.id, model).length > 0 : false
}
