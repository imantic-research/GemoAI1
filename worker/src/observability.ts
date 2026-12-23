export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Non-secret build identity, surfaced by /version for deploy verification.
 * v3.0 — يطابق اسم السكربت المنشور فعلياً (gemo-chat) حتى يكون تشخيص
 * النشر صادقاً: كل سجل استعلام وكل استجابة /version تحمل الهوية الصحيحة. */
export const WORKER_NAME = 'gemo-chat';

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
