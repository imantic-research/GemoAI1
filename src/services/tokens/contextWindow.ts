/**
 * ContextWindowManager — R7.
 *
 * Decides what conversation history fits in the model's real context window:
 *  - the system prompt, this turn's injected context and the current user
 *    message are pinned; they are never dropped,
 *  - the output budget is reserved before history is measured, so the reply
 *    can never push the request past the window,
 *  - old rounds are trimmed/condensed (the caller summarises them), and the
 *    plan reports exactly what was left out,
 *  - an unknown window uses the planner's conservative fallback and is flagged
 *    as such instead of pretending the limit is known.
 */

import { planRoundSelection, type PlannedRound, type RoundInput } from '../chat/contextPlan.js'
import {
  asTokenEstimate,
  estimateMessagesTokens,
  estimateTextTokens,
  type TokenEstimate,
} from '../tools/tokenEstimate.js'
import type { ModelCapabilities } from './registry.js'

export type ContextWindowPlan<T extends RoundInput = RoundInput> = {
  rounds: PlannedRound<T>[]
  /** tokens reserved before any history: system + injected + question + output */
  pinnedTokens: number
  budgetTokens: number
  usedTokens: number
  totalRounds: number
  omittedRounds: number
  needsSummary: boolean
  /** false when even the pinned part does not fit — history must be condensed */
  withinWindow: boolean
  /** context window actually used for the decision (null = unknown) */
  contextWindow: number | null
}

export type ContextWindowInput<T extends RoundInput> = {
  capabilities: Pick<ModelCapabilities, 'contextWindow'>
  rounds: T[]
  question: RoundInput['user']
  systemPromptTokens: number
  injectedContextTokens?: number
  outputReserveTokens: number
}

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null

export const planContextWindow = <T extends RoundInput>(
  input: ContextWindowInput<T>
): ContextWindowPlan<T> => {
  const contextWindow = positive(input.capabilities.contextWindow)
  const systemTokens = Math.max(0, Math.floor(input.systemPromptTokens))
  const injectedTokens = Math.max(0, Math.floor(input.injectedContextTokens ?? 0))
  const outputTokens = Math.max(0, Math.floor(input.outputReserveTokens))
  const plan = planRoundSelection(input.rounds, input.question, contextWindow, {
    systemPromptTokens: systemTokens + injectedTokens,
    reserveTokens: outputTokens,
  })
  const pinnedTokens =
    systemTokens + injectedTokens + estimateTextTokens(input.question.content) + outputTokens
  const withinWindow =
    contextWindow === null || pinnedTokens + plan.usedTokens <= contextWindow
  return {
    rounds: plan.rounds,
    pinnedTokens,
    budgetTokens: plan.budgetTokens,
    usedTokens: plan.usedTokens,
    totalRounds: plan.totalRounds,
    omittedRounds: plan.omitted,
    needsSummary: plan.omitted > 0,
    withinWindow,
    contextWindow,
  }
}

/**
 * Estimate used by the manager when the provider reports no usage.
 * Marked estimated by the usage tracker; never presented as provider data.
 */
export const estimateRequestTokens = (
  systemPrompt: string,
  messages: string[],
  toolsJson = ''
): number =>
  estimateTextTokens(systemPrompt) +
  estimateMessagesTokens(messages.map((content) => ({ content }))) +
  estimateTextTokens(toolsJson, { dense: true })

/** Same estimate, explicitly marked as an estimate (never billed data). */
export const estimateRequestUsage = (
  systemPrompt: string,
  messages: string[],
  toolsJson = ''
): TokenEstimate => asTokenEstimate(estimateRequestTokens(systemPrompt, messages, toolsJson))
