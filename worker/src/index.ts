/**
 * Gemo Cloud Worker — v3.1 router.
 *
 * Four live models on the Coarena Model API (coarena.ai/api/v1,
 * GEMO_API_KEY secret only): gpt-6-luna (default), gpt-6-1-terra,
 * gpt-6-1-sol and gpt-6-2-sol — real names, no wrapper branding.
 *
 * Responsibilities are split by module:
 *  - index.ts       entry, routing, CORS, security headers, SPA fallback
 *  - chat.ts        /v1/chat/completions proxy + SSE reframing + cancellation
 *                   + the 10M-token daily limit (D1, resets 00:00 UTC)
 *  - routes/*       account (me/quota/flags), guest credential (v3.9),
 *                   browser-run, admin flags,
 *                   web-search + web-open (unified search proxy, v2.13)
 *  - guestCredential.ts  signed guest device credential (v3.9; X-Gemo-Device)
 *  - frames.ts      wire frame model-name translation
 *  - http.ts        JSON/error/auth helpers (Firebase or per-IP guest mode)
 *  - auth.ts        Firebase ID-token verification + bounded cache
 *  - quota.ts       usage accounting + the cloud daily token limit
 *  - flags.ts       feature flags
 *  - browserRun.ts  Browser Run proxy
 *  - providerTest.ts provider reachability probe (shared Provider Core protocol)
 *  - upstream.ts    429 retry + output-cap stripping + Retry-After parsing
 *  - limits.ts      classified timeouts and bounds
 *  - abort.ts       timeout + parent-signal linking with cleanup
 *  - sse parsing is shared with the SPA: src/engine/sse.ts
 *
 * Model traffic has no self-imposed limit (the upstream provider is the
 * authority). The public auth-optional routes (/v1/web-search, /v1/web-open,
 * /v1/provider-test) are guarded by a per-IP/per-user fixed-window rate limit
 * in rateLimit.ts so anonymous callers cannot burn the Worker, and their
 * outbound fetches go through the DNS + redirect SSRF guard in ssrf.ts.
 */

import { AuthError } from './auth';
import { handleChatCompletions } from './chat';
import { corsHeaders, parseAllowedOrigins, preflightResponse, resolveCorsOrigin } from './cors';
import type { Env } from './env';
import { errorPayload, json, requireAuth } from './http';
import { modelsResponse } from './models';
import {
  WORKER_NAME,
  REQUEST_ID_HEADER,
  apiSecurityHeaders,
  logRequest,
  requestIdFor,
} from './observability';
import { handleProviderTest } from './providerTest';
import { checkRateLimit } from './rateLimit';
import { handleAdminFlags } from './routes/adminFlags';
import { handleFlags, handleMe, handleQuota } from './routes/account';
import { handleGuestCredential } from './routes/guest';
import { handleBrowserRunRoute } from './routes/browser';
import { handleHttpRequestRoute } from './routes/httpRequest';
import { handleWebOpenRoute, handleWebSearchRoute } from './routes/search';

export type { Env } from './env';

/** Routes that read or write D1 (`users`, `usage_daily`, `usage_windows`, `feature_flags`). */
const DB_BACKED_PATHS = new Set([
  '/v1/chat/completions',
  '/v1/me',
  '/v1/quota',
  '/v1/flags',
  '/v1/browser-run',
  '/v1/admin/flags',
]);

const rateLimitedResponse = (retryAfterSeconds: number): Response =>
  json(
    {
      error: {
        message: 'Too many requests on this public route. Wait a moment and retry.',
        type: 'rate_limited',
        code: 429,
      },
    },
    429,
    { 'Retry-After': String(Math.max(1, retryAfterSeconds)) },
  );

const handleRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!env.DB && DB_BACKED_PATHS.has(path)) {
    return errorPayload(
      'This deployment has no D1 database bound (DB), so quota, identity sync, flags and browser runs are unavailable. Bind a D1 database named DB and redeploy.',
      'storage_unavailable',
      503,
    );
  }

  try {
    // ---- Public Firebase bootstrap: the web API key lives in a Worker
    //      secret and is served at runtime — it is never committed to git. ----
    if (path === '/v1/firebase-config' && request.method === 'GET') {
      const apiKey = env.FIREBASE_API_KEY ?? '';
      return json({
        apiKey,
        projectId: env.FIREBASE_PROJECT_ID,
        // v3.0 — وضع الضيف الكامل: عندما لا يكون مفتاح Firebase مُعدّاً
        // يعلن السيرفر ذلك صراحة، فتدخل الواجهة «الوضع المحلي» (بلا حائط
        // تسجيل دخول) ويتولى requireAuth تعريف الضيف من الـIP. بمجرد
        // تعيين المفتاح يعود تسجيل الدخول الحقيقي تلقائياً.
        localGuestMode: !apiKey.trim(),
      });
    }

    // ---- Public models list (auth required: no metadata leaks) ----
    if (path === '/v1/models' && request.method === 'GET') {
      await requireAuth(request, env);
      return json(modelsResponse());
    }

    // ---- Chat proxy (three live Gemo models) ----
    if (path === '/v1/chat/completions' && request.method === 'POST') {
      return await handleChatCompletions(request, env, ctx);
    }

    if (path === '/v1/me' && request.method === 'POST') {
      return await handleMe(request, env);
    }

    if (path === '/v1/quota' && request.method === 'GET') {
      return await handleQuota(request, env);
    }

    if (path === '/v1/flags' && request.method === 'GET') {
      return await handleFlags(request, env);
    }

    // ---- Guest device credential (v3.9): issued once per device, signed with
    //      HMAC, rate-limited per network. Auth-optional by design (guest mode).
    if (path === '/v1/guest-credential' && request.method === 'POST') {
      return await handleGuestCredential(request, env);
    }

    // ---- Unified web search + guarded page reader (v2.13). Auth-optional,
    //      hard-capped and rate-limited per IP (or per user when signed in).
    if (path === '/v1/web-search' && request.method === 'GET') {
      const authHeader = request.headers.get('Authorization');
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, 'web-search', user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleWebSearchRoute(request);
    }

    if (path === '/v1/web-open' && request.method === 'GET') {
      const authHeader = request.headers.get('Authorization');
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, 'web-open', user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleWebOpenRoute(request);
    }

    if (path === '/v1/provider-test' && request.method === 'POST') {
      // Auth is optional: a missing header proceeds anonymously under the
      // per-IP limit, a present-but-invalid token stays a hard auth failure,
      // and a signed-in caller gets the per-user limit.
      const authHeader = request.headers.get('Authorization');
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, 'provider-test', user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleProviderTest(request);
    }

    if (path === '/v1/http-request' && request.method === 'POST') {
      // Server-side proxy for the http_request tool (no browser CORS limits).
      // Auth-optional like the other public routes, rate-limited per IP/user,
      // and every fetch hop is validated by the SSRF guard inside the route.
      const authHeader = request.headers.get('Authorization');
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, 'http-request', user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleHttpRequestRoute(request);
    }

    if (path === '/v1/admin/flags') {
      return await handleAdminFlags(request, env, url);
    }

    if (path.startsWith('/v1/')) {
      return errorPayload('Unknown API route', 'not_found', 404);
    }

    // Non-/v1 paths fall through to the SPA assets (run_worker_first covers /v1/*).
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', error.status);
    const message = error instanceof Error ? error.message : 'Internal error';
    return errorPayload(message, 'internal_error', 500);
  }

  return new Response('Not found', { status: 404 });
};

/**
 * The deployed build id comes from dist/version.json (written by the same
 * rspack build that stamps meta[name=application-version] into the SPA).
 * The static GEMO_VERSION env var is only a fallback: Cloudflare rebuilds the
 * repository on every push without changing package.json, so a fixed value
 * made the browser's update check see the old build as current forever.
 */
const resolveBuildVersion = async (request: Request, env: Env): Promise<string> => {
  if (env.ASSETS) {
    try {
      const versionUrl = new URL(request.url);
      versionUrl.pathname = '/version.json';
      versionUrl.search = '';
      const asset = await env.ASSETS.fetch(new Request(versionUrl.toString(), { method: 'GET' }));
      if (asset.ok) {
        const data = (await asset.json()) as { version?: unknown };
        if (typeof data.version === 'string' && data.version.length > 0) {
          return data.version;
        }
      }
    } catch {
      // Fall back to the env value below.
    }
  }
  return env.GEMO_VERSION ?? 'dev';
};

const finalizeResponse = (
  response: Response,
  origin: string | null,
  requestId: string,
  startedAt: number,
  path: string,
  method: string,
): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(apiSecurityHeaders())) headers.set(key, value);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  headers.set(REQUEST_ID_HEADER, requestId);
  if (path.startsWith('/v1/')) {
    const streamNoTransform = (response.headers.get('Cache-Control') ?? '').includes('no-transform');
    headers.set('Cache-Control', streamNoTransform ? 'no-store, no-transform' : 'no-store');
    if ((response.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
      headers.set('X-Accel-Buffering', 'no');
    }
  }
  logRequest({
    requestId,
    route: path,
    method,
    status: response.status,
    ms: Date.now() - startedAt,
  });
  return new Response(response.body, { status: response.status, headers });
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startedAt = Date.now();
    const requestId = requestIdFor(request);
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = resolveCorsOrigin(request, parseAllowedOrigins(env.ALLOWED_ORIGINS));

    if (request.method === 'OPTIONS') {
      return preflightResponse(origin);
    }

    // ---- Unauthenticated liveness + build identity ----
    if (path === '/healthz' || path === '/version') {
      const body =
        path === '/healthz'
          ? { ok: true }
          : {
              name: WORKER_NAME,
              version: await resolveBuildVersion(request, env),
              runtime: 'workers',
              environment: env.ENVIRONMENT ?? 'production',
            };
      const response = json(body, 200, { 'Cache-Control': 'no-store' });
      return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
    }

    let response: Response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      response = errorPayload(message, 'internal_error', 500);
    }
    if (response.status === 404 && !path.startsWith('/v1/') && env.ASSETS) {
      // Static build files must never fall back to the SPA shell: `/static/*`
      // carries an immutable cache header, so serving index.html for a missing
      // (or not-yet-propagated) hashed asset would poison the browser cache
      // with HTML under a .js URL and leave a blank page (kept from v2.10.1).
      if (path.startsWith('/static/')) {
        const asset = await env.ASSETS.fetch(request);
        const assetType = (asset.headers.get('Content-Type') ?? '').toLowerCase();
        if (asset.status !== 404 && !assetType.includes('text/html')) {
          return asset;
        }
        return new Response('Not found', {
          status: 404,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
      const asset = await env.ASSETS.fetch(request);
      const assetType = (asset.headers.get('Content-Type') ?? '').toLowerCase();
      if (asset.status !== 404 && !assetType.includes('text/html')) return asset;
      const shellUrl = new URL(request.url);
      shellUrl.pathname = '/index.html';
      shellUrl.search = '';
      const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), request));
      if (shell.status === 404) return asset;
      const shellHeaders = new Headers(shell.headers);
      shellHeaders.set('Cache-Control', 'no-cache');
      return new Response(shell.body, { status: shell.status, headers: shellHeaders });
    }
    // A 101 Switching Protocols response cannot be re-wrapped.
    if (response.status === 101) {
      return response;
    }
    return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
  },
};
