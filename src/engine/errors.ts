import type { ErrorCode } from './protocol.js'

/** One normalized error type for the whole engine. */
export class EngineError extends Error {
  readonly code: ErrorCode
  readonly retryable: boolean
  readonly status?: number

  constructor(code: ErrorCode, message: string, options: { retryable?: boolean; status?: number } = {}) {
    super(message)
    this.name = 'EngineError'
    this.code = code
    this.retryable = options.retryable ?? false
    this.status = options.status
  }
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  'rate_limit',
  'provider_unavailable',
  'timeout',
])

export const isRetryableCode = (code: ErrorCode): boolean => RETRYABLE.has(code)

/** Map an HTTP status from a provider to a normalized error. */
export const errorFromStatus = (status: number, detail: string): EngineError => {
  const message = detail.trim() || `Provider returned HTTP ${status}`
  if (status === 401 || status === 403) {
    return new EngineError('auth', message, { status })
  }
  if (status === 429) {
    return new EngineError('rate_limit', message, { status, retryable: true })
  }
  if (status === 400 || status === 422) {
    return new EngineError('protocol', message, { status })
  }
  if (status === 413) {
    return new EngineError('context_overflow', message, { status })
  }
  if (status >= 500) {
    return new EngineError('provider_unavailable', message, { status, retryable: true })
  }
  return new EngineError('protocol', message, { status })
}

/** Convert any thrown value into an EngineError without losing the cause. */
export const normalizeError = (error: unknown, signal?: AbortSignal): EngineError => {
  if (error instanceof EngineError) return error
  if (signal?.aborted) {
    return new EngineError('cancelled', 'The request was cancelled.')
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new EngineError('timeout', error.message, { retryable: true })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new EngineError('internal', message)
}
