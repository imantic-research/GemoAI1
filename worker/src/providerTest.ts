import {
  parseModelListPayload,
  providerAuthHeaders,
  providerEndpoint,
  resolveProviderProtocol,
} from '../../src/services/providers/core/protocol';
import { sanitizeUpstreamDetail } from './errors';
import { PROVIDER_TEST_TIMEOUT_MS } from './limits';
import {
  SsrfBlockedError,
  fetchPublicUrl,
  parsePublicUrl,
  type HostLookup,
} from './ssrf';

export type ProviderTestOptions = { lookupHost?: HostLookup };

export interface ProviderTestPayload {
  base_url?: string;
  api_key?: string;
  kind?: string;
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

/**
 * SSRF lexical guard: https-only public hosts, no IP literals, no credentials.
 * DNS + redirect checks happen in fetchPublicUrl before every request.
 */
export const parseProviderBaseUrl = (raw: string): URL | null =>
  parsePublicUrl((raw ?? '').trim().replace(/\/+$/, ''), {
    protocols: ['https:'],
    blockIpLiterals: true,
  });

const failure = (mode: 'verify' | 'models', status: number, message: string): ProviderTestResult => ({
  ok: false,
  mode,
  status,
  message,
});

/** Honest server-side failure text: timeout vs DNS/TLS/refused, never the key. */
const networkFailureMessage = (error: unknown): string => {
  if (error instanceof SsrfBlockedError) {
    return 'the provider URL was refused by the SSRF guard (private/reserved address or unsafe redirect)';
  }
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return 'the provider did not answer in time from the server (timeout between Gemo Cloud and the upstream)';
  }
  return 'the provider could not be reached from the server (network failure between Gemo Cloud and the upstream)';
};

/** GET {base}/models using Provider Core protocol + SSRF-safe fetch (DNS + redirects). */
const fetchModels = async (
  base: URL,
  apiKey: string,
  kind?: string,
  options: ProviderTestOptions = {},
): Promise<Response> => {
  const baseStr = base.toString();
  const protocol = resolveProviderProtocol({ kind, baseUrl: baseStr });
  const { response } = await fetchPublicUrl(providerEndpoint(baseStr, protocol, 'models'), {
    method: 'GET',
    headers: providerAuthHeaders(protocol, apiKey, baseStr),
    protocols: ['https:'],
    blockIpLiterals: true,
    // The API key must never follow a redirect to another origin.
    rejectCrossOriginRedirects: true,
    lookupHost: options.lookupHost,
    // AbortSignal.timeout stays armed while the response body is read too.
    signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
  });
  return response;
};

/** Auth-only probe for hosts without /models: any non-401/403 status means the key passed. */
const probeChatAuth = async (
  base: URL,
  apiKey: string,
  kind?: string,
  options: ProviderTestOptions = {},
): Promise<Response> => {
  const baseStr = base.toString();
  const protocol = resolveProviderProtocol({ kind, baseUrl: baseStr });
  const body =
    protocol === 'gemini-native'
      ? {
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          generationConfig: { maxOutputTokens: 1 },
        }
      : protocol === 'openai-responses'
        ? {
            model: '__verify_probe__',
            input: [{ role: 'user', content: 'hi' }],
            max_output_tokens: 1,
            stream: false,
          }
        : {
            // Anthropic Messages requires a real max_tokens; OpenAI-compatible takes the probe model id.
            model: protocol === 'anthropic-messages' ? 'claude-3-5-haiku-latest' : '__verify_probe__',
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 1,
            stream: false,
          };
  const { response } = await fetchPublicUrl(
    providerEndpoint(baseStr, protocol, 'chat', {
      model: protocol === 'gemini-native' ? 'gemini-2.5-flash' : undefined,
      stream: false,
    }),
    {
      method: 'POST',
      headers: { ...providerAuthHeaders(protocol, apiKey, baseStr), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      protocols: ['https:'],
      blockIpLiterals: true,
      rejectCrossOriginRedirects: true,
      lookupHost: options.lookupHost,
      signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS),
    },
  );
  return response;
};

export const handleProviderTest = async (
  request: Request,
  options: ProviderTestOptions = {},
): Promise<Response> => {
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

  // DNS-level SSRF checks run inside fetchPublicUrl before every request
  // (base host + each redirect hop); a private/reserved answer never reaches
  // the network and is reported as an SSRF-guard failure below.

  // ---- mode 'models': plain GET /models, return the parsed list ----
  if (mode === 'models') {
    try {
      const upstream = await fetchModels(base, apiKey, payload.kind, options);
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => null);
        return respond(failure('models', upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
      }
      const body = (await upstream.json().catch(() => null)) as unknown;
      const models = parseModelListPayload(body);
      return respond({ ok: true, mode, status: upstream.status, models });
    } catch (error) {
      return respond(failure('models', 0, networkFailureMessage(error)));
    }
  }

  // ---- mode 'verify': GET /models first; 404/405 endpoint → chat probe for auth ----
  try {
    const upstream = await fetchModels(base, apiKey, payload.kind, options);
    if (upstream.ok) {
      return respond({ ok: true, mode, status: upstream.status });
    }
    if (upstream.status !== 404 && upstream.status !== 405) {
      const text = await upstream.text().catch(() => null);
      return respond(failure('verify', upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
    }
    // /models missing on this host — decide auth with the chat probe
    const probe = await probeChatAuth(base, apiKey, payload.kind, options);
    if (probe.status === 401 || probe.status === 403) {
      const text = await probe.text().catch(() => null);
      return respond(failure('verify', probe.status, sanitizeUpstreamDetail(text) ?? `upstream ${probe.status}`));
    }
    // 400 model_not_found / 404 / 429 / 2xx … all prove the key itself authenticated
    return respond({ ok: true, mode, status: probe.status });
  } catch (error) {
    return respond(failure('verify', 0, networkFailureMessage(error)));
  }
};
