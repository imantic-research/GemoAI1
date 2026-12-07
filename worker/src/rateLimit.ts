// Gemo Worker — request rate limiting (item 39).
//
// The daily token quota bounds total spend, not burst rate: a scripted caller
// could fire hundreds of requests per second and sit at the same daily usage.
// This limiter adds a per-window request cap on top of the quota.
//
// Scope: one Map per Worker isolate (Cloudflare may run several isolates, so
// this is a best-effort burst guard, not a global counter). It is deliberately
// dependency-free so it can be unit-tested in Node.
//
// The cap is configurable through the `RATE_LIMIT_PER_MINUTE` Worker var
// (default 30 requests / 60s per identity).

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the oldest request leaves the window (Retry-After). */
  retryAfterSeconds: number;
  remaining: number;
  limit: number;
}

const WINDOW_MS = 60_000;
const DEFAULT_LIMIT = 30;
/** Hard cap on tracked identities so a hostile caller cannot grow the Map. */
const MAX_KEYS = 5_000;

const hits = new Map<string, number[]>();

export const resolveRateLimit = (raw: string | undefined | null): number => {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(1_000, Math.floor(parsed));
};

const pruneWindow = (timestamps: number[], now: number): number[] => {
  let index = 0;
  while (index < timestamps.length && now - timestamps[index]! >= WINDOW_MS) index += 1;
  return index === 0 ? timestamps : timestamps.slice(index);
};

/**
 * Record one request for `identity` and report whether it is allowed.
 * A rejected request is NOT recorded, so a client that backs off recovers
 * exactly one window after its last accepted request.
 */
export const checkRateLimit = (
  identity: string,
  limit: number,
  now = Date.now(),
): RateLimitResult => {
  const safeLimit = limit > 0 ? limit : DEFAULT_LIMIT;
  const current = pruneWindow(hits.get(identity) ?? [], now);

  if (current.length >= safeLimit) {
    const oldest = current[0] ?? now;
    hits.set(identity, current);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000)),
      remaining: 0,
      limit: safeLimit,
    };
  }

  current.push(now);
  hits.set(identity, current);
  if (hits.size > MAX_KEYS) {
    // Drop the oldest-inserted identity (Map keeps insertion order).
    const first = hits.keys().next();
    if (!first.done) hits.delete(first.value);
  }
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: safeLimit - current.length,
    limit: safeLimit,
  };
};

/** Test/ops helper: forget every tracked identity. */
export const resetRateLimits = (): void => {
  hits.clear();
};

/** Stable client identity: authenticated uid when known, else the edge IP. */
export const callerIdentity = (request: Request, uid?: string | null): string => {
  if (uid) return `uid:${uid}`;
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown';
  return `ip:${ip}`;
};
