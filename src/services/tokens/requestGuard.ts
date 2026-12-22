/**
 * RequestGuard — R8.
 *
 * Wires `ConcurrentUsageManager` into the send path.
 *
 * Before this module the concurrency manager existed and was tested, but no
 * request used it. Now every turn reserves its estimate for ONE user before the
 * provider call, and the reservation is settled or released when the turn ends:
 *  - a second turn in the same session reuses the reservation (retry, resume),
 *  - a cancelled or failed turn releases it and adds no usage,
 *  - a retry of the same request counts its usage once,
 *  - `quotaLimit` is optional: when the caller has no quota, only the per-user
 *    in-flight limit applies. No number is invented here.
 *
 * Pure module: no UI, no auth store. Callers pass the user id.
 */

import { concurrentUsage } from './concurrency.js'
import { estimateTextTokens } from '../tools/tokenEstimate.js'

export type BeginTurnInput = {
  sessionId: string
  userId: string
  /** the text that starts the turn; used for the reservation estimate */
  text: string
  /** per-user quota for the window; null/undefined = no quota at this layer */
  quotaLimit?: number | null
}

export type BeginTurnResult =
  | { ok: true; requestId: string; estimatedTokens: number; reused: boolean }
  | {
      ok: false
      reason: 'quota-exceeded' | 'duplicate-request' | 'per-user-concurrency-limit'
    }

/**
 * Local ESTIMATE through the single shared estimator (engine tokenEstimate).
 * The value reserves usage before send; it is never a model cap or billing data.
 */
export const estimateTurnTokens = (text: string): number => {
  const value = typeof text === 'string' ? text.trim() : ''
  return Math.max(1, estimateTextTokens(value))
}

type Reservation = { userId: string; requestId: string; estimatedTokens: number }

const active = new Map<string, Reservation>()
let sequence = 0

export const activeTurn = (sessionId: string): Reservation | null =>
  active.get(sessionId) ?? null

export const hasActiveTurn = (sessionId: string): boolean => active.has(sessionId)

export const beginTurn = (input: BeginTurnInput): BeginTurnResult => {
  const sessionId = input.sessionId
  const current = active.get(sessionId)
  if (current) {
    // Same session asking again: this is a retry/resume, not a new request.
    return {
      ok: true,
      requestId: current.requestId,
      estimatedTokens: current.estimatedTokens,
      reused: true,
    }
  }
  const estimatedTokens = estimateTurnTokens(input.text)
  sequence += 1
  const requestId = `turn_${sequence}_${sessionId}`
  const result = concurrentUsage.begin({
    userId: input.userId || 'local',
    requestId,
    estimatedTokens,
    quotaLimit: input.quotaLimit ?? null,
  })
  if (!result.ok) {
    return { ok: false, reason: result.reason }
  }
  active.set(sessionId, { userId: input.userId || 'local', requestId, estimatedTokens })
  return { ok: true, requestId, estimatedTokens, reused: false }
}

/** A finished turn keeps its usage, counted once. */
export const settleTurn = (
  sessionId: string,
  tokens: number,
  source: 'provider' | 'estimated' = 'provider'
): boolean => {
  const turn = active.get(sessionId)
  if (!turn) {
    return false
  }
  active.delete(sessionId)
  concurrentUsage.settle({ userId: turn.userId, requestId: turn.requestId, tokens, source })
  return true
}

/** A cancelled or failed turn adds no usage. */
export const releaseTurn = (sessionId: string): boolean => {
  const turn = active.get(sessionId)
  if (!turn) {
    return false
  }
  active.delete(sessionId)
  return concurrentUsage.release(turn.userId, turn.requestId)
}

export const userTurnUsage = (userId: string) =>
  concurrentUsage.usageOf(userId || 'local')

export const resetRequestGuard = (): void => {
  active.clear()
  concurrentUsage.reset()
}
