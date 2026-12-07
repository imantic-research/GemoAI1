// Gemo Worker — CORS-free provider test proxy (v1.48.6).
//
// ROOT FIX (user command «تصميم add provider في مشاكل Network Error. Please check
// your network status»): the Add Provider "Test" button used to call the provider
// DIRECTLY from the browser. Providers that do not send CORS headers (proven live
// 2026-12-06: api.anthropic.com answers 403 to every OPTIONS preflight) never let
// the request leave the browser, so every test ended in the generic
// "Network Error. Please check your network status" toast even though the provider
// was perfectly online and the key was fine.
//
// Contract:
//  - The signed-in client posts { base_url, api_key, mode } to /v1/provider-test;
//    the Worker performs the request SERVER-side (same-origin client → no CORS)
//    and reports the upstream result honestly.
//  - mode 'verify': GET {base}/models; when the endpoint itself is missing
//    (404/405) a minimal POST {base}/chat/completions probe decides auth only —
//    401/403 = key rejected, anything else = auth passed.
//  - mode 'models': GET {base}/models and return the raw model list so the client
//    refreshes discovery through the same CORS-free path.
//  - Anthropic hosts authenticate with x-api-key + anthropic-version; every other
//    OpenAI-compatible host uses Authorization: Bearer (the client preset cards
//    send both kinds through this same endpoint).
//  - The api_key is used for the single upstream call and NEVER stored, logged or
//    echoed back; upstream bodies are scrubbed of key-like material before echo.
//  - https-only, no IP literals, no localhost / .local / .internal, no userinfo —
//    the Worker must not become a tunnel to internal addresses.

import { sanitizeUpstreamDetail } from './errors';

export interface ProviderTestPayload {
  base_url?: string;
  api_key?: string;
  mode?: 'verify' | 'models';
}

export interface ProviderTestResult {
  ok: boolean;
  mode: 'verify' | 'models';
  /** Upstream HTTP status; 0 = the request never reached the upstream. */
  status: number;
  /** Key-scrubbed upstream excerpt / failure reason (never contains the key). */
  message?: string;
  /** Parsed model list (mode 'models' on success). */
  models?: unknown[];
}

const UPSTREAM_TIMEOUT_MS = 20_000;

/** Which auth style the upstream host expects. */
const isAnthropicHost = (url: URL): boolean => /(^|\.)anthropic\.com$/i.test(url.hostname);

/** SSRF guard: https-only public hosts. Returns null when the URL must be refused. */
export const parseProviderBaseUrl = (raw: string): URL | null => {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host || host.includes(':') || host.includes('[')) return null; // IPv6 / malformed
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null; // IPv4 literal — private or not, refuse
  return url;
};

const upstreamHeaders = (url: URL, apiKey: string): Record<string, string> =>
  isAnthropicHost(url)
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };

const failure = (mode: 'verify' | 'models', status: number, message: string): ProviderTestResult => ({
  ok: false,
  mode,
  status,
  message,
});

/** GET {base}/models with the correct auth style; returns the raw Response. */
const fetchModels = async (base: URL, apiKey: string): Promise<Response> =>
  fetch(`${base.toString()}/models`, {
    method: 'GET',
    headers: upstreamHeaders(base, apiKey),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

/** Auth-only probe for hosts without /models: any non-401/403 status means the key passed. */
const probeChatAuth = async (base: URL, apiKey: string): Promise<Response> =>
  fetch(`${base.toString()}/chat/completions`, {
    method: 'POST',
    headers: { ...upstreamHeaders(base, apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: '__verify_probe__',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 1,
      stream: false,
    }),
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

export const handleProviderTest = async (request: Request): Promise<Response> => {
  const payload = (await request.json().catch(() => null)) as ProviderTestPayload | null;
  if (!payload || typeof payload.base_url !== 'string' || typeof payload.api_key !== 'string') {
    return new Response(
      JSON.stringify({ ok: false, error: 'base_url and api_key are required' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }
  const base = parseProviderBaseUrl(payload.base_url);
  if (!base) {
    return new Response(
      JSON.stringify({
        ok: false,
        error:
          'base_url must be a public https:// OpenAI-compatible endpoint (IP literals, localhost, .local/.internal and embedded credentials are refused)',
      }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }
  const apiKey = payload.api_key.trim();
  if (!apiKey) {
    return new Response(
      JSON.stringify({ ok: false, error: 'api_key is required' }),
      { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }
  const mode: 'verify' | 'models' = payload.mode === 'models' ? 'models' : 'verify';

  const respond = (result: ProviderTestResult): Response =>
    new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 200, // the PROXY call succeeded; the upstream verdict rides in the body
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });

  // ---- mode 'models': plain GET /models, return the parsed list ----
  if (mode === 'models') {
    try {
      const upstream = await fetchModels(base, apiKey);
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => null);
        return respond(failure('models', upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
      }
      const body = (await upstream.json().catch(() => null)) as { data?: unknown } | null;
      const models = Array.isArray(body?.data) ? (body?.data as unknown[]) : [];
      return respond({ ok: true, mode, status: upstream.status, models });
    } catch {
      return respond(failure('models', 0, 'the provider could not be reached from the server (network failure between Gemo Cloud and the upstream)'));
    }
  }

  // ---- mode 'verify': GET /models first; 404/405 endpoint → chat probe for auth ----
  try {
    const upstream = await fetchModels(base, apiKey);
    if (upstream.ok) {
      return respond({ ok: true, mode, status: upstream.status });
    }
    if (upstream.status !== 404 && upstream.status !== 405) {
      const text = await upstream.text().catch(() => null);
      return respond(failure('verify', upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
    }
    // /models missing on this host — decide auth with the chat probe
    const probe = await probeChatAuth(base, apiKey);
    if (probe.status === 401 || probe.status === 403) {
      const text = await probe.text().catch(() => null);
      return respond(failure('verify', probe.status, sanitizeUpstreamDetail(text) ?? `upstream ${probe.status}`));
    }
    // 400 model_not_found / 404 / 429 / 2xx … all prove the key itself authenticated
    return respond({ ok: true, mode, status: probe.status });
  } catch {
    return respond(failure('verify', 0, 'the provider could not be reached from the server (network failure between Gemo Cloud and the upstream)'));
  }
};
