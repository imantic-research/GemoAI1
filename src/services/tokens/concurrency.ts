/**
 * ConcurrentUsageManager — R7.
 *
 * Keeps simultaneous requests honest:
 *  - every user has their own ledger; two users never share a budget,
 *  - a quota check counts both settled usage and in-flight reservations, so
 *    several parallel sends cannot slip past the same limit,
 *  - a retry of the same `requestId` is idempotent: it reserves nothing new,
 *    and its usage is counted once,
 *  - a cancelled request releases its reservation without adding usage.
 */

export type BeginInput = {
  userId: string
  requestId: string
  estimatedTokens: number
  /** per-user quota for the window; null/undefined = no quota enforced here */
  quotaLimit?: number | null
  now?: number
}

export type BeginResult =
  | { ok: true; reservedTokens: number; remaining: number | null }
  | {
      ok: false
      reason: 'duplicate-request' | 'quota-exceeded' | 'per-user-concurrency-limit'
      remaining: number | null
    }

export type SettleInput = {
  userId: string
  requestId: string
  tokens: number
  source?: 'provider' | 'estimated'
}

export type UserUsage = {
  requests: number
  tokens: number
  inFlight: number
  reservedTokens: number
}

const nonNegative = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

type UserLedger = {
  active: Map<string, number>
  settled: Map<string, number>
}

export class ConcurrentUsageManager {
  private readonly ledgers = new Map<string, UserLedger>()

  constructor(private readonly maxPerUser = 4) {}

  private ledger(userId: string): UserLedger {
    let ledger = this.ledgers.get(userId)
    if (!ledger) {
      ledger = { active: new Map(), settled: new Map() }
      this.ledgers.set(userId, ledger)
    }
    return ledger
  }

  /** Returns the user's settled tokens + in-flight reservations. */
  private committed(ledger: UserLedger): number {
    let total = 0
    for (const tokens of ledger.settled.values()) total += tokens
    for (const tokens of ledger.active.values()) total += tokens
    return total
  }

  begin(input: BeginInput): BeginResult {
    const ledger = this.ledger(input.userId)
    const estimated = nonNegative(input.estimatedTokens)
    const quotaLimit = typeof input.quotaLimit === 'number' && input.quotaLimit > 0 ? Math.floor(input.quotaLimit) : null
    const remainingBefore = quotaLimit === null ? null : Math.max(0, quotaLimit - this.committed(ledger))

    if (ledger.active.has(input.requestId)) {
      // A retry of a request that is still in flight: nothing new is reserved.
      return {
        ok: true,
        reservedTokens: ledger.active.get(input.requestId) ?? 0,
        remaining: remainingBefore,
      }
    }
    if (ledger.settled.has(input.requestId)) {
      return { ok: false, reason: 'duplicate-request', remaining: remainingBefore }
    }
    if (ledger.active.size >= this.maxPerUser) {
      return { ok: false, reason: 'per-user-concurrency-limit', remaining: remainingBefore }
    }
    if (quotaLimit !== null && remainingBefore !== null && estimated > remainingBefore) {
      return { ok: false, reason: 'quota-exceeded', remaining: remainingBefore }
    }
    ledger.active.set(input.requestId, estimated)
    return {
      ok: true,
      reservedTokens: estimated,
      remaining: quotaLimit === null ? null : Math.max(0, quotaLimit - this.committed(ledger)),
    }
  }

  /** Counts the request once. Returns false when it was already settled. */
  settle(input: SettleInput): boolean {
    const ledger = this.ledger(input.userId)
    ledger.active.delete(input.requestId)
    if (ledger.settled.has(input.requestId)) {
      return false
    }
    ledger.settled.set(input.requestId, nonNegative(input.tokens))
    return true
  }

  /** A failed/cancelled request adds no usage. */
  release(userId: string, requestId: string): boolean {
    const ledger = this.ledger(userId)
    return ledger.active.delete(requestId)
  }

  usageOf(userId: string): UserUsage {
    const ledger = this.ledger(userId)
    let tokens = 0
    for (const value of ledger.settled.values()) tokens += value
    let reservedTokens = 0
    for (const value of ledger.active.values()) reservedTokens += value
    return {
      requests: ledger.settled.size,
      tokens,
      inFlight: ledger.active.size,
      reservedTokens,
    }
  }

  remainingFor(userId: string, quotaLimit: number): number {
    return Math.max(0, Math.floor(quotaLimit) - this.committed(this.ledger(userId)))
  }

  reset(userId?: string): void {
    if (userId === undefined) {
      this.ledgers.clear()
      return
    }
    this.ledgers.delete(userId)
  }
}

export const concurrentUsage = new ConcurrentUsageManager()
