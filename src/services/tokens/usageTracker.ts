/**
 * TokenUsageTracker — R7.
 *
 * Records the token usage of each provider request exactly once.
 *  - Provider-reported usage is the primary source (`source: 'provider'`).
 *  - A local estimate is recorded only when the provider sent none, and it is
 *    marked `source: 'estimated'` so a report never mixes the two silently.
 *  - A retry of the same `requestId` replaces an estimate, and never adds a
 *    second record — retries do not double-count.
 *  - Totals are per user; one user's usage is never merged into another's.
 */

export type UsageSource = 'provider' | 'estimated'

export type TokenUsageInput = {
  requestId: string
  userId: string
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  reasoningTokens?: number | null
  cachedTokens?: number | null
  totalTokens?: number | null
  source: UsageSource
  at?: number
}

export type TokenUsageRecord = {
  requestId: string
  userId: string
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cachedTokens: number
  totalTokens: number
  source: UsageSource
  at: number
}

export type UsageTotals = {
  requests: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cachedTokens: number
  totalTokens: number
  estimatedRequests: number
}

const nonNegative = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

export class TokenUsageTracker {
  private readonly byRequest = new Map<string, TokenUsageRecord>()

  record(input: TokenUsageInput): { recorded: boolean; record: TokenUsageRecord } {
    const existing = this.byRequest.get(input.requestId)
    const inputTokens = nonNegative(input.inputTokens)
    const outputTokens = nonNegative(input.outputTokens)
    const reasoningTokens = nonNegative(input.reasoningTokens)
    const cachedTokens = nonNegative(input.cachedTokens)
    const totalTokens =
      nonNegative(input.totalTokens) || inputTokens + outputTokens + reasoningTokens
    const next: TokenUsageRecord = {
      requestId: input.requestId,
      userId: input.userId,
      provider: input.provider,
      model: input.model,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cachedTokens,
      totalTokens,
      source: input.source,
      at: input.at ?? Date.now(),
    }
    if (!existing) {
      this.byRequest.set(input.requestId, next)
      return { recorded: true, record: next }
    }
    // Retry: a real provider figure replaces an estimate; an estimate never
    // replaces a real figure, and the request is still counted once.
    if (existing.source === 'estimated' && next.source === 'provider') {
      this.byRequest.set(input.requestId, next)
      return { recorded: true, record: next }
    }
    return { recorded: false, record: existing }
  }

  get(requestId: string): TokenUsageRecord | null {
    return this.byRequest.get(requestId) ?? null
  }

  records(): TokenUsageRecord[] {
    return [...this.byRequest.values()]
  }

  size(): number {
    return this.byRequest.size
  }

  totals(filter?: { userId?: string; provider?: string; model?: string }): UsageTotals {
    const totals: UsageTotals = {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      estimatedRequests: 0,
    }
    for (const record of this.byRequest.values()) {
      if (filter?.userId !== undefined && record.userId !== filter.userId) continue
      if (filter?.provider !== undefined && record.provider !== filter.provider) continue
      if (filter?.model !== undefined && record.model !== filter.model) continue
      totals.requests += 1
      totals.inputTokens += record.inputTokens
      totals.outputTokens += record.outputTokens
      totals.reasoningTokens += record.reasoningTokens
      totals.cachedTokens += record.cachedTokens
      totals.totalTokens += record.totalTokens
      if (record.source === 'estimated') {
        totals.estimatedRequests += 1
      }
    }
    return totals
  }

  clear(): void {
    this.byRequest.clear()
  }
}

export const usageTracker = new TokenUsageTracker()
