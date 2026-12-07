const SECOND = 1000
const MAX_MS = 60 * 60 * 1000

export type RetryAfterSource =
  | 'header-seconds'
  | 'header-date'
  | 'json-ms'
  | 'json-seconds'
  | 'text-ms'
  | 'text-seconds'

export type RetryAfterResult = {
  ms: number
  source: RetryAfterSource
}

const inRange = (ms: number): boolean => Number.isFinite(ms) && ms >= 0 && ms <= MAX_MS

export const parseRetryAfterHeader = (raw: string | null | undefined, now: number = Date.now()): RetryAfterResult | null => {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null
  }
  const trimmed = raw.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds < 0) {
      return null
    }
    const ms = Math.round(seconds * SECOND)
    if (!inRange(ms)) {
      return null
    }
    return { ms, source: 'header-seconds' }
  }
  const date = Date.parse(trimmed)
  if (Number.isFinite(date)) {
    const ms = Math.max(0, date - now)
    if (!inRange(ms)) {
      return null
    }
    return { ms, source: 'header-date' }
  }
  return null
}

export const extractRetryAfterFromObject = (value: unknown): RetryAfterResult | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const msKeys = ['retry_after_ms', 'retryAfterMs', 'retry-after-ms', 'retry_after_millis']
  for (const key of msKeys) {
    const v = record[key]
    if (typeof v === 'number' && Number.isFinite(v)) {
      const ms = Math.round(v)
      if (inRange(ms)) {
        return { ms, source: 'json-ms' }
      }
    }
  }
  const secKeys = ['retry_after', 'retryAfter', 'retry-after', 'retry_after_seconds']
  for (const key of secKeys) {
    const v = record[key]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      if (v < 10000) {
        const ms = Math.round(v * SECOND)
        if (inRange(ms)) {
          return { ms, source: 'json-seconds' }
        }
      } else {
        const ms = Math.round(v)
        if (inRange(ms)) {
          return { ms, source: 'json-ms' }
        }
      }
    }
    if (typeof v === 'string') {
      const parsed = parseRetryAfterHeader(v, Date.now())
      if (parsed) {
        return parsed
      }
    }
  }
  if (record.error && typeof record.error === 'object') {
    const nested = extractRetryAfterFromObject(record.error)
    if (nested) {
      return nested
    }
  }
  return null
}

export const extractRetryAfterFromText = (text: string | null | undefined): RetryAfterResult | null => {
  if (typeof text !== 'string' || text === '') {
    return null
  }
  // ms
  const msMatch = /retry[^.\d]{0,24}(\d{1,8})\s*ms/i.exec(text)
  if (msMatch) {
    const ms = Number(msMatch[1])
    if (inRange(ms)) {
      return { ms, source: 'text-ms' }
    }
  }
  // seconds
  const secMatch = /retry[^.\d]{0,24}(\d{1,4})\s*(s|sec|second)/i.exec(text)
  if (secMatch) {
    const ms = Number(secMatch[1]) * SECOND
    if (inRange(ms)) {
      return { ms, source: 'text-seconds' }
    }
  }
  return null
}

export const extractRetryAfterMs = (options: {
  header?: string | null
  body?: unknown
  message?: string | null
  now?: number
}): number | undefined => {
  const now = options.now ?? Date.now()
  const fromHeader = parseRetryAfterHeader(options.header, now)
  if (fromHeader) {
    return fromHeader.ms
  }
  const fromBody = extractRetryAfterFromObject(options.body)
  if (fromBody) {
    return fromBody.ms
  }
  const fromText = extractRetryAfterFromText(options.message)
  if (fromText) {
    return fromText.ms
  }
  return undefined
}

export const isQuotaExhaustedMessage = (message: string | null | undefined): boolean => {
  if (typeof message !== 'string') {
    return false
  }
  return /quota[_ ]?exceeded/i.test(message) && !/rate/i.test(message)
}
