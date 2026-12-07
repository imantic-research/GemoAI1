/**
 * Fallback Selection（纯函数，可 Node 测试）。
 *
 * 基于真实能力而非 provider kind 过滤候选。
 */

export type FallbackRequirements = {
  needsStreaming?: boolean
  needsToolCalls?: boolean
  needsParallelTools?: boolean
  needsVision?: boolean
  needsReasoning?: boolean
  minContextWindow?: number
  excludedIds?: string[]
}

export type FallbackCandidate = {
  id: string
  label: string
  baseUrl: string
  apiKey: string
  defaultModel: string | null
  /** 能力（可选） */
  capabilities?: {
    streaming?: boolean
    toolCalls?: boolean
    parallelTools?: boolean
    vision?: boolean
    reasoning?: boolean
    contextWindow?: number | null
  }
  /** 健康状态 */
  health?: 'healthy' | 'degraded' | 'cooldown' | 'invalid-credentials'
  /** 冷却到期时间（epoch ms） */
  cooldownUntil?: number
}

export type SelectionResult = {
  selected: FallbackCandidate | null
  reason: string
  considered: string[]
  excluded: { id: string; reason: string }[]
}

export const selectFallback = (
  candidates: FallbackCandidate[],
  currentId: string,
  requirements: FallbackRequirements,
  now: number = Date.now()
): SelectionResult => {
  const excluded: { id: string; reason: string }[] = []
  const considered: string[] = []
  const excludedSet = new Set(requirements.excludedIds ?? [])

  const eligible: FallbackCandidate[] = []
  for (const c of candidates) {
    if (c.id === currentId) {
      excluded.push({ id: c.id, reason: 'current provider' })
      continue
    }
    if (!c.apiKey || c.apiKey.trim() === '') {
      excluded.push({ id: c.id, reason: 'no api key' })
      continue
    }
    if (excludedSet.has(c.id)) {
      excluded.push({ id: c.id, reason: 'user-excluded' })
      continue
    }
    if (c.health === 'invalid-credentials') {
      excluded.push({ id: c.id, reason: 'invalid credentials' })
      continue
    }
    if (c.cooldownUntil !== undefined && c.cooldownUntil > now) {
      excluded.push({ id: c.id, reason: 'cooldown' })
      continue
    }
    // 能力检查
    const caps = c.capabilities
    if (requirements.needsStreaming && caps?.streaming === false) {
      excluded.push({ id: c.id, reason: 'no streaming' })
      continue
    }
    if (requirements.needsToolCalls && caps?.toolCalls === false) {
      excluded.push({ id: c.id, reason: 'no tool calls' })
      continue
    }
    if (requirements.needsParallelTools && caps?.parallelTools === false) {
      excluded.push({ id: c.id, reason: 'no parallel tools' })
      continue
    }
    if (requirements.needsVision && caps?.vision === false) {
      excluded.push({ id: c.id, reason: 'no vision' })
      continue
    }
    if (requirements.needsReasoning && caps?.reasoning === false) {
      excluded.push({ id: c.id, reason: 'no reasoning' })
      continue
    }
    if (requirements.minContextWindow && (caps?.contextWindow ?? 0) < requirements.minContextWindow) {
      excluded.push({ id: c.id, reason: 'insufficient context window' })
      continue
    }
    if (!c.defaultModel) {
      excluded.push({ id: c.id, reason: 'no default model' })
      continue
    }
    considered.push(c.id)
    eligible.push(c)
  }

  if (eligible.length === 0) {
    return { selected: null, reason: 'no eligible candidate', considered, excluded }
  }
  // 优先 healthy，其次 degraded；cooldown 已过滤
  const healthy = eligible.filter((c) => c.health === 'healthy' || c.health === undefined)
  const pool = healthy.length > 0 ? healthy : eligible
  // 稳定选择：保持候选输入顺序（与 pickFallbackCandidate 一致），避免无谓的行为漂移
  return { selected: pool[0], reason: 'selected', considered, excluded }
}

/** 防止 fallback 循环：记录已尝试的 provider id */
export class FallbackLoopGuard {
  private tried = new Set<string>()
  constructor(private readonly maxAttempts: number = 5) {}

  canTry(id: string): boolean {
    if (this.tried.size >= this.maxAttempts) {
      return false
    }
    return !this.tried.has(id)
  }

  markTried(id: string): void {
    this.tried.add(id)
  }

  triedIds(): string[] {
    return [...this.tried]
  }

  reset(): void {
    this.tried.clear()
  }
}
