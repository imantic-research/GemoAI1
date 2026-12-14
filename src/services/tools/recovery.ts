import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { useEngineSettings } from './engineSettings.js'

export type RateLimitInfo = {
  retryAfterMs?: number
  meta?: Record<string, unknown>
}

const SECOND = 1000

export const readRateLimitInfo = (error: unknown): RateLimitInfo => {
  const candidate = (error ?? null) as { retryAfterMs?: unknown; message?: string } | null
  // normalized retryAfterMs first (from HTTP header / JSON body / text)
  if (candidate && typeof candidate.retryAfterMs === 'number' && candidate.retryAfterMs >= 0) {
    return { retryAfterMs: candidate.retryAfterMs }
  }
  const message = candidate?.message ?? ''
  if (/quota[_ ]?exceeded/i.test(message) && !/rate/i.test(message)) {
    return { meta: { quotaExceeded: true } }
  }
  const secondsMatch = /retry[^.\d]{0,24}(\d{1,4})\s*(s|sec|second)/i.exec(message)
  if (secondsMatch) {
    return { retryAfterMs: Number(secondsMatch[1]) * SECOND }
  }
  return {}
}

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
  // v2.9.1 (request-lifecycle) — 429 فقط هي rate limit. 5xx (serverBusy)
  // كانت تُصنّف هنا بالخطأ فتظهر للنستخدم «Provider is busy / rate limit»
  // لمشكلة لا علاقة لها بالمعدل؛ الآن تعرج للمسارات الصادقة الأخرى
  // (إعادة اتصال الشبكة أو خطأ سيرفر صريح) — تصنيف كل حالة باسمها.
  const condition = classifyApiError(error)
  return condition === 'rateLimited'
}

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

export const isRecoverableNetworkError = (error: unknown): boolean =>
  error instanceof ApiError && (error.kind === 'network' || error.kind === 'interrupted' || error.kind === 'timeout')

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
