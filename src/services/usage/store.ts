import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { estimateCost } from '../api/openai.js'
import type { DiscoveredModel } from '../providers/types.js'
import type { MessageUsage } from '../api/types.js'

/**
 * 用量洞察：逐次记录每轮请求的 Token 用量与估算费用（依据 /models 的定价元数据）。
 * 存 localStorage（最多 MAX 条），供「用量」面板聚合展示。
 */

export type UsageRecord = {
  id: string
  at: number
  providerId: string
  providerName: string
  model: string
  promptTokens: number
  cachedTokens: number
  completionTokens: number
  reasoningTokens: number | null
  /** 按模型定价估算的费用（USD）；无定价数据为 null */
  costUsd: number | null
  /** v9.6 Cost Tracking：来源会话（逐会话账单聚合；空 = 历史记录） */
  sessionId?: string
}

const STORAGE_KEY = 'chat-demo:usage'
const FEEDBACK_KEY = 'chat-demo:usage-feedback'
const MAX_RECORDS = 1000

/** 回答反馈计数（👍/👎），随用量一起展示与清理 */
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
    // 存储不可用时只在内存中生效
  }
}

const readStored = (): UsageRecord[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((item) => typeof item?.at === 'number') : []
  } catch {
    return []
  }
}

const writeStored = (records: UsageRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_RECORDS)))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

type UsageState = {
  records: UsageRecord[]
  feedback: UsageFeedback
}

export const useUsage = create<UsageState>(() => ({ records: readStored(), feedback: readFeedback() }))

const { setState } = useUsage

/** 记录一轮请求的用量；modelInfo 为 null 时费用记为未知；sessionId 关联会话账单 */
export const recordUsage = (
  provider: { id: string; name: string },
  modelId: string,
  modelInfo: DiscoveredModel | null,
  usage: MessageUsage,
  sessionId?: string
) => {
  const record: UsageRecord = {
    id: createId(),
    at: Date.now(),
    providerId: provider.id,
    providerName: provider.name,
    model: modelId,
    promptTokens: usage.input_tokens,
    cachedTokens: usage.cache_read_input_tokens,
    completionTokens: usage.output_tokens,
    reasoningTokens: usage.reasoning_tokens ?? null,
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

/** v9.6：单个会话的用量账单（输入/输出/费用/请求数） */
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

/** 记录一次回答评价（👍/👎），供用量洞察展示 */
export const recordFeedback = (kind: 'up' | 'down') => {
  setState((state) => {
    const feedback = { ...state.feedback, [kind]: state.feedback[kind] + 1 }
    writeFeedback(feedback)
    return { feedback }
  })
}

// ---------- 聚合统计 ----------

export type UsageTotals = {
  requests: number
  promptTokens: number
  completionTokens: number
  reasoningTokens: number
  costUsd: number
  costKnown: boolean
}

export const getUsageTotals = (records: UsageRecord[]): UsageTotals => {
  const totals: UsageTotals = {
    requests: records.length,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
    costKnown: true,
  }
  for (const record of records) {
    totals.promptTokens += record.promptTokens
    totals.completionTokens += record.completionTokens
    totals.reasoningTokens += record.reasoningTokens ?? 0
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

/** 按模型聚合，Token 多的在前 */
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
    current.tokens += record.promptTokens + record.completionTokens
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

/** 最近 days 天逐日用量（含今天），没有记录的天为 0 */
export const getUsageByDay = (records: UsageRecord[], days: number): DayUsage[] => {
  const dayMs = 24 * 60 * 60 * 1000
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const buckets = new Map<number, DayUsage>()
  for (let i = days - 1; i >= 0; i -= 1) {
    const start = startOfToday - i * dayMs
    // v1.1.0 修复：桶键与标签都用本地时区 —— 桶边界是本地零点（setHours(0,0,0,0)），
    // 旧标签用 toISOString()（UTC）输出：非 UTC 时区里今天的用量被标成昨天（悬停
    // title 与 chart key 整体偏一天）。本地 ISO 年-月-日与桶边界一致。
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
      bucket.tokens += record.promptTokens + record.completionTokens
      bucket.requests += 1
    }
  }
  return [...buckets.values()].sort((a, b) => a.label - b.label)
}
