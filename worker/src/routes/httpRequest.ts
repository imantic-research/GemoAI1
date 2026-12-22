/**
 * POST /v1/http-request — server-side proxy for the `http_request` tool.
 *
 * The tool used to fetch directly from the browser, so every endpoint that
 * does not send CORS headers came back as "Failed to fetch". The Worker fetch
 * has no browser CORS limits, so the request runs here instead, under the same
 * guards as the other public routes:
 *   - lexical + DNS + per-redirect SSRF validation (ssrf.ts),
 *   - GET/POST only, no caller-supplied headers or credentials,
 *   - bounded timeout, bounded response body, rate-limited per IP/user.
 *
 * Upstream HTTP responses (including 4xx/5xx) are returned as JSON with
 * status 200 so the tool can report the real status line to the model; guard
 * refusals and transport failures use normal error payloads.
 */

import { timeoutSignal } from '../abort';
import { errorPayload, json } from '../http';
import {
  SsrfBlockedError,
  fetchPublicUrl,
  parsePublicUrl,
  type HostLookup,
} from '../ssrf';

export type HttpRequestRouteOptions = { lookupHost?: HostLookup };

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 15_000;
const MAX_REQUEST_BODY_CHARS = 100_000;
const MAX_RESPONSE_CHARS = 8_000;

type HttpRequestPayload = {
  url?: unknown;
  method?: unknown;
  body?: unknown;
  timeout_ms?: unknown;
};

const readCapped = async (
  response: Response,
  cap: number,
): Promise<{ text: string; truncated: boolean }> => {
  const reader = response.body?.getReader();
  if (!reader) {
    const raw = await response.text();
    return { text: raw.slice(0, cap), truncated: raw.length > cap };
  }
  const decoder = new TextDecoder();
  let text = '';
  let truncated = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      text += decoder.decode(value, { stream: true });
      if (text.length > cap) {
        truncated = true;
        text = text.slice(0, cap);
        break;
      }
    }
  } finally {
    if (truncated) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
  return { text, truncated };
};

export const handleHttpRequestRoute = async (
  request: Request,
  options: HttpRequestRouteOptions = {},
): Promise<Response> => {
  const payload = (await request.json().catch(() => null)) as HttpRequestPayload | null;
  if (!payload || typeof payload !== 'object') {
    return errorPayload('Body must be JSON: {url, method?, body?, timeout_ms?}.', 'bad_request', 400);
  }
  const target = typeof payload.url === 'string' ? payload.url.trim() : '';
  if (!target) {
    return errorPayload('Missing "url" — pass an absolute public http(s) URL.', 'bad_request', 400);
  }
  const method = (typeof payload.method === 'string' ? payload.method : 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return errorPayload('Only GET and POST are supported.', 'bad_request', 400);
  }
  const body = typeof payload.body === 'string' ? payload.body : '';
  if (body.length > MAX_REQUEST_BODY_CHARS) {
    return errorPayload(
      `Request body is too large (limit ${MAX_REQUEST_BODY_CHARS / 1000}KB).`,
      'resource_exhausted',
      413,
    );
  }
  const requestedTimeout =
    typeof payload.timeout_ms === 'number' && Number.isFinite(payload.timeout_ms)
      ? payload.timeout_ms
      : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(1_000, Math.min(MAX_TIMEOUT_MS, Math.round(requestedTimeout)));

  // Lexical guard first so an obviously forbidden URL never opens a socket.
  const parsed = parsePublicUrl(target, { protocols: ['http:', 'https:'] });
  if (!parsed) {
    return errorPayload(
      'Only absolute public http(s) URLs are accepted (no localhost, private networks, credentials or non-http schemes).',
      'url_not_allowed',
      400,
    );
  }

  const timed = timeoutSignal(request.signal, timeoutMs);
  try {
    const headers: Record<string, string> = { Accept: 'application/json, text/*;q=0.8' };
    if (method === 'POST' && body.trim()) {
      headers['Content-Type'] = 'application/json';
    }
    const { response, url: finalUrl } = await fetchPublicUrl(parsed.toString(), {
      method,
      headers,
      body: method === 'POST' && body.trim() ? body : undefined,
      protocols: ['http:', 'https:'],
      lookupHost: options.lookupHost,
      signal: timed.signal,
    });
    const contentType = response.headers.get('Content-Type') ?? '';
    const { text, truncated } = await readCapped(response, MAX_RESPONSE_CHARS);
    return json({
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      contentType,
      url: finalUrl,
      body: text,
      truncated,
    });
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return errorPayload(`The URL was refused by the SSRF guard: ${error.message}`, 'url_not_allowed', 400);
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError' || timed.signal.aborted) {
      return errorPayload(`The request to ${parsed.hostname} timed out after ${timeoutMs}ms.`, 'url_timeout', 504);
    }
    return errorPayload(`Could not reach ${parsed.hostname} from the server (network error).`, 'url_not_accessible', 502);
  } finally {
    timed.cleanup();
  }
};
