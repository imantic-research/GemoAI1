import {
  providerAuthHeaders,
  providerEndpoint,
  resolveProviderProtocol,
} from '../../src/services/providers/core/protocol';
import { sanitizeUpstreamDetail } from './errors';
import { PROVIDER_TEST_TIMEOUT_MS } from './limits';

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

const failure = (mode: 'verify' | 'models', status: number, message: string): ProviderTestResult => ({
  ok: false,
  mode,
  status,
  message,
});

/** GET {base}/models using the shared Provider Core protocol + auth headers. */
const fetchModels = async (base: URL, apiKey: string): Promise<Response> => {
  const protocol = resolveProviderProtocol({ baseUrl: base.toString() });
  return fetch(providerEndpoint(base.toString(), protocol, 'models'), {
    method: 'GET',
    headers: providerAuthHeaders(protocol, apiKey),
    // AbortSignal.timeout stays armed while the response body is read too.
    signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
  });
};

/** Auth-only probe for hosts without /models: any non-401/403 status means the key passed. */
const probeChatAuth = async (base: URL, apiKey: string): Promise<Response> => {
  const protocol = resolveProviderProtocol({ baseUrl: base.toString() });
  if (protocol === 'anthropic-messages') {
    return fetch(providerEndpoint(base.toString(), protocol, 'chat'), {
      method: 'POST',
      headers: { ...providerAuthHeaders(protocol, apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Anthropic Messages requires a real max_tokens.
        model: 'claude-3-5-haiku-latest',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
    });
  }
  if (protocol === 'openai-responses') {
    // v2.10 — Responses-only gateways: a valid Responses body (they answer in
    // streaming mode only, so stream:true is mandatory even for a probe).
    return fetch(providerEndpoint(base.toString(), protocol, 'chat'), {
      method: 'POST',
      headers: { ...providerAuthHeaders(protocol, apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: '__verify_probe__',
        input: 'hi',
        stream: true,
      }),
      signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
    });
  }
  return fetch(providerEndpoint(base.toString(), protocol, 'chat'), {
    method: 'POST',
    headers: { ...providerAuthHeaders(protocol, apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: '__verify_probe__',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 1,
      stream: false,
    }),
    signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
  });
};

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
      // The PROXY call succeeded; the upstream verdict rides in the body.
      status: 200,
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
