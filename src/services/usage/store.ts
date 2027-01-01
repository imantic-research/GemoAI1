import { useEffect, useState } from 'react'
import { deviceHeaders } from '../auth/deviceCredential.js'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { estimateCost } from '../api/openai.js'
import { currentToken } from '../auth/store.js'
import type { DiscoveredModel } from '../providers/types.js'
import type { MessageUsage } from '../api/types.js'
import { TokenUsageTracker } from '../tokens/usageTracker.js'

export type UsageRecord = {
  id: string
  at: number
  providerId: string
  providerName: string
  model: string
  /** Prompt tokens billed fresh (cache reads/writes are counted separately). */
  promptTokens: number
  /** Prompt tokens read from the provider cache. */
  cachedTokens: number
  /** Prompt tokens written into the provider cache. */
  cacheWriteTokens?: number
  completionTokens: number
  /** Reasoning subset of completionTokens — never added to any total. */
  reasoningTokens: number | null
  totalTokens: number
  /** 'provider' = the provider reported it; 'estimated' = we counted it locally */
  source: 'provider' | 'estimated'
  requestId?: string
  costUsd: number | null
  sessionId?: string
  userId?: string
}

/** R7 — سجل الطلبات بمفتاح requestId: إعادة المحاولة لا تُحتسب مرتين. */
export const requestUsageTracker = new TokenUsageTracker()

const STORAGE_KEY = 'chat-demo:usage'
const FEEDBACK_KEY = 'chat-demo:usage-feedback'
const MAX_RECORDS = 1000

export type UsageFeedback = { up: number; down: number }

const readFeedback = (): UsageFeedback => {
  try {
    const raw = JSON.parse(localStorage.getItem(FEEDBACK_KEY) ?? 'null')
    return raw && typeof raw.up === 'number' && typeof raw.down === 'number'
      ? { up: raw.up, down: raw.down }
      : { up: 0, down: 0 }
  } catch {
    return { up: 0, down: 0 }
  }
}

const writeFeedback = (feedback: UsageFeedback) => {
  try {
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(feedback))
  } catch {
  }
}

const readStored = (): UsageRecord[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return []
    }
    // R7 — سجلات قديمة قد تفتقد totalTokens/source؛ تُكمَّل بلا فقد بيانات.
    return value
      .filter((item) => typeof item?.at === 'number')
      .map((item) => ({
        ...item,
        totalTokens:
          typeof item.totalTokens === 'number'
            ? item.totalTokens
            : (item.promptTokens ?? 0) + (item.completionTokens ?? 0),
        source: item.source === 'estimated' ? 'estimated' : 'provider',
      }))
  } catch {
    return []
  }
}

const writeStored = (records: UsageRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)))
  } catch {
  }
}

type UsageState = {
  records: UsageRecord[]
  feedback: UsageFeedback
}

export const useUsage = create<UsageState>(() => ({ records: readStored(), feedback: readFeedback() }))

const { setState } = useUsage

export const recordUsage = (
  provider: { id: string; name: string },
  modelId: string,
  modelInfo: DiscoveredModel | null,
  usage: MessageUsage,
  sessionId?: string,
  meta?: { requestId?: string; userId?: string }
) => {
  const requestId = meta?.requestId ?? createId()
  const tracked = requestUsageTracker.record({
    requestId,
    userId: meta?.userId ?? 'local',
    provider: provider.id,
    model: modelId,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    reasoningTokens: usage.reasoning_tokens ?? null,
    cacheReadTokens: usage.cache_read_input_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens,
    source: 'provider',
  })
  if (!tracked.recorded) {
    // نفس الطلب (إعادة محاولة/استئناف) — الاستهلاك مسجّل بالفعل.
    return
  }
  const record: UsageRecord = {
    id: createId(),
    at: Date.now(),
    providerId: provider.id,
    providerName: provider.name,
    model: modelId,
    promptTokens: usage.input_tokens,
    cachedTokens: usage.cache_read_input_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens,
    completionTokens: usage.output_tokens,
    reasoningTokens: usage.reasoning_tokens ?? null,
    totalTokens: tracked.record.totalTokens,
    source: 'provider',
    requestId,
    ...(meta?.userId ? { userId: meta.userId } : {}),
    costUsd: estimateCost(modelInfo, {
      input_tokens: usage.input_tokens,
      cache_read_input_tokens: usage.cache_read_input_tokens,
      output_tokens: usage.output_tokens,
    }),
    ...(sessionId ? { sessionId } : {}),
  }
  setState((state) => {
    const records = [record, ...state.records].slice(0, MAX_RECORDS)
    writeStored(records)
    return { records }
  })
}

export const sessionUsageTotals = (
  sessionId: string
): { requests: number; promptTokens: number; completionTokens: number; costUsd: number } => {
  const records = useUsage
    .getState()
    .records.filter((record) => record.sessionId === sessionId)
  return {
    requests: records.length,
    promptTokens: records.reduce((sum, record) => sum + record.promptTokens, 0),
    completionTokens: records.reduce((sum, record) => sum + record.completionTokens, 0),
    costUsd: records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
  }
}

export const clearUsage = () => {
  setState({ records: [], feedback: { up: 0, down: 0 } })
  writeStored([])
  writeFeedback({ up: 0, down: 0 })
}

export const recordFeedback = (kind: 'up' | 'down') => {
  setState((state) => {
    const feedback = { ...state.feedback, [kind]: state.feedback[kind] + 1 }
    writeFeedback(feedback)
    return { feedback }
  })
}

export type UsageTotals = {
  requests: number
  promptTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  completionTokens: number
  /** Reasoning subset of completionTokens — shown, never added again. */
  reasoningTokens: number
  totalTokens: number
  costUsd: number
  costKnown: boolean
}

export const getUsageTotals = (records: UsageRecord[]): UsageTotals => {
  const totals: UsageTotals = {
    requests: records.length,
    promptTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costKnown: true,
  }
  for (const record of records) {
    totals.promptTokens += record.promptTokens
    totals.cacheReadTokens += record.cachedTokens
    totals.cacheWriteTokens += record.cacheWriteTokens ?? 0
    totals.completionTokens += record.completionTokens
    totals.reasoningTokens += record.reasoningTokens ?? 0
    // totalTokens is input + cacheRead + cacheWrite + output (reasoning inside output).
    totals.totalTokens += record.totalTokens
    if (record.costUsd === null) {
      totals.costKnown = false
    } else {
      totals.costUsd += record.costUsd
    }
  }
  return totals
}

export type ModelUsage = {
  model: string
  providerName: string
  requests: number
  tokens: number
  costUsd: number
  costKnown: boolean
}

export const getUsageByModel = (records: UsageRecord[]): ModelUsage[] => {
  const byModel = new Map<string, ModelUsage>()
  for (const record of records) {
    const current =
      byModel.get(record.model) ??
      ({
        model: record.model,
        providerName: record.providerName,
        requests: 0,
        tokens: 0,
        costUsd: 0,
        costKnown: true,
      } satisfies ModelUsage)
    current.requests += 1
    current.tokens += record.totalTokens
    if (record.costUsd === null) {
      current.costKnown = false
    } else {
      current.costUsd += record.costUsd
    }
    byModel.set(record.model, current)
  }
  return [...byModel.values()].sort((a, b) => b.tokens - a.tokens)
}

export type DayUsage = { day: string; label: number; tokens: number; requests: number }

export const getUsageByDay = (records: UsageRecord[], days: number): DayUsage[] => {
  const dayMs = 24 * 60 * 60 * 1000
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const buckets = new Map<number, DayUsage>()
  for (let i = days - 1; i >= 0; i -= 1) {
    const start = startOfToday - i * dayMs
    const date = new Date(start)
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate()
    ).padStart(2, '0')}`
    buckets.set(start, {
      day,
      label: start,
      tokens: 0,
      requests: 0,
    })
  }
  for (const record of records) {
    const start = new Date(record.at).setHours(0, 0, 0, 0)
    const bucket = buckets.get(start)
    if (bucket) {
      bucket.tokens += record.totalTokens
      bucket.requests += 1
    }
  }
  return [...buckets.values()].sort((a, b) => a.label - b.label)
}

// ---------------------------------------------------------------------------
// v2.9 → v3.0 — حالة الاستخدام على مستوى السيرفر: نافذة الـ5 ساعات (legacy،
// ما زالت تُسجَّل في D1 وتُعرَض في قائمة الحساب) + الحد اليومي الجديد
// (10M توكن/يوم، بأسلوب Google AI Studio / Antigravity) الذي يعرضه مركز
// الاستخدام. المصدر الوحيد للحالتين: GET /v1/quota (D1 عبر الووركر) —
// كلاهما يتجدد عند منتصف الليل UTC.
// ---------------------------------------------------------------------------

export type UsageWindowState = {
  usedSeconds: number
  limitSeconds: number
  remainingSeconds: number
  /** لحظة تجدد النافذة (epoch ms) — من resetsInSeconds على السيرفر */
  resetAt: number
  /** true بعد أول استجابة ناجحة من السيرفر */
  synced: boolean
}

const DEFAULT_WINDOW_SECONDS = 5 * 60 * 60

const nextUtcMidnight = (): number => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
}

const initialWindow = (): UsageWindowState => ({
  usedSeconds: 0,
  limitSeconds: DEFAULT_WINDOW_SECONDS,
  remainingSeconds: DEFAULT_WINDOW_SECONDS,
  resetAt: nextUtcMidnight(),
  synced: false,
})

export const useUsageWindow = create<UsageWindowState>(() => initialWindow())

/** يطبّق لقطة السيرفر (window + resetsInSeconds) على المتجر. */
export const applyServerUsageWindow = (
  snapshot: { usedSeconds?: unknown; limitSeconds?: unknown; remainingSeconds?: unknown } | null | undefined,
  resetsInSeconds?: unknown,
): void => {
  if (!snapshot) {
    if (typeof resetsInSeconds === 'number' && Number.isFinite(resetsInSeconds) && resetsInSeconds > 0) {
      useUsageWindow.setState({ resetAt: Date.now() + resetsInSeconds * 1000 })
    }
    return
  }
  const used =
    typeof snapshot.usedSeconds === 'number' ? Math.max(0, Math.floor(snapshot.usedSeconds)) : null
  const limit =
    typeof snapshot.limitSeconds === 'number' ? Math.max(0, Math.floor(snapshot.limitSeconds)) : null
  const remaining =
    typeof snapshot.remainingSeconds === 'number'
      ? Math.max(0, Math.floor(snapshot.remainingSeconds))
      : null
  const resets =
    typeof resetsInSeconds === 'number' && Number.isFinite(resetsInSeconds) && resetsInSeconds > 0
      ? Date.now() + resetsInSeconds * 1000
      : nextUtcMidnight()
  useUsageWindow.setState((state) => ({
    usedSeconds: used ?? state.usedSeconds,
    limitSeconds: limit ?? state.limitSeconds,
    remainingSeconds:
      remaining ?? (used !== null && limit !== null ? Math.max(0, limit - used) : state.remainingSeconds),
    resetAt: resets,
    synced: true,
  }))
}

// ---------------------------------------------------------------------------
// v3.0 — الحد اليومي على مستوى الكلاود (10M توكن/يوم، يتجدد 00:00 UTC):
// نفس أسلوب Google AI Studio / Antigravity — نسبة متبقية + لحظة تجدد،
// والسيرفر (D1) هو المصدر الوحيد عبر GET /v1/quota (حقل daily).
// ---------------------------------------------------------------------------

export type DailyLimitState = {
  plan: 'free'
  planLabel: string
  usedTokens: number
  limitTokens: number
  remainingTokens: number
  /** 0..100 */
  percentRemaining: number
  /** لحظة التجدد (epoch ms) — من resetsInSeconds على السيرفر */
  resetAt: number
  /** true بعد أول استجابة ناجحة من السيرفر */
  synced: boolean
}

export const DAILY_LIMIT_TOKENS_DEFAULT = 10_000_000

const initialDailyLimit = (): DailyLimitState => ({
  plan: 'free',
  planLabel: 'Gemo Free',
  usedTokens: 0,
  limitTokens: DAILY_LIMIT_TOKENS_DEFAULT,
  remainingTokens: DAILY_LIMIT_TOKENS_DEFAULT,
  percentRemaining: 100,
  resetAt: nextUtcMidnight(),
  synced: false,
})

export const useDailyLimit = create<DailyLimitState>(() => initialDailyLimit())

/** يطبّق لقطة الحد اليومي (حقل daily من /v1/quota) على المتجر. */
export const applyServerDailyLimit = (
  daily: {
    plan?: unknown
    planLabel?: unknown
    usedTokens?: unknown
    limitTokens?: unknown
    remainingTokens?: unknown
    percentRemaining?: unknown
    resetsInSeconds?: unknown
    resetAt?: unknown
  } | null | undefined,
): void => {
  if (!daily) {
    return
  }
  const numberOr = (value: unknown, fallback: number | null): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback
  const limitTokens = numberOr(daily.limitTokens, null)
  const usedTokens = numberOr(daily.usedTokens, null)
  const remainingTokens = numberOr(daily.remainingTokens, null)
  const resetsInSeconds = numberOr(daily.resetsInSeconds, null)
  const resetAt = numberOr(daily.resetAt, null)
  const percent = numberOr(daily.percentRemaining, null)
  useDailyLimit.setState((state) => {
    const nextLimit = limitTokens ?? state.limitTokens
    const nextUsed = usedTokens ?? state.usedTokens
    const nextRemaining =
      remainingTokens ?? Math.max(0, nextLimit - nextUsed)
    return {
      plan: 'free',
      planLabel: typeof daily.planLabel === 'string' && daily.planLabel ? daily.planLabel : state.planLabel,
      usedTokens: nextUsed,
      limitTokens: nextLimit,
      remainingTokens: nextRemaining,
      percentRemaining: Math.max(
        0,
        Math.min(
          100,
          percent ?? Math.round((nextRemaining / Math.max(1, nextLimit)) * 100)
        )
      ),
      resetAt:
        resetAt ??
        (resetsInSeconds && resetsInSeconds > 0
          ? Date.now() + resetsInSeconds * 1000
          : state.resetAt),
      synced: true,
    }
  })
}

/** «9.4M» / «850K» / «742» */
export const formatTokenCount = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`
  }
  return String(Math.max(0, Math.round(tokens)))
}

let windowRefreshInFlight: Promise<void> | null = null

/**
 * يجلب النافذة والحد اليومي الحقيقيين من السيرفر (بلا أي تخزين محلي —
 * السيرفر المصدر الوحيد). نداء واحد يغذي الحالتين معاً.
 */
export const refreshUsageWindow = async (): Promise<void> => {
  if (windowRefreshInFlight) {
    return windowRefreshInFlight
  }
  windowRefreshInFlight = (async () => {
    try {
      // وضع الضيف: بلا توكن، الووركر يعرّف الضيف من الـIP — العدّاد حقيقي
      // على السيرفر حتى بدون تسجيل دخول.
      const token = currentToken()
      // v3.9 — اعتماد الجهاز يُعرّف الضيف للووركر (بلا حساب)؛ مع جلسة
      // Firebase يتجاهله الووركر ويعتمد التوكن.
      const response = await fetch('/v1/quota', {
        headers: { ...deviceHeaders(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok) {
        return
      }
      const body = (await response.json()) as {
        daily?: Parameters<typeof applyServerDailyLimit>[0]
        window?: { usedSeconds?: unknown; limitSeconds?: unknown; remainingSeconds?: unknown }
        resetsInSeconds?: unknown
      }
      applyServerUsageWindow(body.window, body.resetsInSeconds)
      applyServerDailyLimit(body.daily)
    } catch {
      // الشبكة أو السيرفر غير متاح — نبقي آخر حالة معروفة
    } finally {
      windowRefreshInFlight = null
    }
  })()
  return windowRefreshInFlight
}

/** «4h 12m» / «42m» / «45s» */
export const formatWindowDuration = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m`
  }
  return `${Math.max(1, total)}s`
}

/** v2.9 — hook العدّ التنازلي الحي حتى تجدد النافذة: يعيد «4h 12m» ويُحدّث
 *  نفسه كل 30 ثانية (ومع رجوع التبويب للواجهة) من طابع resetAt — بلا طلبات شبكة. */
export const useUsageRenewCountdown = (): string => {
  const resetAt = useUsageWindow((state) => state.resetAt)
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 30_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick((value) => value + 1)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return formatWindowDuration(Math.max(0, Math.floor((resetAt - Date.now()) / 1000)))
}
