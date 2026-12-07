import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { useEngineSettings } from './engineSettings.js'

/**
 * Rate Limit Recovery（v9.5.1 Agent Execution Intelligence）：
 * 429 / 限流 / 服务端繁忙 的真实恢复策略 ——
 * - 读取 Retry-After（秒数或 HTTP 日期）与各家 provider 的限流元数据；
 * - 指数退避 + 抖动（Exponential Backoff with Jitter）；
 * - 尊重最大重试次数与总等待上限，绝不无限重试；
 * - quota_exceeded（配额耗尽，重试无意义）明确识别为不可恢复；
 * - 可选的备用 provider 切换 —— 仅在用户明确允许且存在可用候选时，绝不静默切换。
 */

/** provider 侧限流错误的额外信息 */
export type RateLimitInfo = {
  /** 建议等待的毫秒数（来自 Retry-After 或 provider 元数据） */
  retryAfterMs?: number
  /** provider 自带的限流元数据（如 OpenAI 风格 error 结构里的字段） */
  meta?: Record<string, unknown>
}

const SECOND = 1000

/** 解析 Retry-After 头：秒数或 HTTP 日期 */
/** Read rate-limit info from any error shape (provider metadata best effort).
 *  v0.6.0 (Issue 4 root fix): signature widened from ApiError to unknown
 *  (structural read) - provider proxies / gateways / stream wrappers sometimes
 *  throw a plain Error (message "Too many requests. Please try again later.")
 *  with no ApiError wrapper; those were judged recoverable by
 *  isRecoverableRateLimit but could not reach retryAfterMs metadata. Now any
 *  error carrying a numeric retryAfterMs or rate-limit wording is parsed. */
export const readRateLimitInfo = (error: unknown): RateLimitInfo => {
  const candidate = (error ?? null) as { retryAfterMs?: unknown; message?: string } | null
  // normalized retryAfterMs first (from HTTP header / JSON body / text)
  if (candidate && typeof candidate.retryAfterMs === 'number' && candidate.retryAfterMs >= 0) {
    return { retryAfterMs: candidate.retryAfterMs }
  }
  const message = candidate?.message ?? ''
  // Intern AI / OpenAI 风格：error.code === 'quota_exceeded' 表示配额耗尽（不可恢复）
  if (/quota[_ ]?exceeded/i.test(message) && !/rate/i.test(message)) {
    return { meta: { quotaExceeded: true } }
  }
  const secondsMatch = /retry[^.\d]{0,24}(\d{1,4})\s*(s|sec|second)/i.exec(message)
  if (secondsMatch) {
    return { retryAfterMs: Number(secondsMatch[1]) * SECOND }
  }
  return {}
}

/** 是否为可通过等待恢复的限流 / 繁忙错误（不含配额耗尽） */
export const isRecoverableRateLimit = (error: unknown): boolean => {
  const message = (error as { message?: string } | null)?.message ?? ''
  if (/too many requests|rate.?limit|429/i.test(message) && !/quota[_ ]?exceeded/i.test(message)) {
    return true
  }
  if (!(error instanceof ApiError)) {
    return false
  }
  if (/quota[_ ]?exceeded/i.test(error.message ?? '') && !/rate/i.test(error.message ?? '')) {
    return false
  }
  const condition = classifyApiError(error)
  return condition === 'rateLimited' || condition === 'serverBusy'
}

/** 指数退避 + 抖动：base * 2^attempt，抖动 ±25%，封顶 maxDelay */
export const computeBackoff = (attempt: number, retryAfterMs?: number): number => {
  const { backoffBaseMs, backoffMaxMs } = useEngineSettings.getState()
  const base = backoffBaseMs * 2 ** Math.max(0, attempt - 1)
  const capped = Math.min(base, backoffMaxMs)
  const jitter = capped * (Math.random() * 0.5 - 0.25)
  const computed = Math.max(250, Math.round(capped + jitter))
  if (retryAfterMs === undefined) {
    return computed
  }
  return Math.min(Math.max(retryAfterMs, computed), Math.max(backoffMaxMs, 30 * SECOND))
}

/** 可中断的等待：用户停止时立刻结束（返回 false 表示放弃） */
export const waitWithAbort = async (ms: number, signal: AbortSignal): Promise<boolean> => {
  if (signal.aborted) {
    return false
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done)
  })
  return !signal.aborted
}


/**
 * 是否为可通过重连恢复的网络层错误（v9.7.5）：
 * - network：请求未到达服务端（断网 / DNS / 跨域拦截）—— 重连有意义；
 * - interrupted：流在 message_stop 前被切断（连接半路断开）—— 重连有意义；
 * - timeout（v1.20.1）：连接建立 / 首响应 / 流空闲超时 —— 重连有意义；
 * 已收到正文内容的场景由调用方判断（receivedContent=false 才允许重发，避免重复内容）。
 */
export const isRecoverableNetworkError = (error: unknown): boolean =>
  error instanceof ApiError && (error.kind === 'network' || error.kind === 'interrupted' || error.kind === 'timeout')

/**
 * 等待浏览器恢复在线（v9.7.5 在线感知重连）：
 * 离线时等待 online 事件（封顶 maxWaitMs，防止无限挂起）；已在线立即返回。
 * 返回 false 表示等待期间用户停止（放弃重连）。
 */
export const waitForOnline = async (signal: AbortSignal, maxWaitMs = 15_000): Promise<boolean> => {
  if (signal.aborted) {
    return false
  }
  if (typeof navigator === 'undefined' || navigator.onLine) {
    return true
  }
  await new Promise<void>((resolve) => {
    const settle = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', settle)
      window.removeEventListener('online', settle)
      resolve()
    }
    const timer = setTimeout(settle, maxWaitMs)
    signal.addEventListener('abort', settle, { once: true })
    window.addEventListener('online', settle, { once: true })
  })
  return !signal.aborted
}

/** 备用 provider 候选：仅当用户允许自动回退且存在其它已配置的 OpenAI 兼容服务商 */
export type FallbackCandidate = {
  id: string
  label: string
  baseUrl: string
  apiKey: string
  defaultModel: string | null
}

export const pickFallbackCandidate = (
  candidates: FallbackCandidate[],
  currentProviderId: string
): FallbackCandidate | null => {
  if (!useEngineSettings.getState().allowProviderFallback) {
    return null
  }
  return candidates.find((item) => item.id !== currentProviderId && item.apiKey) ?? null
}
