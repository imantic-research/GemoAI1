import type { ErrorCode } from './protocol.js'

/** One normalized error type for the whole engine. */
export class EngineError extends Error {
  readonly code: ErrorCode
  readonly retryable: boolean
  readonly status?: number
  /**
   * The provider's own error type, when it answered with a structured JSON body
   * (the Gemo worker sends `{ error: { message, type, code } }`, e.g.
   * `auth_session`, `daily_limit_reached`, `provider_auth`).
   */
  readonly serverType?: string
  /** Retry-After from the provider response, in milliseconds. */
  readonly retryAfterMs?: number

  constructor(
    code: ErrorCode,
    message: string,
    options: {
      retryable?: boolean
      status?: number
      serverType?: string
      retryAfterMs?: number
    } = {}
  ) {
    super(message)
    this.name = 'EngineError'
    this.code = code
    this.retryable = options.retryable ?? false
    this.status = options.status
    this.serverType = options.serverType
    this.retryAfterMs = options.retryAfterMs
  }
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  'rate_limit',
  'provider_unavailable',
  'timeout',
])

export const isRetryableCode = (code: ErrorCode): boolean => RETRYABLE.has(code)

type StructuredBody = { message?: string; type?: string }

/**
 * Reads a provider error body. Structured bodies win: `{ error: { message, type } }`
 * (the Gemo worker, OpenAI-style) or a flat `{ message, type }`. Anything else is
 * returned as-is so the user still sees what the provider said.
 */
export const parseErrorBody = (detail: string): StructuredBody => {
  const text = detail.trim()
  if (!text.startsWith('{')) {
    return {}
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object') {
      return {}
    }
    const root = parsed as Record<string, unknown>
    const nested = root.error
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const inner = nested as Record<string, unknown>
      return {
        message: typeof inner.message === 'string' ? inner.message : undefined,
        type: typeof inner.type === 'string' ? inner.type : undefined,
      }
    }
    return {
      message: typeof root.message === 'string' ? root.message : undefined,
      type: typeof root.type === 'string' ? root.type : undefined,
    }
  } catch {
    return {}
  }
}

/** Retry-After as seconds or an HTTP date, in milliseconds. */
export const parseRetryAfter = (headers?: Headers | null, now = Date.now()): number | undefined => {
  const raw = headers?.get('retry-after')?.trim()
  if (!raw) {
    return undefined
  }
  if (/^\d+$/.test(raw)) {
    return Number(raw) * 1000
  }
  const at = Date.parse(raw)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

/** Worker/proxy types that mean "the upstream refused this request", not an outage. */
const NON_TRANSIENT_UPSTREAM = /^provider_(auth|forbidden|unconfigured|insufficient_balance|content_filter|invalid_request)$/

/** Map an HTTP status from a provider to a normalized error. */
export const errorFromStatus = (status: number, detail: string, headers?: Headers | null): EngineError => {
  const body = parseErrorBody(detail)
  const message = (body.message ?? detail).trim() || `Provider returned HTTP ${status}`
  const retryAfterMs = parseRetryAfter(headers)
  const make = (code: ErrorCode, retryable = false) =>
    new EngineError(code, message, { status, retryable, serverType: body.type, retryAfterMs })
  if (status === 401 || status === 403) {
    return make('auth')
  }
  if (status === 429) {
    return make('rate_limit', true)
  }
  if (status === 400 || status === 422) {
    return make('protocol')
  }
  if (status === 413) {
    return make('context_overflow')
  }
  if (status >= 500) {
    // A 502 that carries a provider_* refusal type (key rejected, quota, content
    // filter) is a definite answer: retrying it as an outage only burns rounds.
    return make('provider_unavailable', !body.type || !NON_TRANSIENT_UPSTREAM.test(body.type))
  }
  return make('protocol')
}

/** The shapes a browser fetch rejects with when the network itself fails. */
const NETWORK_FAILURE = /failed to fetch|fetch failed|networkerror|network request failed|load failed|network error|err_internet_disconnected|err_name_not_resolved|err_connection/i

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
  // A rejected fetch (offline, DNS, connection refused) is a provider outage:
  // retryable, so the store's reconnect/fallback path can run for it.
  if (error instanceof TypeError || NETWORK_FAILURE.test(message)) {
    return new EngineError('provider_unavailable', message || 'Network request failed', {
      retryable: true,
    })
  }
  return new EngineError('internal', message)
}
