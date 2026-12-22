/**
 * upstream.ts — provider request lifecycle (v2.9.1 + Phase 1 reliability).
 *
 * 1) Transient 429 ("Channel rate limit reached for model"): the Worker
 *    retries silently with exponential backoff + jitter and respects a
 *    clamped Retry-After header, so the client never sees a transient 429.
 * 2) Transient gateway failures (502/503/504) and network rejections are
 *    retried with the same bounded schedule. 500 (a provider fault) is not
 *    retried and is classified honestly by the caller.
 * 3) Shared provider cooldown: when any request receives a 429, concurrent
 *    requests in the same isolate wait for that cooldown instead of hammering
 *    the provider in parallel. Background requests skip the cooldown and fail
 *    fast with a synthetic 429 so they cannot consume the quota needed by a
 *    main reply.
 * 4) Output caps are stripped: the provider's own limits are the only limits.
 * 5) Honest retry accounting: bounded attempts, bounded total wait, and the
 *    final response/error is returned unchanged for the caller's classifier.
 */

export type UpstreamFetch = typeof fetch

/** Total attempts (first try + 3 retries) — measured channel cooldown is
 * 8–16s after a successful request and no Retry-After is sent, so the
 * [1s, 3s, 6s] schedule ≈ 11s absorbs bursts below the client's first-byte
 * timeout (25s). */
export const UPSTREAM_MAX_ATTEMPTS = 4
/** Maximum wait taken from an upstream Retry-After header (seconds). */
export const UPSTREAM_RETRY_AFTER_CAP_S = 8
/** Maximum total retry wait budget (milliseconds). */
export const UPSTREAM_RETRY_BUDGET_MS = 16_000

const BASE_DELAYS_MS = [1_000, 3_000, 6_000]

/**
 * Delay before the next attempt (`attempt` is 1-based for failed attempts):
 * short exponential (1s, 3s, 6s) with ±20% jitter, honoring a clamped
 * Retry-After header when it is larger than our schedule. Pure function.
 */
export const retryDelayMs = (attempt: number, retryAfterSeconds?: number | null): number => {
  const base = BASE_DELAYS_MS[Math.min(Math.max(attempt, 1), BASE_DELAYS_MS.length) - 1] ?? 6_000
  const jitter = base * (Math.random() * 0.4 - 0.2)
  const ours = Math.max(250, Math.round(base + jitter))
  const headerHint =
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
      ? Math.min(Math.ceil(retryAfterSeconds * 1000), UPSTREAM_RETRY_AFTER_CAP_S * 1000)
      : 0
  return Math.max(ours, headerHint)
}

/**
 * Does this upstream status deserve a retry?
 * 429 is the measured transient channel limit; 502/503/504 are transient
 * gateway/edge failures. 500 is a provider fault and is never retried.
 */
export const isRetryableUpstreamStatus = (status: number): boolean =>
  status === 429 || status === 502 || status === 503 || status === 504

export const readRetryAfterSeconds = (response: Response): number | null => {
  const raw = response.headers.get('retry-after')
  if (!raw) {
    return null
  }
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds
  }
  const asDate = Date.parse(raw)
  if (Number.isFinite(asDate)) {
    return Math.max(1, (asDate - Date.now()) / 1000)
  }
  return null
}

/* ------------------------------------------------------------------------- */
/* Shared provider cooldown (per isolate)                                    */
/* ------------------------------------------------------------------------- */

let providerCooldownUntil = 0

/** Record that the provider asked for a pause until the given epoch ms. */
export const noteProviderCooldown = (untilMs: number): void => {
  if (Number.isFinite(untilMs) && untilMs > providerCooldownUntil) {
    providerCooldownUntil = untilMs
  }
}

/** Remaining cooldown in ms (0 when no cooldown is active). */
export const providerCooldownRemainingMs = (now: number = Date.now()): number =>
  Math.max(0, providerCooldownUntil - now)

/** Test helper: clear the shared cooldown state. */
export const resetProviderCooldown = (): void => {
  providerCooldownUntil = 0
}

const syntheticCooldownResponse = (remainingMs: number): Response =>
  new Response(
    JSON.stringify({
      error: {
        message: 'Channel cooldown active after an upstream 429; request deferred.',
      },
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(Math.max(1, Math.ceil(remainingMs / 1000))),
      },
    },
  )

export type UpstreamOutcome = {
  response: Response
  /** Number of upstream attempts actually made (first attempt = 1). */
  attempts: number
  /** Total wait between attempts (ms) — 0 when the first attempt succeeded. */
  waitedMs: number
}

export type UpstreamRetryOptions = {
  /** Injectable fetch (pure tests without network). */
  fetcher?: UpstreamFetch
  /** Injectable sleep (tests). */
  sleep?: (ms: number) => Promise<void>
  /** Total attempts including the first (default UPSTREAM_MAX_ATTEMPTS). */
  maxAttempts?: number
  /** Wait for and record the shared 429 cooldown across concurrent requests. */
  coordinateCooldown?: boolean
  /** Return a synthetic 429 while the shared cooldown is active (no upstream call). */
  skipDuringCooldown?: boolean
  /** Injectable clock for cooldown tests. */
  now?: () => number
}

/** Default sleep that rejects immediately when the request signal aborts. */
const abortableSleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const onAbort = () => {
      if (timer) clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/**
 * Fetch from the provider with silent retries. The fetch/sleep/clock are
 * injectable. Network failures retry with the same bounded schedule and are
 * thrown as-is when exhausted (the caller returns an honest 502). Abort stops
 * the backoff and the loop immediately.
 */
export const fetchUpstreamWithRetry = async (
  url: string,
  init: RequestInit,
  options: UpstreamRetryOptions = {}
): Promise<UpstreamOutcome> => {
  const doFetch = options.fetcher ?? fetch
  const signal = init.signal ?? undefined
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, signal))
  const maxAttempts = Math.max(
    1,
    Math.min(options.maxAttempts ?? UPSTREAM_MAX_ATTEMPTS, UPSTREAM_MAX_ATTEMPTS)
  )
  let waitedMs = 0
  let attempts = 0
  let last: Response | null = null
  let lastError: unknown = null

  const waitCooldown = async (): Promise<Response | null> => {
    if (!options.coordinateCooldown && !options.skipDuringCooldown) {
      return null
    }
    const remaining = providerCooldownRemainingMs(now())
    if (remaining <= 0) {
      return null
    }
    if (options.skipDuringCooldown) {
      return syntheticCooldownResponse(remaining)
    }
    const budgetLeft = Math.max(0, UPSTREAM_RETRY_BUDGET_MS - waitedMs)
    const wait = Math.min(remaining, budgetLeft)
    if (wait > 0) {
      waitedMs += wait
      await sleep(wait)
      if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    }
    return null
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    const cooldownResponse = await waitCooldown()
    if (cooldownResponse) {
      return { response: cooldownResponse, attempts, waitedMs }
    }
    attempts = attempt
    let response: Response
    try {
      response = await doFetch(url, init)
    } catch (error) {
      lastError = error
      if (signal?.aborted) throw signal.reason ?? error
      if (attempt === maxAttempts || waitedMs >= UPSTREAM_RETRY_BUDGET_MS) throw error
      const delay = retryDelayMs(attempt)
      waitedMs += delay
      await sleep(delay)
      continue
    }
    if (!isRetryableUpstreamStatus(response.status)) {
      return { response, attempts, waitedMs }
    }
    // Consume the body so the connection closes before any wait.
    try {
      await response.arrayBuffer()
    } catch {
      /* Body may be unreadable; closing is what matters. */
    }
    last = response
    lastError = null
    const retryAfterSeconds = response.status === 429 ? readRetryAfterSeconds(response) : null
    const delay = retryDelayMs(attempt, retryAfterSeconds)
    if (options.coordinateCooldown && response.status === 429) {
      const cooldownMs = retryAfterSeconds
        ? Math.min(
            Math.max(Math.ceil(retryAfterSeconds * 1000), 1_000),
            UPSTREAM_RETRY_AFTER_CAP_S * 1000
          )
        : delay
      noteProviderCooldown(now() + cooldownMs)
    }
    if (attempt === maxAttempts || waitedMs >= UPSTREAM_RETRY_BUDGET_MS) {
      break
    }
    waitedMs += delay
    await sleep(delay)
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
  }
  if (last) {
    return { response: last, attempts, waitedMs }
  }
  throw lastError ?? new Error('The upstream request failed.')
}

/**
 * Strip every output-cap field from the client body — "no limits":
 * the provider's own limits are the only limits. Pure function.
 */
export const stripOutputCaps = <T extends Record<string, unknown>>(body: T): T => {
  const next: Record<string, unknown> = { ...body }
  delete next.max_tokens
  delete next.max_completion_tokens
  delete next.max_output_tokens
  return next as T
}
