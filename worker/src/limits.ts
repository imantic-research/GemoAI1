/**
 * Worker limits — classified (audit phase 6).
 *
 * A. Platform-required: the Cloudflare runtime limits (CPU time, memory,
 *    subrequest count) stay untouched; no limit here overrides them.
 * B. Security-required: SSRF host rules, URL length, auth-cache bound and
 *    upstream-body scrub size stay in place.
 * C. Application limits: the 429 retry policy and provider/probe timeouts are
 *    explicit product choices. The per-request accounting clamp was raised
 *    from 10 minutes to one full UTC day because the old value under-counted
 *    long streams in the display-only usage window.
 * D. Accidental restrictions: removed — see docs/architecture/WORKER_AUDIT.md.
 */

/** Time to wait for upstream response headers before failing honestly. */
export const UPSTREAM_CONNECT_TIMEOUT_MS = 90_000;

/**
 * Maximum silence between two upstream chunks once the stream started.
 * Matches the SPA watchdog hard stall (90s) so a long thinking phase that
 * sends no delta yet is not cut earlier at the edge than in the client.
 */
export const UPSTREAM_IDLE_TIMEOUT_MS = 90_000;

/** Firebase ID-token lookup request timeout. */
export const FIREBASE_LOOKUP_TIMEOUT_MS = 10_000;

/** Provider reachability probe timeout (models + auth probe). */
export const PROVIDER_TEST_TIMEOUT_MS = 20_000;

/** Browser Run upstream request timeout. */
export const BROWSER_RUN_TIMEOUT_MS = 30_000;

/**
 * Accounting clamp for one request's active seconds. A UTC-day window cannot
 * legitimately exceed one day, so this bound removes the old 10-minute
 * under-count without allowing unbounded counters.
 */
export const MAX_RECORDABLE_REQUEST_SECONDS = 24 * 60 * 60;

/** Browser Run URL guard (security). */
export const BROWSER_RUN_MAX_URL_LENGTH = 2_000;

/** Verified-session cache bounds (security + memory). */
export const AUTH_CACHE_TTL_MS = 50 * 60 * 1000;
export const AUTH_CACHE_MAX_ENTRIES = 2048;
