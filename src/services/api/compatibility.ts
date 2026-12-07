/**
 * Request Compatibility Layer（纯函数，可 Node 测试）。
 *
 * 当服务商拒绝某个可选参数时：
 *  1. 从错误中识别被拒参数；
 *  2. 仅移除/调整该参数；
 *  3. 有界重试；
 *  4. 缓存结果，避免重复失败。
 *
 * 不触碰用户消息、系统指令、必需工具与安全约束。
 */

export type CompatParam =
  | 'stream_options'
  | 'reasoning_effort'
  | 'parallel_tool_calls'
  | 'response_format'
  | 'tool_choice'
  | 'max_tokens'

export type CompatDecision = {
  /** 被拒绝的参数（若能识别） */
  param: CompatParam | null
  /** 是否应重试 */
  shouldRetry: boolean
  /** 是否为兼容性错误（而非鉴权/配额/服务端） */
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
  // 鉴权/配额/限流 → 非兼容性错误
  if (input.status === 401 || input.status === 403) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  if (PERMANENT_HINTS.some((p) => p.test(message))) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  // 必须是 4xx（客户端错误）才可能是参数兼容问题
  if (typeof input.status === 'number' && (input.status < 400 || input.status >= 500)) {
    return { param: null, shouldRetry: false, isCompatibilityError: false }
  }
  // 识别被拒参数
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

/** 从请求体中移除指定可选参数（返回新对象，不修改原对象） */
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

/** 有界兼容性重试追踪器 */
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
