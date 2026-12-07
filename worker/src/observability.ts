// Gemo Worker — observability + API hardening headers (items 40, 96, 97).
//
// * Every request gets an id (the Cloudflare ray when present) that is echoed
//   to the client as `X-Request-Id`, so a user report can be matched to one log
//   line without guessing a time window.
// * One structured JSON line per API request: {requestId, route, method,
//   status, ms, uid?}. No prompt, no token, no body — those never belong in logs.
// * Security headers applied to every /v1 response. The SPA itself is served
//   by Workers Static Assets and gets the same headers from dist/_headers.

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Non-secret build identity, surfaced by /version for deploy verification. */
export const WORKER_NAME = 'gemo-ai';

export const requestIdFor = (request: Request): string => {
  const incoming = request.headers.get('x-request-id');
  if (incoming && /^[A-Za-z0-9._-]{8,128}$/.test(incoming)) return incoming;
  return request.headers.get('cf-ray') ?? crypto.randomUUID();
};

/** Headers that make an API response safe to hand to a browser. */
export const apiSecurityHeaders = (): Record<string, string> => ({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export interface AccessLogEntry {
  requestId: string;
  route: string;
  method: string;
  status: number;
  ms: number;
  uid?: string | null;
}

/**
 * Emit one structured line. Workers Logs indexes JSON fields, so `status` and
 * `ms` become filterable without a log parser.
 */
export const logRequest = (entry: AccessLogEntry): void => {
  const line = {
    event: 'http_request',
    requestId: entry.requestId,
    route: entry.route,
    method: entry.method,
    status: entry.status,
    ms: entry.ms,
    uid: entry.uid ?? null,
  };
  // eslint-disable-next-line no-console -- structured access log is the point
  console.log(JSON.stringify(line));
};
