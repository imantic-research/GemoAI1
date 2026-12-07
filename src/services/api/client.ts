import { translate, type TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorBody } from './types.js'
import { extractRetryAfterMs } from './retryAfter.js'

export const API_ORIGIN = __API_ORIGIN__
export type ApiErrorKind =
  | 'http'
  | 'stream'
  | 'network'
  | 'interrupted'
  | 'protocol'
  | 'timeout'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage
  readonly retryAfterMs?: number
  readonly serverType?: string

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number,
    retryAfterMs?: number,
    serverType?: string
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
    this.retryAfterMs = retryAfterMs
    this.serverType = serverType
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  let serverType: string | undefined
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
      serverType = typeof body.error.type === 'string' && body.error.type ? body.error.type : undefined
    }
  } catch {
  }
  let parsedBody: unknown = null
  try {
    parsedBody = JSON.parse(text)
  } catch {
    parsedBody = null
  }
  const retryAfterMs = extractRetryAfterMs({
    header: response.headers.get('retry-after'),
    body: parsedBody,
    message,
  })
  return new ApiError(kind, message, response.status, retryAfterMs, serverType)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw classifyNetworkFailure(error)
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

export const classifyNetworkFailure = (error: unknown): ApiError => {
  if (error instanceof ApiError) {
    return error
  }
  if (error instanceof DOMException || (error instanceof Error && error.name === 'AbortError')) {
    return new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (offline) {
    return new ApiError(
      'network',
      'The device is offline — the request never left this machine (DNS / connection cannot start while offline).'
    )
  }
  const raw = error instanceof Error ? error.message : String(error)
  return new ApiError(
    'network',
    `${raw} — the request did not reach the server. ` +
      'In a browser this is usually one of: CORS blocking (the provider does not allow browser calls), DNS resolution failure, TLS certificate failure, or connection refused. ' +
      'The provider itself may be perfectly online.',
  )
}
