/**
 * AdaptiveOutputBudget — R7.
 *
 * Computes the output cap for ONE request from real limits:
 *   model hard cap, remaining context, reasoning reserve, the user's request.
 *
 * Guarantees:
 *  - The result never exceeds the model's declared/published hard cap.
 *  - The result never exceeds the context space left after the input.
 *  - When no limit is known, the result is `null` (omit the parameter) — never
 *    a guessed number.
 *  - There is no global floor such as 4096: a model capped at 2048 gets <= 2048.
 */

import type { ModelCapabilities } from './registry.js'

export type OutputBudgetInput = {
  capabilities: Pick<
    ModelCapabilities,
    'contextWindow' | 'maxOutputTokens' | 'supportsReasoning' | 'reasoningReserveRatio'
  >
  /** tokens the assembled prompt will use (system + history + tools + question) */
  inputTokens: number
  /** explicit user request, honoured only when it is smaller than the limits */
  requestedMaxOutputTokens?: number | null
  /** reasoning tokens are part of the output budget when thinking is on */
  thinkingEnabled?: boolean
  /** smallest answer worth sending; below this the context must be trimmed */
  minimumOutputTokens?: number
}

export type OutputBudgetClamp =
  | 'model-limit'
  | 'context-remaining'
  | 'reasoning-reserve'
  | 'user-request'
  | 'insufficient-context'
  | 'no-limit-known'

export type OutputBudget = {
  /** null = send no cap field; the provider applies its own default */
  maxOutputTokens: number | null
  reasoningReserveTokens: number
  availableContextTokens: number | null
  clampedBy: OutputBudgetClamp[]
  /** true when the input itself barely fits: the caller must trim context first */
  needsContextTrim: boolean
}

export const MINIMUM_USEFUL_OUTPUT_TOKENS = 256
export const DEFAULT_REASONING_RESERVE_RATIO = 0.25
const MAX_REASONING_RESERVE_RATIO = 0.5

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null

export const calculateOutputBudget = (input: OutputBudgetInput): OutputBudget => {
  const contextWindow = positive(input.capabilities.contextWindow)
  const hardCap = positive(input.capabilities.maxOutputTokens)
  const inputTokens = Math.max(0, Math.floor(Number.isFinite(input.inputTokens) ? input.inputTokens : 0))
  const minimum = positive(input.minimumOutputTokens) ?? MINIMUM_USEFUL_OUTPUT_TOKENS
  const requested = positive(input.requestedMaxOutputTokens)
  const clampedBy: OutputBudgetClamp[] = []

  const availableContextTokens =
    contextWindow === null ? null : Math.max(0, contextWindow - inputTokens)

  let room = availableContextTokens
  let reasoningReserveTokens = 0
  if (room !== null && input.thinkingEnabled === true && input.capabilities.supportsReasoning) {
    const rawRatio = input.capabilities.reasoningReserveRatio
    const ratio =
      Number.isFinite(rawRatio) && rawRatio > 0
        ? Math.min(MAX_REASONING_RESERVE_RATIO, Math.max(0, rawRatio))
        : DEFAULT_REASONING_RESERVE_RATIO
    reasoningReserveTokens = Math.floor(room * ratio)
    room = Math.max(0, room - reasoningReserveTokens)
    if (reasoningReserveTokens > 0) {
      clampedBy.push('reasoning-reserve')
    }
  }

  const candidates: number[] = []
  if (hardCap !== null) {
    candidates.push(hardCap)
    clampedBy.push('model-limit')
  }
  if (room !== null) {
    candidates.push(room)
    clampedBy.push('context-remaining')
  }
  if (requested !== null) {
    candidates.push(requested)
    clampedBy.push('user-request')
  }

  if (candidates.length === 0) {
    return {
      maxOutputTokens: null,
      reasoningReserveTokens,
      availableContextTokens,
      clampedBy: ['no-limit-known'],
      needsContextTrim: false,
    }
  }

  const maxOutputTokens = Math.min(...candidates)

  if (room !== null && room < minimum) {
    // The input already fills the window: no answer budget can be honoured.
    return {
      maxOutputTokens: null,
      reasoningReserveTokens,
      availableContextTokens,
      clampedBy: [...clampedBy, 'insufficient-context'],
      needsContextTrim: true,
    }
  }

  if (maxOutputTokens <= 0) {
    return {
      maxOutputTokens: null,
      reasoningReserveTokens,
      availableContextTokens,
      clampedBy: [...clampedBy, 'insufficient-context'],
      needsContextTrim: true,
    }
  }

  return {
    maxOutputTokens,
    reasoningReserveTokens,
    availableContextTokens,
    clampedBy,
    needsContextTrim: false,
  }
}
