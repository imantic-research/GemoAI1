/**
 * TokenUsageTracker — R7, corrected in v3.2 to the canonical accounting shape.
 *
 * One request is recorded exactly once, keyed by `requestId`:
 *  - Provider-reported usage is the primary source (`source: 'provider'`).
 *  - A local estimate is recorded only when the provider sent none, and it is
 *    marked `source: 'estimated'` so a report never mixes the two silently.
 *  - A retry of the same `requestId` replaces an estimate, and never adds a
 *    second record — retries do not double-count.
 *
 * Field contract (this is the root fix):
 *  - `inputTokens`     prompt tokens billed at full price (cache misses).
 *  - `cacheReadTokens` prompt tokens served from the prompt cache.
 *  - `cacheWriteTokens` prompt tokens written into the prompt cache.
 *  - `outputTokens`    generated tokens. Reasoning is PART of output.
 *  - `reasoningTokens` the reasoning subset of `outputTokens`, when the
 *                      provider reports it. It is never added a second time.
 *  - `totalTokens`     input + cacheRead + cacheWrite + output.
 *
 * So a report built from these totals never charges reasoning twice and never
 * loses cached prompt tokens.
 */

export type UsageSource = 'provider' | 'estimated'

export type TokenUsageInput = {
  requestId: string
  userId: string
  provider: string
  model: string
  /** Prompt tokens billed fresh (they exclude cache reads and cache writes). */
  inputTokens: number
  /** Generated tokens — includes reasoning tokens. */
  outputTokens: number
  /** Reasoning subset of outputTokens (never added on top of it). */
  reasoningTokens?: number | null
  /** Prompt tokens read from the provider cache. */
  cacheReadTokens?: number | null
  /** Prompt tokens written to the provider cache. */
  cacheWriteTokens?: number | null
  /** @deprecated alias of cacheReadTokens, kept for older call sites. */
  cachedTokens?: number | null
  /** Provider total, used only when it is larger than the local sum. */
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
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningTokens: number
  /** input + cacheRead + cacheWrite + output — reasoning is inside output. */
  totalTokens: number
  source: UsageSource
  at: number
}

export type UsageTotals = {
  /** Number of distinct provider requests that reported usage. */
  requests: number
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** Reasoning is a subset of outputTokens — shown, never summed into a total. */
  reasoningTokens: number
  totalTokens: number
  estimatedRequests: number
  /** @deprecated same value as cacheReadTokens. */
  cachedTokens: number
}

const nonNegative = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** Cache reads/writes are prompt tokens: they are never part of output. */
export const canonicalTotalTokens = (usage: {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
}): number =>
  usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens

export class TokenUsageTracker {
  private readonly byRequest = new Map<string, TokenUsageRecord>()

  record(input: TokenUsageInput): { recorded: boolean; record: TokenUsageRecord } {
    const existing = this.byRequest.get(input.requestId)
    const inputTokens = nonNegative(input.inputTokens)
    const outputTokens = nonNegative(input.outputTokens)
    const cacheReadTokens = nonNegative(input.cacheReadTokens ?? input.cachedTokens)
    const cacheWriteTokens = nonNegative(input.cacheWriteTokens)
    // Reasoning is a subset of output: a provider that reports more reasoning
    // than completion tokens is clamped, never silently double-counted.
    const reportedReasoning = nonNegative(input.reasoningTokens)
    const reasoningTokens =
      outputTokens > 0 ? Math.min(reportedReasoning, outputTokens) : reportedReasoning
    const canonical = canonicalTotalTokens({
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
    })
    const providerTotal = nonNegative(input.totalTokens)
    const next: TokenUsageRecord = {
      requestId: input.requestId,
      userId: input.userId,
      provider: input.provider,
      model: input.model,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      reasoningTokens,
      totalTokens: Math.max(canonical, providerTotal),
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
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      estimatedRequests: 0,
      cachedTokens: 0,
    }
    for (const record of this.byRequest.values()) {
      if (filter?.userId !== undefined && record.userId !== filter.userId) continue
      if (filter?.provider !== undefined && record.provider !== filter.provider) continue
      if (filter?.model !== undefined && record.model !== filter.model) continue
      totals.requests += 1
      totals.inputTokens += record.inputTokens
      totals.cacheReadTokens += record.cacheReadTokens
      totals.cacheWriteTokens += record.cacheWriteTokens
      totals.outputTokens += record.outputTokens
      totals.reasoningTokens += record.reasoningTokens
      totals.totalTokens += record.totalTokens
      if (record.source === 'estimated') {
        totals.estimatedRequests += 1
      }
    }
    totals.cachedTokens = totals.cacheReadTokens
    return totals
  }

  clear(): void {
    this.byRequest.clear()
  }
}

export const usageTracker = new TokenUsageTracker()
