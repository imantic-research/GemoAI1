import { translate, type TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorBody } from './types.js'
import { extractRetryAfterMs } from './retryAfter.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'
  /** v1.20.1（用户规格 Phase 4）：超时 —— 与 network 分离，连接建立 / 首响应 /
   *  流空闲三类超时在报错文案里如实区分（不再笼统报「网络错误」） */
  | 'timeout'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage
  /** v9.5.1：服务端 Retry-After 头（毫秒）；限流恢复直接读取 */
  readonly retryAfterMs?: number
  /** v1.48.4（401 根修）：响应体里服务商/Worker 的机器可读错误类型 ——
   *  Gemo Worker 鉴权拒绝是 'auth_session'（会话身份问题），上游服务商
   *  401 原样透传（无此标记）。据此区分「重新登录」与「换 API Key」。 */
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
  // v1.48.4（401 根修）：捕获机器可读的 error.type（Gemo Worker 鉴权拒绝 = auth_session）
  let serverType: string | undefined
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
      serverType = typeof body.error.type === 'string' && body.error.type ? body.error.type : undefined
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  // v9.5.1：携带 Retry-After 头（秒数或 HTTP 日期）供限流恢复读取
  // + JSON 体 / 文本里的 retry_after / retryAfter / retry_after_ms / 文本秒数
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
    // v1.20.1（用户规格 7 · Failed to fetch 精确诊断）：浏览器把 CORS / DNS / TLS /
    // 连接拒绝 / 断网全部折叠成一个不可辨认的 TypeError("Failed to fetch")。
    // 这里按环境信号做诚实的二分：明确离线 → offline；其余 → 「请求未到达服务端
    // （跨域拦截 / DNS / TLS / 连接拒绝）」，绝不笼统报「服务商离线」，绝不泄露 Key。
    throw classifyNetworkFailure(error)
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

/**
 * v1.20.1（用户规格 7）：网络层失败的诚实分类。浏览器安全模型不给原始失败原因，
 * 但可辨认的信号仍然存在：AbortError（主动取消，原样上抛）、离线状态（navigator.onLine）、
 * TimeoutError（AbortSignal.timeout）。分类结果用于用户可读的诊断（description 永远
 * 不含 URL 查询参数之外的敏感信息 —— API Key 只出现在 Authorization 头，从不入错文）。
 */
export const classifyNetworkFailure = (error: unknown): ApiError => {
  if (error instanceof ApiError) {
    return error
  }
  if (error instanceof DOMException || (error instanceof Error && error.name === 'AbortError')) {
    // 主动取消（调用方 signal）—— 由上层按取消语义处理，这里只包装不判性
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
