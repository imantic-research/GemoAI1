/**
 * Tool-call 聚合器（纯函数，可 Node 测试）。
 *
 * 把 OpenAI 兼容流里的 tool_calls 增量聚合成稳定的 AgentToolCall[]。
 * 支持：缺失 index、晚到的 id/name、参数分片、并行调用、重复元数据、
 * 乱序到达（在可恢复范围内）。
 */

export type ToolCallDelta = {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

export type AggregatedToolCall = {
  id: string
  name: string
  arguments: string
}

export type AggregationState = {
  /** slot -> call */
  slots: Map<number, AggregatedToolCall>
  /** 创建顺序，用于 tie-break */
  order: number[]
}

export const createAggregationState = (): AggregationState => ({
  slots: new Map(),
  order: [],
})

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export const applyToolCallDelta = (
  state: AggregationState,
  delta: ToolCallDelta
): void => {
  // 1. 定位槽位
  let slot: number | undefined
  if (typeof delta.index === 'number' && Number.isFinite(delta.index)) {
    slot = delta.index
  }
  if (slot === undefined && delta.id) {
    for (const [key, acc] of state.slots) {
      if (acc.id === delta.id) {
        slot = key
        break
      }
    }
  }
  if (slot === undefined && delta.function?.name) {
    for (const [key, acc] of state.slots) {
      if (acc.name === delta.function!.name) {
        slot = key
        break
      }
    }
  }
  if (slot === undefined) {
    if (!delta.id && !delta.function?.name && state.slots.size > 0) {
      // 纯 arguments 续帧：归属最近创建的槽位
      slot = state.order[state.order.length - 1]
    } else {
      const maxKey = state.slots.size > 0 ? Math.max(...state.slots.keys()) : -1
      slot = maxKey + 1
    }
  }
  if (slot === undefined) {
    return
  }
  const existing = state.slots.get(slot)
  const next: AggregatedToolCall = {
    id: delta.id ?? existing?.id ?? `call_${slot}`,
    name: isNonEmpty(delta.function?.name) ? delta.function!.name! : existing?.name ?? '',
    arguments: (existing?.arguments ?? '') + (delta.function?.arguments ?? ''),
  }
  if (!existing) {
    state.order.push(slot)
  }
  state.slots.set(slot, next)
}

export const finalizeToolCalls = (state: AggregationState): AggregatedToolCall[] => {
  return [...state.slots.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => ({ ...call }))
}

/** 校验：name 非空 且 arguments 为合法 JSON（或空串） */
export const isValidToolCall = (call: AggregatedToolCall, knownTools?: Set<string>): boolean => {
  if (!call.name || call.name.trim() === '') {
    return false
  }
  if (knownTools && !knownTools.has(call.name)) {
    return false
  }
  if (call.arguments.trim() === '') {
    return true
  }
  try {
    JSON.parse(call.arguments)
    return true
  } catch {
    return false
  }
}

/** 去重：按 id 去重，保留第一次出现的参数 */
export const dedupeToolCalls = (calls: AggregatedToolCall[]): AggregatedToolCall[] => {
  const seen = new Set<string>()
  const result: AggregatedToolCall[] = []
  for (const call of calls) {
    const key = call.id || `${call.name}:${call.arguments}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(call)
  }
  return result
}
