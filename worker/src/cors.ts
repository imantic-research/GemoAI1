// Gemo Worker — CORS (item 38/98).
//
// The old router answered every preflight with `Access-Control-Allow-Origin: *`
// while the real responses carried no CORS header at all: a cross-origin call
// passed preflight and then failed with an opaque browser error. This module
// makes the two halves agree and keeps the surface explicit:
//
//   ALLOWED_ORIGINS (optional Worker var)  comma-separated exact origins, e.g.
//                                          "https://gemo.example,https://app.example"
//   unset                                  same-origin only (the normal
//                                          single-origin deployment: the SPA is
//                                          served from this very Worker)
//
// Unknown origins get no CORS header at all (never `*`), and every response
// carries `Vary: Origin` so caches cannot mix the two answers.

export const parseAllowedOrigins = (raw: string | undefined | null): string[] =>
  (raw ?? '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const normalizedOrigin = (value: string | null): string | null => {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

/**
 * Resolve the CORS origin for a request.
 * Returns the echoable origin, or null when the caller is not allowed.
 * `null` is also returned for same-origin requests that send no Origin header —
 * browsers do not need the header there.
 */
export const resolveCorsOrigin = (
  request: Request,
  allowedOrigins: readonly string[],
): string | null => {
  const requested = normalizedOrigin(request.headers.get('Origin'));
  if (!requested) return null;
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(requested) ? requested : null;
  }
  const self = normalizedOrigin(request.url);
  return self && self === requested ? requested : null;
};

export const corsHeaders = (origin: string | null): Record<string, string> =>
  origin
    ? {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Request-Id',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      }
    : { Vary: 'Origin' };

/** Consistent preflight answer: 204 only when the origin is allowed, 403 otherwise. */
export const preflightResponse = (origin: string | null): Response =>
  origin
    ? new Response(null, { status: 204, headers: corsHeaders(origin) })
    : new Response(null, { status: 403, headers: { Vary: 'Origin' } });
