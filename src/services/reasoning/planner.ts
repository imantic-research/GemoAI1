import { getProviderReasoningAdapter } from './adapters.js'
import { resolveReasoningCapabilities } from './capabilities.js'
import type {
  EffortLevel,
  ReasoningCapabilityContext,
  ReasoningPlan,
  ReasoningRequest,
} from './types.js'

export type PlanReasoningInput = ReasoningRequest & {
  /** Convenience flat form kept for callers and tests. */
  providerId?: string
  providerKind?: string
  baseUrl?: string
  model: ReasoningCapabilityContext['model']
}

/**
 * The Reasoning Controller.
 *
 * Turns one user choice + one model's capabilities into one plan. Everything
 * downstream (request body, token budget, UI state) reads this plan — never a
 * second boolean.
 */
export const planReasoning = (input: PlanReasoningInput): ReasoningPlan => {
  const capabilities = resolveReasoningCapabilities({
    providerId: input.providerId,
    providerKind: input.providerKind,
    baseUrl: input.baseUrl,
    model: input.model,
  })
  const requested = input.requested === true

  if (!capabilities.supportsThinking) {
    return {
      requested,
      supported: false,
      canDisable: capabilities.canDisable,
      active: false,
      forced: false,
      mode: 'off',
      protocol: capabilities.protocol,
      dialect: capabilities.dialect,
      wire: {},
      budgetReserve: false,
      capabilities,
    }
  }

  const adapter = getProviderReasoningAdapter(capabilities.dialect)
  const decision = adapter.requestFields(capabilities, {
    requested,
    effort: input.effort,
    modelOutputCap: input.modelOutputCap ?? input.model.maxOutputTokens ?? null,
  })

  const effort = decision.effort && capabilities.efforts.includes(decision.effort)
    ? decision.effort
    : undefined

  return {
    requested,
    supported: true,
    canDisable: capabilities.canDisable,
    active: decision.active,
    forced: decision.forced,
    mode: decision.mode,
    ...(effort ? { effort } : {}),
    ...(decision.budgetTokens ? { budgetTokens: decision.budgetTokens } : {}),
    protocol: capabilities.protocol,
    dialect: capabilities.dialect,
    wire: decision.wire,
    // Budget reserve follows whether the provider will ACTUALLY spend output
    // tokens on reasoning — independent from the wire field name.
    budgetReserve: decision.active,
    ...(!requested && decision.forced && capabilities.constraint
      ? { constraint: capabilities.constraint }
      : {}),
    capabilities,
  }
}

/**
 * Wire fields for hidden auxiliary calls (title, memory extraction, compact
 * summary, research helper steps). They never reason: when the model has a
 * real off switch we send it, so Turning Thinking Off also turns off the
 * reasoning that used to happen silently beside the visible answer.
 */
export const offReasoningWire = (
  provider: { id?: string; kind?: string; baseUrl?: string },
  modelId: string
): Record<string, unknown> =>
  planReasoning({
    requested: false,
    providerId: provider.id,
    providerKind: provider.kind,
    baseUrl: provider.baseUrl,
    model: { id: modelId },
  }).wire

export type { EffortLevel }
