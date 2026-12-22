/**
 * Request priority marker.
 *
 * Background provider calls (title, memory, compact summary) pass their own
 * AbortSignal to `completeText`. The signal is marked here so the transport
 * can attach `x-gemo-background: 1` without changing the request body or the
 * call shape. The Worker uses that header to keep secondary calls off the
 * main request's provider quota.
 */
const backgroundSignals = new WeakSet<AbortSignal>()

export const markBackgroundSignal = (signal: AbortSignal): AbortSignal => {
  backgroundSignals.add(signal)
  return signal
}

export const isBackgroundSignal = (signal?: AbortSignal | null): boolean =>
  Boolean(signal && backgroundSignals.has(signal))
