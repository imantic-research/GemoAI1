/**
 * Background work gate.
 *
 * Title generation, memory extraction and compact-summary prefetch are
 * fire-and-forget tasks. They share the provider channel with the main reply,
 * so:
 *  - a new main turn cancels any background work still in flight;
 *  - background tasks wait while a main turn is active;
 *  - all background tasks run one at a time (one lane), never as a burst of
 *    3-4 concurrent provider calls after a reply;
 *  - an aborted signal gives up immediately.
 *
 * This keeps the main request free of provider rate-limit contention and
 * protects its quota from secondary requests.
 */
let current = new AbortController()
let mainTurns = 0
let lane: Promise<void> = Promise.resolve()
const mainIdleWaiters: (() => void)[] = []

/** The signal that the next background task should listen to. */
export const currentBackgroundSignal = (): AbortSignal => current.signal

/** Start a new turn: cancel leftover background work and return a fresh signal. */
export const beginTurnBackground = (): AbortSignal => {
  current.abort()
  current = new AbortController()
  return current.signal
}

/** Cancel all background work and arm a fresh signal for the next turn. */
export const cancelBackgroundWork = (): void => {
  current.abort()
  current = new AbortController()
}

const wakeMainIdleWaiters = (): void => {
  if (mainTurns > 0) {
    return
  }
  const waiters = mainIdleWaiters.splice(0, mainIdleWaiters.length)
  for (const wake of waiters) {
    wake()
  }
}

/**
 * Mark a main (visible) turn as active and cancel leftover background work.
 * Call `end()` once when the turn settles, before starting new background work.
 */
export const beginMainTurn = (): { signal: AbortSignal; end: () => void } => {
  mainTurns += 1
  current.abort()
  current = new AbortController()
  const signal = current.signal
  let ended = false
  return {
    signal,
    end: () => {
      if (ended) {
        return
      }
      ended = true
      mainTurns = Math.max(0, mainTurns - 1)
      wakeMainIdleWaiters()
    },
  }
}

export const isMainTurnActive = (): boolean => mainTurns > 0

const waitForMainIdle = (signal: AbortSignal): Promise<boolean> => {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  if (mainTurns === 0) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort)
      const index = mainIdleWaiters.indexOf(wake)
      if (index >= 0) {
        mainIdleWaiters.splice(index, 1)
      }
    }
    const onAbort = (): void => {
      cleanup()
      resolve(false)
    }
    const wake = (): void => {
      cleanup()
      resolve(!signal.aborted)
    }
    mainIdleWaiters.push(wake)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Run one background task in the single background lane.
 * Returns null when the task was refused because its signal aborted while
 * waiting for the lane or for the main turn to end.
 */
export const runBackgroundTask = async <T>(
  signal: AbortSignal | undefined,
  task: () => Promise<T>
): Promise<T | null> => {
  const effectiveSignal = signal ?? current.signal
  if (effectiveSignal.aborted) {
    return null
  }
  const previous = lane
  let release!: () => void
  lane = new Promise<void>((resolve) => {
    release = resolve
  })
  try {
    await previous
    if (!(await waitForMainIdle(effectiveSignal))) {
      return null
    }
    if (effectiveSignal.aborted) {
      return null
    }
    return await task()
  } finally {
    release()
  }
}
