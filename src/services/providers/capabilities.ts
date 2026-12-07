import { create } from 'zustand'
import type { DiscoveredModel } from './types.js'
import { buildCapabilityKey, getCapability, setCapability } from './capabilityCache.js'

/**
 * 模型能力探测：推理力度（Reasoning effort）支持情况。
 *
 * 判定分三层，层层兜底，保证「菜单只显示模型真正支持的档位」：
 * 1. 已知模型家族按 id 规则给出精确档位（o 系列 / gpt-5 / qwen3 / glm / grok…）；
 * 2. 服务端实测回执：请求带 reasoning_effort 返回 400「参数不支持」时记录该模型不支持，
 *    立即隐藏力度选择并自动去掉参数重发（永不因档位断流）；
 * 3. 未知模型默认提供 low / medium / high 三档（OpenAI 兼容生态的事实标准），
 *    一旦服务端拒绝即降级到第 2 层。
 */

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high'

/** 各档位的一句话说明键（i18n） */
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

/**
 * v1.0.4 实测矩阵（2026-11-19 对官方发现服务逐模型逐一探测，每档真实请求验证）：
 * 这不是猜测 —— 每个格子在服务端都真实返回过 200（✓）或 400/422（✗）。
 * 精确匹配（小写全等）优先于家族规则，杜绝「菜单显示服务端必拒的档位」的假支持。
 */
const MODEL_EFFORT_OVERRIDES: Record<string, EffortLevel[] | null> = {
  'gemo-lite': null,
  'agents-a1': MINIMAL_LOW_MEDIUM_HIGH,
  'atria-dawn': MINIMAL_LOW_MEDIUM_HIGH,
  'atria-dawn-preview': MINIMAL_LOW_MEDIUM_HIGH,
  'sage-a1.5': MINIMAL_LOW_MEDIUM_HIGH,
  'sage-a1.5-taiyi': null, // 服务端拒绝全部 4 档（且拒绝 tools 参数 —— 纯对话模型）
  'sage-s2.1-flash': LOW_HIGH, // minimal/medium 均被拒（实测 4/4 稳定复现）
  'deepseek-v4.1-flash-1017': LOW_HIGH, // minimal/medium 被拒
  'glm-5.3': MINIMAL_LOW_MEDIUM_HIGH,
  'intern-s2': LOW_MEDIUM_HIGH, // minimal → 422
  'kimi-k3.1-pro': MINIMAL_LOW_MEDIUM_HIGH,
  'qwen3.8-27b': LOW_MEDIUM_HIGH, // minimal 被拒（服务端明示 supported: low/medium/high）
}

/**
 * 已知家族的力度档位（按 id 小写匹配，前缀或全词）。
 * null 表示该家族明确不支持 reasoning_effort（不显示选择器、不携带参数）。
 */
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

/**
 * v1.18.4 Capability Registry: قراءة مصدر الجهد الصريح للموديل —
 * undefined = لا قيدصريح (موديل مجهول للمصفوفة)؛ null = المصفوفة/القاعدة تصرّح
 * برفض كل الجهود؛ مصفوفة = الجهود المثبتة طلبًا بطلبًا.
 * هذا يميّن سجل القدرات بين supported المثبت و unknown الاسمي.
 */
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

/** v1.18.4: هل يُصرَّح (مصفوفة/قاعدة عائلية) بأن هذا الموديل لا يدعم أي جهد؟ */
export const declaredNoEffortSupport = (modelId: string): boolean => exactEffortOverride(modelId) === null

/** 按模型 id 推断档位；实测矩阵（全等）优先，其次家族规则；未匹配返回默认三档（未知模型可被实测回执纠正） */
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
  /** `${providerId}::${modelId}` -> true 表示服务端确认不支持 reasoning_effort */
  effortUnsupported: Record<string, true>
}

export const useModelCapabilities = create<CapabilityState>(() => ({
  effortUnsupported: readUnsupported(),
}))

const capabilityId = (providerId: string, modelId: string) => `${providerId}::${modelId}`

/** 服务端确认某模型不支持力度：隐藏选择器、后续请求不再携带参数 */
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

/**
 * 模型支持的力度档位（唯一入口）：
 * 空数组表示不支持（选择器隐藏、请求不带参数）。
 */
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

/** 过滤掉已保存但不在支持列表里的档位，返回有效档位 */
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

/**
 * v1.18.0 توحيد التفكير (المفتاح الواحد): هل يدعم هذا النموذج التفكير فعلًا؟
 * نظام واحد لكل النماذج — DeepSeek = مفاتيح thinking الحقيقية (enabled/disabled)،
 * ونماذج التوافق = reasoning_effort (قوة مقاسة فعليًا على الخادم). نموذج بلا دعم
 * = المفتاح يظهر معطّلًا بنص صادق، لا مفتاح وهمي ولا سلسلتا تحكم متعارضتان.
 */
export const supportsThinking = (
  provider: { id: string; kind: string } | undefined,
  model: { id: string; outputModalities?: string[] } | undefined
): boolean => {
  if (!provider) {
    return false
  }
  return model ? getSupportedEfforts(provider.id, model).length > 0 : false
}
