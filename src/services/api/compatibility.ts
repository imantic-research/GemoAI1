export type CompatParam =
  | 'stream_options'
  | 'reasoning_effort'
  | 'parallel_tool_calls'
  | 'response_format'
  | 'tool_choice'
  | 'max_tokens'

export type CompatDecision = {
  param: CompatParam | null
  shouldRetry: boolean
  isCompatibilityError: boolean
}

const PARAM_PATTERNS: Array<{ param: CompatParam; patterns: RegExp[] }> = [
  { param: 'stream_options', patterns: [/stream[_ ]?options/i, /include[_ ]?usage/i] },
  { param: 'reasoning_effort', patterns: [/reasoning[_ ]?effort/i] },
  { param: 'parallel_tool_calls', patterns: [/parallel[_ ]?tool[_ ]?calls/i] },
  { param: 'response_format', patterns: [/response[_ ]?format/i, /json[_ ]?mode/i] },
  { param: 'tool_choice', patterns: [/tool[_ ]?choice/i] },
  { param: 'max_tokens', patterns: [/max[_ ]?tokens/i] },
]

const COMPATIBILITY_HINTS = [
  /unsupported/i,
  /unknown (parameter|field|arg)/i,
  /not (supported|allowed)/i,
  /invalid (parameter|field|arg)/i,
  /unrecognized/i,
  /extra (inputs?|fields?|parameters?)/i,
]

const PERMANENT_HINTS = [
  /unauthorized/i,
  /invalid (api )?key/i,
  /authentication/i,
  /quota/i,
  /rate.?limit/i,
  /insufficient/i,
]

export type CompatErrorInput = {
  status?: number
  message?: string | null
  param?: string | null
  code?: string | null
  type?: string | null
}

export const classifyCompatibilityError = (input: CompatErrorInput): CompatDecision => {
  const message = input.message ?? ''
  const paramField = input.param ?? null
  if (input.status === 401 || input.status === 403) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  if (PERMANENT_HINTS.some((p) => p.test(message))) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  if (typeof input.status === 'number' && (input.status < 400 || input.status >= 500)) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  let param: CompatParam | null = null
  if (paramField) {
    for (const entry of PARAM_PATTERNS) {
      if (entry.patterns.some((p) => p.test(paramField))) {
        param = entry.param
        break
      }
    }
  }
  if (!param) {
    for (const entry of PARAM_PATTERNS) {
      if (entry.patterns.some((p) => p.test(message))) {
        param = entry.param
        break
      }
    }
  }
  const isCompat =
    param !== null && (COMPATIBILITY_HINTS.some((p) => p.test(message)) || input.status === 400)
  if (!isCompat) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  return { param, shouldRetry: true, isCompatibilityError: true }
}

export const stripCompatParam = (
  body: Record<string, unknown>,
  param: CompatParam
): Record<string, unknown> => {
  const next = { ...body }
  switch (param) {
    case 'stream_options':
      delete next.stream_options
      break
    case 'reasoning_effort':
      delete next.reasoning_effort
      break
    case 'parallel_tool_calls':
      delete next.parallel_tool_calls
      break
    case 'response_format':
      delete next.response_format
      break
    case 'tool_choice':
      delete next.tool_choice
      break
    case 'max_tokens':
      delete next.max_tokens
      break
  }
  return next
}

/**
 * True when a provider rejected the request because this model cannot use
 * tools (for example Ollama: "... does not support tools"). The caller keeps
 * the turn alive by resending without tool declarations.
 */
export const isToolUnsupportedError = (input: CompatErrorInput): boolean => {
  const status = input.status
  if (status !== 400 && status !== 422) {
    return false
  }
  const message = input.message ?? ''
  if (/duplicate/i.test(message)) {
    return false
  }
  const subjectRe = /\b(?:tools?|tool[_ ]?calls?|tool[_ ]?choice|function[_ ]?calling|functions?)\b/i
  const rejectionRe =
    /(?:does(?:n['’]?t|\s+not)\s+(?:support|allow)|not\s+support(?:ed|ing)?|unsupported|not\s+allowed|cannot\s+use\s+tools)/i
  return subjectRe.test(message) && rejectionRe.test(message)
}

export class CompatRetryTracker {
  private attempted = new Set<CompatParam>()
  constructor(private readonly maxAttempts: number = 3) {}

  canRetry(param: CompatParam): boolean {
    if (this.attempted.size >= this.maxAttempts) {
      return false
    }
    return !this.attempted.has(param)
  }

  markAttempted(param: CompatParam): void {
    this.attempted.add(param)
  }

  attemptedParams(): CompatParam[] {
    return [...this.attempted]
  }

  reset(): void {
    this.attempted.clear()
  }
}
