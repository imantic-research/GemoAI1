/**
 * Request parameter builder — R7.
 *
 * Turns a capability report + an output budget into the exact fields the
 * provider's API accepts, and nothing else:
 *  - the right output-cap field name (`max_completion_tokens` for OpenAI
 *    reasoning families, `max_tokens` for OpenAI-compatible chat, native
 *    `max_output_tokens` where the dialect needs it),
 *  - a reasoning field only for models that actually support it,
 *  - no token field at all when no limit is known.
 */

import type { ModelCapabilities, TokenParamName } from './registry.js'
import type { OutputBudget } from './adaptiveBudget.js'

export const TOKEN_PARAM_NAMES: readonly TokenParamName[] = [
  'max_tokens',
  'max_completion_tokens',
  'max_output_tokens',
]

export type BuildTokenParametersOptions = {
  capabilities: Pick<ModelCapabilities, 'supportsReasoning' | 'supportedParameters'>
  budget: Pick<OutputBudget, 'maxOutputTokens'>
  /** the effort the user or the engine asked for; null/undefined = no thinking request */
  effort?: string | null
}

export const buildTokenParameters = (
  options: BuildTokenParametersOptions
): Record<string, number | string> => {
  const params: Record<string, number | string> = {}
  const cap = options.budget.maxOutputTokens
  if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) {
    params[options.capabilities.supportedParameters.maxOutput] = Math.floor(cap)
  }
  const effort = options.effort
  const reasoningField = options.capabilities.supportedParameters.reasoning
  if (effort && reasoningField && options.capabilities.supportsReasoning) {
    params[reasoningField] = effort
  }
  return params
}

/** Removes every output-cap field, so a rebuilt request never carries a stale one. */
export const stripTokenParameters = <T extends object>(body: T): T => {
  const next: Record<string, unknown> = { ...(body as Record<string, unknown>) }
  for (const name of TOKEN_PARAM_NAMES) {
    delete next[name]
  }
  delete next.reasoning_effort
  delete next.reasoning
  return next as T
}

export const outputCapOf = (body: Record<string, unknown>): number | null => {
  for (const name of TOKEN_PARAM_NAMES) {
    const value = body[name]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value
    }
  }
  return null
}
