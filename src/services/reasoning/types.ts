/**
 * Unified Reasoning System — single source of truth for thinking.
 *
 * Layers (see docs/architecture/REASONING_SYSTEM.md):
 *   UI choice -> Reasoning Controller (planner) -> Model Capability Resolver
 *   -> Provider Adapter -> wire fields -> stream parser -> normalized events.
 *
 * The controller keeps six independent facts apart:
 *   1. the model supports reasoning            (capabilities.supportsThinking)
 *   2. the user asked for reasoning            (plan.requested)
 *   3. the provider can turn reasoning off     (capabilities.canDisable)
 *   4. reasoning is actually active on the wire(plan.active)
 *   5. reasoning output exists                 (stream blocks)
 *   6. reasoning output is allowed to display  (UI policy — never hidden here)
 */

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const EFFORT_LEVELS: readonly EffortLevel[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]

/** Wire protocol family used by the provider adapter registry. */
export type ReasoningProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'gemini-native'

/**
 * Provider dialect that owns the exact wire shape of the reasoning controls.
 * A dialect is not a model guess: it comes from the model/provider table.
 */
export type ReasoningDialect =
  | 'openai'
  | 'openai-responses'
  | 'anthropic'
  | 'gemini'
  | 'deepseek'
  | 'zai'
  | 'moonshot'
  | 'alibaba'
  | 'openai-compatible'

/** How a provider turns reasoning off when the user chooses Off. */
export type OffStrategy =
  /** Send reasoning_effort: "none" (GPT-5.1+, some OpenAI-compatible models). */
  | 'none-effort'
  /** Send thinking: { type: "disabled" } (Anthropic, DeepSeek, Kimi). */
  | 'thinking-disabled'
  /** Send enable_thinking: false (Qwen). */
  | 'enable-thinking-false'
  /** Send thinkingConfig: { thinkingBudget: 0 } (Gemini 2.5). */
  | 'thinking-budget-zero'
  /** Omit every reasoning field; the model default is non-thinking. */
  | 'omit'
  /** The provider exposes no off switch (reasoning-only model). */
  | 'unsupported'

/** Reasoning field names a provider may stream. */
export type ReasoningField =
  | 'reasoning_content'
  | 'reasoning'
  | 'reasoning_text'
  | 'thinking'
  | 'thinking_blocks'
  | 'thought'
  | 'signature'

export type ModelReasoningCapabilities = {
  modelId: string
  family: string
  protocol: ReasoningProtocol
  dialect: ReasoningDialect
  /** The model has a reasoning mode at all. */
  supportsThinking: boolean
  /** The provider has a real native off switch for reasoning. */
  canDisable: boolean
  offStrategy: OffStrategy
  /** Effort levels the model accepts (never includes "none" — that is Off). */
  efforts: readonly EffortLevel[]
  /** Auto (no explicit effort) lets the model choose its default. */
  /** Native token budget (extended thinking / budget_tokens). */
  supportsBudget: boolean
  thinkingBudget?: { min: number; max: number }
  /** Adaptive thinking (Claude 4.6+): model decides how much to think. */
  adaptiveThinking: boolean
  supportsStreaming: boolean
  fields: readonly ReasoningField[]
  /** Model reasons even when no field is sent (o-series, GPT-5, R1…). */
  alwaysThinks: boolean
  /** Honest human-readable limitation when Off cannot disable reasoning. */
  constraint?: string
  source: 'override' | 'registry' | 'unknown'
}

export type ReasoningCapabilityContext = {
  providerId?: string
  providerKind?: string
  baseUrl?: string
  model: {
    id: string
    outputModalities?: string[]
    contextLength?: number | null
    maxOutputTokens?: number | null
  }
}

export type ReasoningRequest = {
  /** User's Thinking switch at send time. */
  requested: boolean
  /** Chosen level; undefined = Auto. Ignored when requested is false. */
  effort?: EffortLevel
  modelOutputCap?: number | null
}

export type ReasoningPlan = {
  requested: boolean
  supported: boolean
  canDisable: boolean
  /** The provider will actually apply reasoning for this request. */
  active: boolean
  /** User chose Off but the model cannot stop reasoning. */
  forced: boolean
  /** Mode used on the wire. */
  mode: 'off' | 'auto' | 'effort' | 'adaptive' | 'budget'
  effort?: EffortLevel
  budgetTokens?: number
  protocol: ReasoningProtocol
  dialect: ReasoningDialect
  /** Exact fields to merge into the provider request body. */
  wire: Record<string, unknown>
  /** Reserve output tokens for reasoning (independent of wire fields). */
  budgetReserve: boolean
  /** Optional honest note for the UI/logs. */
  constraint?: string
  capabilities: ModelReasoningCapabilities
}

/** Normalized reasoning-shaped stream events, independent of provider. */
export type NormalizedReasoningEvent =
  | { type: 'reasoning.delta'; text: string }
  | { type: 'reasoning.signature'; signature: string }
