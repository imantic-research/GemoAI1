/**
 * Abort helpers shared by Worker modules.
 *
 * `timeoutSignal` links an optional parent signal (client disconnect) with a
 * timeout and returns a cleanup function so timers never outlive a request.
 */
export type TimeoutSignal = {
  signal: AbortSignal;
  cleanup: () => void;
  timedOut: () => boolean;
};

export const timeoutSignal = (
  parent: AbortSignal | undefined,
  timeoutMs: number,
): TimeoutSignal => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const onAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener('abort', onAbort, { once: true });
  }

  timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`timeout after ${timeoutMs}ms`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      parent?.removeEventListener('abort', onAbort);
    },
    timedOut: () => timedOut,
  };
};
