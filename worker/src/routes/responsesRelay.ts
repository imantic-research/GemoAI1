/**
 * worker/src/routes/responsesRelay.ts — BYOK Responses relay (v2.10).
 *
 * GPT-6-era Responses gateways (jarvisai.to) serve no CORS headers at all
 * (verified live: OPTIONS preflight → 403, no Access-Control-Allow-Origin on
 * any response), so a browser cannot talk to them directly — that is the
 * second root cause of "the provider does not work in my app" after the
 * wire protocol itself.
 *
 * This route is the same-origin pipe the SPA's Responses engine adapter uses
 * for bring-your-own-key providers: the client sends { base_url, api_key,
 * request }, the Worker POSTs {base}/responses with the user's own key and
 * pipes the upstream SSE stream back verbatim. The wire protocol lives in
 * the SPA (src/engine/provider/responses.ts); this route never inspects or
 * rewrites the stream.
 *
 * Abuse surface is deliberately minimal:
 *  - base_url must be https AND its host must be in RESPONSES_RELAY_HOSTS
 *    (an explicit allowlist — not a general-purpose proxy);
 *  - the shared JARVIS_API_KEY secret is never used here — only the caller's
 *    own key travels upstream;
 *  - auth follows the provider-test contract: a missing Authorization header
 *    proceeds anonymously, a present-but-invalid token is a hard failure.
 */

import { parseProviderBaseUrl } from '../providerTest';
import { sanitizeUpstreamDetail } from '../errors';
import { PROVIDER_TEST_TIMEOUT_MS } from '../limits';

/**
 * The hosts this relay may talk to. jarvisai.to is the only known
 * Responses-only gateway without CORS today; extending the list is a code
 * review decision, never automatic.
 */
export const RESPONSES_RELAY_HOSTS: ReadonlySet<string> = new Set(['jarvisai.to']);

interface RelayPayload {
  base_url?: unknown;
  api_key?: unknown;
  request?: unknown;
}

const jsonError = (message: string, status: number): Response =>
  new Response(JSON.stringify({ error: { message, type: 'bad_request' } }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

export const handleResponsesRelay = async (request: Request): Promise<Response> => {
  const payload = (await request.json().catch(() => null)) as RelayPayload | null;
  if (!payload || typeof payload.base_url !== 'string' || typeof payload.api_key !== 'string') {
    return jsonError('base_url, api_key and request are required', 400);
  }
  if (!payload.request || typeof payload.request !== 'object') {
    return jsonError('base_url, api_key and request are required', 400);
  }
  const base = parseProviderBaseUrl(payload.base_url);
  if (!base) {
    return jsonError(
      'base_url must be a public https:// endpoint (IP literals, localhost, .local/.internal and embedded credentials are refused)',
      400,
    );
  }
  if (!RESPONSES_RELAY_HOSTS.has(base.hostname.toLowerCase())) {
    return jsonError(
      'this relay is limited to allowlisted Responses providers; the base_url host is not on it',
      403,
    );
  }
  const apiKey = payload.api_key.trim();
  if (!apiKey) {
    return jsonError('api_key is required', 400);
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${base.toString().replace(/\/+$/, '')}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload.request),
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    return new Response(
      JSON.stringify({
        error: {
          message:
            'The provider could not be reached from the server (network failure between Gemo Cloud and the upstream).',
          type: 'provider_unreachable',
        },
      }),
      { status: 502, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }

  // Errors keep their upstream status and (sanitized) detail: the SPA's
  // adapter reads them exactly like a direct call would.
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => null);
    const detail = sanitizeUpstreamDetail(text);
    return new Response(
      JSON.stringify({
        error: {
          message: detail ?? `upstream ${upstream.status}`,
          type: 'provider_error',
          upstream_status: upstream.status,
        },
      }),
      {
        status: upstream.status,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      },
    );
  }

  const headers = new Headers();
  const contentType = upstream.headers.get('Content-Type') ?? 'text/event-stream; charset=utf-8';
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', 'no-store, no-transform');
  if (contentType.toLowerCase().includes('text/event-stream')) {
    headers.set('X-Accel-Buffering', 'no');
  }
  // The upstream body streams back untouched; a client disconnect cancels it
  // (request.signal is wired into the upstream fetch).
  return new Response(upstream.body, { status: upstream.status, headers });
};
