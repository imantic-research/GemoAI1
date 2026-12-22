/**
 * patientComplete — background provider calls (title, memory, compact summary).
 *
 * Background calls run in the single background lane (see backgroundWork.ts):
 * they wait for the main turn to end, never overlap each other, and abort
 * immediately when a new main turn starts. Each call carries the
 * `x-gemo-background` marker so the Worker keeps it off the main request's
 * provider quota.
 *
 * A transient 429/5xx gets a quiet retry (4s, then 8s, never shorter than the
 * upstream Retry-After). The whole task is bounded by a 45s timeout so a
 * stalled provider can never block the lane forever.
 */

import { ApiError } from './client.js'
import { completeText, type OpenAIChatRequest } from './openai.js'
import type { ProviderContext } from '../providers/types.js'
import { runBackgroundTask } from '../chat/backgroundWork.js'
import { markBackgroundSignal } from './requestPriority.js'

export const BACKGROUND_RETRY_DELAYS_MS = [4_000, 8_000]
export const BACKGROUND_RETRY_MAX_DELAY_MS = 8_000
export const BACKGROUND_TASK_TIMEOUT_MS = 45_000

/** 5xx is usually transient in the background — at least one quiet retry. */
const isTransientBackgroundError = (error: unknown): boolean => {
  if (!(error instanceof ApiError)) {
    return false
  }
  if (error.status === 429) {
    return true
  }
  return (error.status ?? 0) >= 500
}

const sleep = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * completeText in the background lane: waits for no active main turn, runs
 * one background call at a time, retries 429/5xx quietly (4s then 8s, at
 * least the upstream Retry-After), and honors cancellation at every step.
 */
export const completeTextPatient = async (
  context: ProviderContext,
  request: OpenAIChatRequest,
  signal: AbortSignal
): Promise<string> => {
  const parentSignal = signal
  const result = await runBackgroundTask(parentSignal, async () => {
    const controller = new AbortController()
    const onAbort = () => controller.abort(parentSignal.reason)
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason)
    } else {
      parentSignal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(
      () => controller.abort(new Error('background request timeout')),
      BACKGROUND_TASK_TIMEOUT_MS
    )
    // Marked so the transport adds `x-gemo-background: 1`.
    const signal = markBackgroundSignal(controller.signal)
    let attempt = 0
    try {
      for (;;) {
        try {
          return await completeText(context, request, signal)
        } catch (error) {
          const delayIndex = attempt
          if (
            delayIndex >= BACKGROUND_RETRY_DELAYS_MS.length ||
            !isTransientBackgroundError(error) ||
            signal.aborted
          ) {
            throw error
          }
          const retryAfterMs =
            error instanceof ApiError && typeof error.retryAfterMs === 'number'
              ? error.retryAfterMs
              : 0
          const delay = Math.max(
            BACKGROUND_RETRY_DELAYS_MS[delayIndex]!,
            Math.min(retryAfterMs, BACKGROUND_RETRY_MAX_DELAY_MS)
          )
          const survived = await sleep(delay, signal)
          if (!survived) {
            throw error
          }
          attempt += 1
        }
      }
    } finally {
      clearTimeout(timer)
      parentSignal.removeEventListener('abort', onAbort)
    }
  })
  if (result === null) {
    throw new ApiError('interrupted', 'Background request cancelled before it started.')
  }
  return result
}
