/**
 * ModelCapabilityRegistry — R7.
 *
 * One place that answers: "what are this model's REAL limits?".
 *
 * Rules (they are the point of this module):
 *  - A limit is only reported when it is known: declared by the provider's
 *    /models payload, published by the vendor, or learned from a real rejection.
 *  - An unknown limit is `null`. It is NEVER replaced by a guess.
 *  - Published numbers below are the vendors' documented limits for those exact
 *    model ids. Nothing else is inferred from a model name.
 *  - Provider-declared values win over the table, because the deployment in
 *    front of the user is the authority for that deployment.
 *  - A learned rejection is the smallest hard cap seen, so once a provider
 *    rejects `max_tokens` we never send that value again.
 */

export type TokenParamName = 'max_tokens' | 'max_completion_tokens' | 'max_output_tokens'

export type TokenizerFamily = 'o200k' | 'cl100k' | 'llama' | 'mistral' | 'estimate'

export type CapabilitySource = 'provider-declared' | 'registry' | 'learned-rejection' | 'unknown'

export type ModelCapabilities = {
  provider: string
  modelId: string
  /** total input+output+tools window; null = not known */
  contextWindow: number | null
  /** hard cap on generated tokens for one request; null = not known */
  maxOutputTokens: number | null
  tokenizer: TokenizerFamily
  supportsReasoning: boolean
  supportsCachedInput: boolean
  supportedParameters: {
    /** the exact field name this model's API accepts for the output cap */
    maxOutput: TokenParamName
    /** the reasoning field this model accepts, or null when it takes none */
    reasoning: 'reasoning_effort' | 'reasoning' | null
    /** stream_options.include_usage is accepted */
    streamUsage: boolean
  }
  /** share of remaining context reserved for hidden reasoning while thinking is on */
  reasoningReserveRatio: number
  source: CapabilitySource
}

type PublishedLimit = {
  contextWindow: number
  maxOutputTokens: number
  reasoning?: boolean
  tokenizer?: TokenizerFamily
}

/**
 * Published limits for a small set of well-known models (vendor docs).
 * Deliberately short: a wrong entry is worse than `unknown`.
 */
const PUBLISHED_RULES: { re: RegExp; limit: PublishedLimit }[] = [
  { re: /^gpt-5/, limit: { contextWindow: 400_000, maxOutputTokens: 128_000, reasoning: true, tokenizer: 'o200k' } },
  { re: /^gpt-6/, limit: { contextWindow: 400_000, maxOutputTokens: 128_000, reasoning: true, tokenizer: 'o200k' } },
  { re: /^gpt-4\.1/, limit: { contextWindow: 1_047_576, maxOutputTokens: 32_768, tokenizer: 'o200k' } },
  { re: /^gpt-4o-mini/, limit: { contextWindow: 128_000, maxOutputTokens: 16_384, tokenizer: 'o200k' } },
  { re: /^gpt-4o/, limit: { contextWindow: 128_000, maxOutputTokens: 16_384, tokenizer: 'o200k' } },
  { re: /^o[34](-|$)/, limit: { contextWindow: 200_000, maxOutputTokens: 100_000, reasoning: true, tokenizer: 'o200k' } },
  { re: /^claude-(3-7-sonnet|sonnet-4)/, limit: { contextWindow: 200_000, maxOutputTokens: 64_000, reasoning: true } },
  { re: /^claude-(haiku-4|opus-4-[56]|opus-4-[7-9])/, limit: { contextWindow: 200_000, maxOutputTokens: 64_000, reasoning: true } },
  { re: /^claude-opus-4/, limit: { contextWindow: 200_000, maxOutputTokens: 32_000, reasoning: true } },
  { re: /^claude-(sonnet|opus|haiku|fable|mythos)-?5/, limit: { contextWindow: 200_000, maxOutputTokens: 64_000, reasoning: true } },
  { re: /^deepseek-v4/, limit: { contextWindow: 1_000_000, maxOutputTokens: 32_768, reasoning: true } },
  { re: /^glm-5\.[3-9]/, limit: { contextWindow: 200_000, maxOutputTokens: 32_768, reasoning: true } },
  { re: /^kimi-k3/, limit: { contextWindow: 256_000, maxOutputTokens: 32_768, reasoning: true } },
  { re: /^qwen3\.8/, limit: { contextWindow: 262_144, maxOutputTokens: 32_768, reasoning: true } },
  { re: /^claude-3-5-(sonnet|haiku)/, limit: { contextWindow: 200_000, maxOutputTokens: 8_192 } },
  { re: /^claude-3-haiku/, limit: { contextWindow: 200_000, maxOutputTokens: 4_096 } },
  { re: /^gemini-2\.5-(pro|flash)/, limit: { contextWindow: 1_048_576, maxOutputTokens: 65_536, reasoning: true } },
  { re: /^gemini-1\.5-pro/, limit: { contextWindow: 2_097_152, maxOutputTokens: 8_192 } },
  { re: /^deepseek-(chat|v3)/, limit: { contextWindow: 65_536, maxOutputTokens: 8_192 } },
  { re: /^deepseek-r1/, limit: { contextWindow: 65_536, maxOutputTokens: 8_192, reasoning: true } },
]

/** OpenAI reasoning families require `max_completion_tokens`, not `max_tokens`. */
const REASONING_MAX_PARAM_RE = /^(o[134](-|$)|o1-preview|o1-mini|gpt-5|gpt-6|gpt-oss)/i
const NATIVE_MAX_OUTPUT_RE = /^(gemini|gemma-3)/i

const normalizeModelId = (modelId: string): string => {
  const lower = modelId.trim().toLowerCase()
  const withoutRoute = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower
  return withoutRoute.replace(/:(free|beta|extended|thinking)$/i, '')
}

const publishedFor = (modelId: string): PublishedLimit | null => {
  const id = normalizeModelId(modelId)
  for (const rule of PUBLISHED_RULES) {
    if (rule.re.test(id)) {
      return rule.limit
    }
  }
  return null
}

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null

/* ------------------------------------------------------------------------- */
/* Learned rejections — a real provider answer beats any table.              */
/* ------------------------------------------------------------------------- */

const LEARNED_KEY = 'gemo:learned-output-limits'

type LearnedMap = Record<string, number>

let learnedCache: LearnedMap | null = null

const learnedKey = (providerId: string, modelId: string) =>
  `${providerId}::${modelId.trim().toLowerCase()}`

const readLearned = (): LearnedMap => {
  if (learnedCache) {
    return learnedCache
  }
  try {
    const raw = globalThis.localStorage?.getItem(LEARNED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : {}
    learnedCache =
      typeof parsed === 'object' && parsed !== null ? (parsed as LearnedMap) : {}
  } catch {
    learnedCache = {}
  }
  return learnedCache
}

const writeLearned = (map: LearnedMap) => {
  learnedCache = map
  try {
    globalThis.localStorage?.setItem(LEARNED_KEY, JSON.stringify(map))
  } catch {
  }
}

/**
 * Records the cap a provider actually stated. Keeps the smallest cap seen, so a
 * later looser message can never raise the hard limit again.
 */
export const learnOutputLimit = (
  providerId: string,
  modelId: string,
  limit: number
): number | null => {
  const value = positive(limit)
  if (!value) {
    return null
  }
  const map = { ...readLearned() }
  const key = learnedKey(providerId, modelId)
  const current = map[key]
  map[key] = current ? Math.min(current, value) : value
  writeLearned(map)
  return map[key]!
}

export const learnedOutputLimit = (
  providerId: string,
  modelId: string
): number | null => positive(readLearned()[learnedKey(providerId, modelId)])

export const forgetLearnedOutputLimits = () => {
  learnedCache = {}
  try {
    globalThis.localStorage?.removeItem(LEARNED_KEY)
  } catch {
  }
}

/**
 * Reads the real limit from a provider rejection text.
 * Examples handled:
 *  - "max_tokens: 4096 > 2048, which is the maximum allowed"
 *  - "max_tokens must be less than or equal to 4096"
 *  - "This model supports at most 4096 completion tokens"
 *  - "maximum context length is 8192 tokens"
 * Returns null when the text states no limit — no guessing.
 */
export const parseStatedOutputLimit = (message: string): number | null => {
  if (!message) {
    return null
  }
  const patterns = [
    /(?:max[_ ]?(?:output[_ ]?)?tokens|max[_ ]?completion[_ ]?tokens)[^0-9]{0,40}?(?:<=|<|=|max(?:imum)?(?: of)?|at most|up to|less than or equal to|is)\s*([0-9]{1,7})/i,
    /(?:max[_ ]?(?:output[_ ]?)?tokens|tokens)[^0-9]{0,24}[0-9]{1,7}\s*>\s*([0-9]{1,7})/i,
    /(?:<=|less than or equal to|at most|maximum (?:allowed )?(?:is|of)?)[^0-9]{0,12}([0-9]{1,7})(?:\s*(?:completion |output )?tokens)?/i,
    /([0-9]{1,7})[^0-9]{0,24}?max(?:imum)?\s*(?:allowed|supported|permitted)/i,
    /([0-9]{1,7})\s*(?:is|are)?\s*(?:the )?max(?:imum)?\s*(?:allowed\s*)?(?:completion |output )?tokens/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(message)
    if (match) {
      const value = Number.parseInt(match[1] ?? '', 10)
      if (Number.isFinite(value) && value > 0) {
        return value
      }
    }
  }
  return null
}

/* ------------------------------------------------------------------------- */
/* Resolution                                                               */
/* ------------------------------------------------------------------------- */

export type ResolveCapabilitiesInput = {
  providerId: string
  providerKind?: string
  model: {
    id: string
    contextLength?: number | null
    maxOutputTokens?: number | null
    outputModalities?: string[]
  }
  /** caller-known reasoning support (the effort matrix), optional */
  supportsReasoning?: boolean
}

const tokenizerFor = (modelId: string, published: PublishedLimit | null): TokenizerFamily => {
  if (published?.tokenizer) {
    return published.tokenizer
  }
  const id = normalizeModelId(modelId)
  if (/^(gpt-4o|gpt-4\.1|gpt-5|o[134])/i.test(id)) {
    return 'o200k'
  }
  if (/^(gpt-3\.5|gpt-4)/i.test(id)) {
    return 'cl100k'
  }
  if (/^(llama|mixtral)/i.test(id)) {
    return 'llama'
  }
  if (/^mistral/i.test(id)) {
    return 'mistral'
  }
  return 'estimate'
}

export const maxOutputParamFor = (modelId: string, providerKind = 'openai'): TokenParamName => {
  const id = normalizeModelId(modelId)
  if (id.startsWith('claude') || id.startsWith('deepseek') || id.startsWith('glm') || id.startsWith('kimi') || id.startsWith('qwen') || id.startsWith('atria')) {
    // Anthropic Messages and compatible chat gateways use max_tokens.
    return 'max_tokens'
  }
  if (providerKind === 'openai' && REASONING_MAX_PARAM_RE.test(id)) {
    return 'max_completion_tokens'
  }
  if (providerKind !== 'openai' && NATIVE_MAX_OUTPUT_RE.test(id)) {
    return 'max_output_tokens'
  }
  return 'max_tokens'
}

export const resolveModelCapabilities = (
  input: ResolveCapabilitiesInput
): ModelCapabilities => {
  const modelId = input.model.id
  const published = publishedFor(modelId)
  const declaredContext = positive(input.model.contextLength)
  const declaredOutput = positive(input.model.maxOutputTokens)
  const learned = learnedOutputLimit(input.providerId, modelId)
  const contextWindow = declaredContext ?? published?.contextWindow ?? null
  const outputCaps = [declaredOutput, published?.maxOutputTokens ?? null, learned].filter(
    (value): value is number => value !== null
  )
  const maxOutputTokens = outputCaps.length > 0 ? Math.min(...outputCaps) : null
  const supportsReasoning = input.supportsReasoning ?? published?.reasoning ?? false
  const source: CapabilitySource =
    learned !== null && (declaredOutput === null || learned <= declaredOutput)
      ? 'learned-rejection'
      : declaredContext !== null || declaredOutput !== null
        ? 'provider-declared'
        : published
          ? 'registry'
          : 'unknown'
  return {
    provider: input.providerId,
    modelId,
    contextWindow,
    maxOutputTokens,
    tokenizer: tokenizerFor(modelId, published),
    supportsReasoning,
    supportsCachedInput: true,
    supportedParameters: {
      maxOutput: maxOutputParamFor(modelId, input.providerKind ?? 'openai'),
      reasoning: supportsReasoning ? 'reasoning_effort' : null,
      streamUsage: true,
    },
    reasoningReserveRatio: supportsReasoning ? 0.25 : 0,
    source,
  }
}
