/**
 * Retry-After 解析与限流元数据提取（纯函数，可 Node 测试）。
 *
 * 统一所有来源的重试等待信息：
 *  - HTTP `Retry-After` 头（秒数或 HTTP 日期）；
 *  - JSON 体里的 `retry_after` / `retryAfter` / `retry_after_ms` / `retry-after-ms`；
 *  - 文本消息里 "retry after N seconds" / "retry in N ms"。
 * 全部规范化为毫秒。非法 / 超出范围的值被拒绝（返回 undefined），避免把毫秒当秒。
 */

const SECOND = 1000
const MAX_MS = 60 * 60 * 1000 // 1 小时封顶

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

/** 校验毫秒值范围 */
const inRange = (ms: number): boolean => Number.isFinite(ms) && ms >= 0 && ms <= MAX_MS

/** 解析 HTTP Retry-After 头：秒数或 HTTP 日期 */
export const parseRetryAfterHeader = (raw: string | null | undefined, now: number = Date.now()): RetryAfterResult | null => {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return null
  }
  const trimmed = raw.trim()
  // 秒数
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
  // HTTP 日期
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

/** 从对象里递归查找 retry 字段（只看一层嵌套，避免误匹配） */
export const extractRetryAfterFromObject = (value: unknown): RetryAfterResult | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  // 直接字段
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
      // 启发式：小于 10000 视为秒（避免把毫秒当秒）；>= 10000 视为毫秒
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
  // 嵌套 error 对象
  if (record.error && typeof record.error === 'object') {
    const nested = extractRetryAfterFromObject(record.error)
    if (nested) {
      return nested
    }
  }
  return null
}

/** 从文本消息里提取 retry 信息 */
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

/** 综合入口：优先 JSON → 文本 → 头（头通常最权威，但这里 JSON 已含明确 ms）。
 *  实际优先级由调用方决定；此函数按 header > json > text 顺序尝试。 */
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

/** 是否为可恢复的限流/繁忙错误（不含配额耗尽） */
export const isQuotaExhaustedMessage = (message: string | null | undefined): boolean => {
  if (typeof message !== 'string') {
    return false
  }
  return /quota[_ ]?exceeded/i.test(message) && !/rate/i.test(message)
}
