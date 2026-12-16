/**
 * Scope reasoning-rejection detection to the fields actually sent.
 *
 * A 400/422 from an unrelated parameter must never strip reasoning fields,
 * because retrying without a disable field silently turns thinking ON on
 * providers whose default is thinking-enabled (DeepSeek, GLM, ...).
 */

export type SentReasoning = {
  /** Exact reasoning fields merged into the request body (plan.wire). */
  wire?: Record<string, unknown>
  /** Effort value sent as reasoning_effort, when any. */
  effort?: string
}

const FIELD_PATTERNS: { field: string; pattern: RegExp }[] = [
  { field: 'reasoning_effort', pattern: /reasoning[_ ]?effort/i },
  { field: 'enable_thinking', pattern: /enable[_ ]?thinking/i },
  { field: 'output_config', pattern: /output[_ ]?config/i },
  { field: 'thinking', pattern: /(?:^|[^a-z])thinking(?:[^a-z]|$)/i },
]

const VALUE_ERROR =
  /unknown\s+variant|must\s+be|expected\s+(?:one\s+of|values)|supported\s+values|allowed\s+values|invalid\s+value/i

const GENERIC_PARAM_ERROR =
  /unknown\s+(?:argument|parameter|field)|unexpected\s+argument|unsupported\s+(?:parameter|value|chat\s+parameter)/i

const LEGACY_REASONING_ERROR =
  /reasoning[_ ]?effort|enable_thinking|output_config|(?:^|[^a-z])thinking(?:[^a-z]|$)|unknown\s+(?:argument|parameter|field|variant)|unexpected\s+argument|unsupported\s+(?:parameter|value|chat\s+parameter)/i

export const isReasoningRejection = (message: string, sent?: SentReasoning): boolean => {
  const text = String(message ?? '')
  if (!sent) {
    return LEGACY_REASONING_ERROR.test(text)
  }
  const wireKeys = Object.keys(sent.wire ?? {})
  if (wireKeys.length === 0 && sent.effort === undefined) {
    return false
  }
  const mentioned = FIELD_PATTERNS.filter((entry) => entry.pattern.test(text)).map(
    (entry) => entry.field
  )
  if (mentioned.length > 0) {
    return mentioned.some(
      (field) =>
        wireKeys.includes(field) || (field === 'reasoning_effort' && sent.effort !== undefined)
    )
  }
  if (VALUE_ERROR.test(text)) {
    return true
  }
  if (wireKeys.length === 0 || !GENERIC_PARAM_ERROR.test(text)) {
    return false
  }
  // "Unsupported parameter: foo" names a field. Accept only when that field
  // is one of the reasoning fields actually sent.
  const named = /(?:parameter|argument|field)\s*[:=]?\s*['"`]?([a-z_][a-z0-9_.-]*)/i.exec(text)?.[1]?.toLowerCase()
  if (named) {
    const leaf = named.split('.').pop() ?? named
    return wireKeys.includes(leaf)
  }
  return true
}
