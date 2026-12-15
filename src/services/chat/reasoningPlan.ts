import type { EffortLevel } from '../providers/capabilities.js'
import { getSupportedEfforts } from '../providers/capabilities.js'

/**
 * One authoritative decision for the Thinking switch of a turn.
 *
 * Before this module, the same decision lived in four overlapping booleans
 * (`requestThinking`, `sendReasoningOff`, `turnEffort`, `requestSnapshot.thinking`).
 * They drifted: the request builder, the budget and the stream consumer each
 * read a different one, so a reply could be hidden while its tokens were still
 * spent, and the retry path flipped `sendReasoningOff` in the middle of a turn.
 *
 * Rules:
 *  - `requested` is what the user chose at send time (never rewritten).
 *  - `effort` is sent on the wire only when thinking is requested, the model
 *    supports it, and the chosen level is one the model accepts (Auto = none).
 *  - `budgetReserve` is true whenever the model may actually emit reasoning
 *    tokens — including Thinking ON with Auto, where no effort field is sent
 *    but a reasoning model still reasons by default.
 */
export type ReasoningPlan = {
  requested: boolean
  supported: boolean
  effort?: EffortLevel
  budgetReserve: boolean
}

export const planReasoning = (input: {
  /** The user's Thinking switch at send time. */
  requested: boolean
  providerId: string
  model: { id: string; outputModalities?: string[] }
  effort?: EffortLevel
}): ReasoningPlan => {
  const supported = getSupportedEfforts(input.providerId, input.model).length > 0
  if (!supported) {
    return { requested: input.requested, supported: false, budgetReserve: false }
  }
  if (!input.requested) {
    return { requested: false, supported: true, budgetReserve: false }
  }
  const supportedEfforts = getSupportedEfforts(input.providerId, input.model)
  const effort = input.effort && supportedEfforts.includes(input.effort) ? input.effort : undefined
  return {
    requested: true,
    supported: true,
    ...(effort ? { effort } : {}),
    budgetReserve: true,
  }
}
