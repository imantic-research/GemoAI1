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
