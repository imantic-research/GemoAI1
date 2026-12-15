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
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Request-Id, X-Gemo-Reasoning',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      }
    : { Vary: 'Origin' };

/** Consistent preflight answer: 204 only when the origin is allowed, 403 otherwise. */
export const preflightResponse = (origin: string | null): Response =>
  origin
    ? new Response(null, { status: 204, headers: corsHeaders(origin) })
    : new Response(null, { status: 403, headers: { Vary: 'Origin' } });
