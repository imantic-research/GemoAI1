import type {
  EffortLevel,
  ModelReasoningCapabilities,
  ReasoningDialect,
  ReasoningProtocol,
} from './types.js'

/**
 * Provider Adapter Registry (pure request/stream field transforms).
 *
 * The reasoning controller never knows provider field names. Each adapter
 * maps a provider-neutral choice to the exact fields that provider accepts,
 * and declares which stream fields carry reasoning for that provider.
 */

export type ReasoningChoiceInput = {
  requested: boolean
  effort?: EffortLevel
  modelOutputCap?: number | null
}

export type AdapterDecision = {
  active: boolean
  forced: boolean
  mode: 'off' | 'auto' | 'effort' | 'adaptive' | 'budget'
  effort?: EffortLevel
  budgetTokens?: number
  wire: Record<string, unknown>
}

export type ProviderReasoningAdapter = {
  id: ReasoningDialect
  protocol: ReasoningProtocol
  /** Exact body fields for this provider/model. */
  requestFields: (
    capabilities: ModelReasoningCapabilities,
    choice: ReasoningChoiceInput
  ) => AdapterDecision
}

const clampBudget = (
  capabilities: ModelReasoningCapabilities,
  modelOutputCap?: number | null
): number => {
  const min = capabilities.thinkingBudget?.min ?? 1024
  const max = capabilities.thinkingBudget?.max ?? 32000
  const cap = typeof modelOutputCap === 'number' && modelOutputCap > 0 ? modelOutputCap : max
  // Anthropic requires budget_tokens < max_tokens.
  const upper = Math.max(min, Math.min(max, cap - 1024))
  return Math.min(upper, Math.max(min, Math.floor(cap / 2)))
}

const disabledFields = (
  capabilities: ModelReasoningCapabilities
): Record<string, unknown> => {
  switch (capabilities.offStrategy) {
    case 'none-effort':
      return { reasoning_effort: 'none' }
    case 'thinking-disabled':
      return { thinking: { type: 'disabled' } }
    case 'enable-thinking-false':
      return { enable_thinking: false }
    case 'thinking-budget-zero':
      return { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } }
    case 'omit':
    case 'unsupported':
    default:
      return {}
  }
}

const openAiFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput,
  opts: { includeThinkingToggle?: boolean } = {}
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return {
        active: false,
        forced: false,
        mode: 'off',
        wire: disabledFields(capabilities),
      }
    }
    return {
      active: capabilities.alwaysThinks,
      forced: capabilities.alwaysThinks,
      mode: 'off',
      wire: {},
    }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  if (effort) {
    return {
      active: true,
      forced: false,
      mode: 'effort',
      effort,
      wire: {
        reasoning_effort: effort,
        ...(opts.includeThinkingToggle ? { thinking: { type: 'enabled' } } : {}),
      },
    }
  }
  return {
    active: true,
    forced: false,
    mode: 'auto',
    wire: opts.includeThinkingToggle ? { enable_thinking: true } : {},
  }
}

const anthropicFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return {
        active: false,
        forced: false,
        mode: 'off',
        wire: disabledFields(capabilities),
      }
    }
    return {
      active: true,
      forced: true,
      mode: 'off',
      wire: capabilities.adaptiveThinking
        ? { thinking: { type: 'adaptive', display: 'summarized' } }
        : { thinking: { type: 'enabled', budget_tokens: capabilities.thinkingBudget?.max ?? 16000, display: 'summarized' } },
    }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  if (capabilities.adaptiveThinking) {
    return {
      active: true,
      forced: false,
      mode: effort ? 'adaptive' : 'auto',
      ...(effort ? { effort } : {}),
      wire: {
        thinking: { type: 'adaptive', display: 'summarized' },
        ...(effort ? { output_config: { effort } } : {}),
      },
    }
  }
  // Manual extended thinking: Claude 3.7 and 4.0–4.5.
  const budgetTokens = clampBudget(capabilities, choice.modelOutputCap)
  return {
    active: true,
    forced: false,
    mode: 'budget',
    budgetTokens,
    wire: {
      thinking: { type: 'enabled', budget_tokens: budgetTokens, display: 'summarized' },
    },
  }
}

const deepseekFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return { active: false, forced: false, mode: 'off', wire: disabledFields(capabilities) }
    }
    return { active: true, forced: true, mode: 'off', wire: {} }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  return effort
    ? {
        active: true,
        forced: false,
        mode: 'effort',
        effort,
        wire: { reasoning_effort: effort },
      }
    : { active: true, forced: false, mode: 'auto', wire: {} }
}

const zaiFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return { active: false, forced: false, mode: 'off', wire: disabledFields(capabilities) }
    }
    return { active: true, forced: true, mode: 'off', wire: {} }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  if (!effort) {
    return { active: true, forced: false, mode: 'auto', wire: {} }
  }
  return {
    active: true,
    forced: false,
    mode: 'effort',
    effort,
    wire: { reasoning_effort: effort },
  }
}

const moonshotFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return { active: false, forced: false, mode: 'off', wire: disabledFields(capabilities) }
    }
    return {
      active: true,
      forced: true,
      mode: 'off',
      wire: {},
    }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  return effort
    ? { active: true, forced: false, mode: 'effort', effort, wire: { reasoning_effort: effort } }
    : { active: true, forced: false, mode: 'auto', wire: {} }
}

const alibabaFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return { active: false, forced: false, mode: 'off', wire: disabledFields(capabilities) }
    }
    return { active: true, forced: true, mode: 'off', wire: {} }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  return effort
    ? {
        active: true,
        forced: false,
        mode: 'effort',
        effort,
        wire: { enable_thinking: true, reasoning_effort: effort },
      }
    : { active: true, forced: false, mode: 'auto', wire: { enable_thinking: true } }
}

const openAiResponsesFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return {
        active: false,
        forced: false,
        mode: 'off',
        wire: capabilities.offStrategy === 'none-effort' ? { reasoning: { effort: 'none' } } : {},
      }
    }
    return {
      active: capabilities.alwaysThinks,
      forced: capabilities.alwaysThinks,
      mode: 'off',
      wire: {},
    }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  if (effort) {
    return {
      active: true,
      forced: false,
      mode: 'effort',
      effort,
      wire: { reasoning: { effort, summary: 'auto' } },
    }
  }
  return {
    active: true,
    forced: false,
    mode: 'auto',
    wire: { reasoning: { summary: 'auto' } },
  }
}

const geminiFields = (
  capabilities: ModelReasoningCapabilities,
  choice: ReasoningChoiceInput
): AdapterDecision => {
  if (!choice.requested) {
    if (capabilities.canDisable) {
      return { active: false, forced: false, mode: 'off', wire: disabledFields(capabilities) }
    }
    return { active: true, forced: true, mode: 'off', wire: {} }
  }
  const effort =
    choice.effort && capabilities.efforts.includes(choice.effort) ? choice.effort : undefined
  if (capabilities.adaptiveThinking) {
    // Gemini 3 / 4 / Helium use thinkingLevel
    const level = effort === 'xhigh' || effort === 'max' ? 'high' : effort
    return {
      active: true,
      forced: false,
      mode: level ? 'effort' : 'auto',
      ...(effort ? { effort } : {}),
      wire: {
        thinkingConfig: {
          includeThoughts: true,
          ...(level ? { thinkingLevel: level } : {}),
        },
      },
    }
  }
  // Gemini 2.5 uses thinkingBudget (tokens)
  if (effort) {
    const budgetByEffort: Record<EffortLevel, number> = {
      minimal: 512,
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 24576,
      max: 24576,
    }
    const maxBudget = capabilities.thinkingBudget?.max ?? 24576
    const budgetTokens = Math.min(maxBudget, budgetByEffort[effort])
    return {
      active: true,
      forced: false,
      mode: 'budget',
      effort,
      budgetTokens,
      wire: { thinkingConfig: { includeThoughts: true, thinkingBudget: budgetTokens } },
    }
  }
  return {
    active: true,
    forced: false,
    mode: 'auto',
    wire: { thinkingConfig: { includeThoughts: true, thinkingBudget: -1 } },
  }
}

const ADAPTERS: Record<ReasoningDialect, ProviderReasoningAdapter> = {
  openai: {
    id: 'openai',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => openAiFields(caps, choice),
  },
  'openai-responses': {
    id: 'openai-responses',
    protocol: 'openai-responses',
    requestFields: (caps, choice) => openAiResponsesFields(caps, choice),
  },
  'openai-compatible': {
    id: 'openai-compatible',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => openAiFields(caps, choice),
  },
  anthropic: {
    id: 'anthropic',
    protocol: 'anthropic-messages',
    requestFields: (caps, choice) => anthropicFields(caps, choice),
  },
  gemini: {
    id: 'gemini',
    protocol: 'gemini-native',
    requestFields: (caps, choice) => geminiFields(caps, choice),
  },
  deepseek: {
    id: 'deepseek',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => deepseekFields(caps, choice),
  },
  zai: {
    id: 'zai',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => zaiFields(caps, choice),
  },
  moonshot: {
    id: 'moonshot',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => moonshotFields(caps, choice),
  },
  alibaba: {
    id: 'alibaba',
    protocol: 'openai-chat',
    requestFields: (caps, choice) => alibabaFields(caps, choice),
  },
}

export const getProviderReasoningAdapter = (dialect: ReasoningDialect): ProviderReasoningAdapter =>
  ADAPTERS[dialect] ?? ADAPTERS['openai-compatible']

/** Fields that carry reasoning in OpenAI-compatible stream deltas, by priority. */
export const OPENAI_REASONING_FIELDS = [
  'reasoning_content',
  'reasoning_text',
  'reasoning',
  'thinking',
] as const

/** Extract reasoning text from one OpenAI-compatible delta, without duplicates. */
export const reasoningTextFromDelta = (delta: Record<string, unknown>): string => {
  for (const field of OPENAI_REASONING_FIELDS) {
    const value = delta[field]
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      const text = record.content ?? record.text
      if (typeof text === 'string' && text.length > 0) {
        return text
      }
    }
  }
  const details = delta.reasoning_details
  if (Array.isArray(details)) {
    let combined = ''
    for (const item of details) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>
        if (typeof record.text === 'string' && record.text) {
          combined += record.text
        } else if (typeof record.summary === 'string' && record.summary) {
          combined += record.summary
        }
      }
    }
    if (combined) return combined
  }
  return ''
}
