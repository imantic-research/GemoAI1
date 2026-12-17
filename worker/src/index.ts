/**
 * Gemo Cloud Worker — v2.9.1 router.
 *
 * Single live model: Gemo-2.7 = deepseek-v4.1-flash-1017 via
 * https://discovery-api.intern-ai.org.cn/v1 (GEMO_API_KEY secret only).
 *
 * Responsibilities are split by module:
 *  - chat.ts        /v1/chat/completions proxy + SSE reframing
 *  - frames.ts      wire frame model-name translation
 *  - http.ts        JSON/error/auth helpers
 *  - quota.ts       usage accounting + 5-hour daily window (display only)
 *  - flags.ts       feature flags
 *  - browserRun.ts  Browser Run proxy
 *  - providerTest.ts provider reachability probe
 *  - upstream.ts    429 retry + output-cap stripping
 *  - sse parsing is shared with the SPA: src/engine/sse.ts
 *
 * No internal rate limiter (product decision, see audit F7), no legacy
 * provider chains or model tiers.
 */

import { AuthError } from './auth';
import {
  BROWSER_RUN_COST_TOKENS,
  browserRunConfigured,
  parseBrowserRunRequest,
  runBrowserAction,
} from './browserRun';
import { handleChatCompletions } from './chat';
import { corsHeaders, parseAllowedOrigins, preflightResponse, resolveCorsOrigin } from './cors';
import type { Env } from './env';
import { errorPayload, json, requireAuth } from './http';
import {
  deleteFlag,
  evaluateAllFlags,
  listFlagRows,
  upsertFlag,
  ensureFlagsTable,
  type FlagEvaluation,
  type FlagEvaluationContext,
  type FlagUpsert,
} from './flags';
import { modelsResponse } from './models';
import {
  WORKER_NAME,
  REQUEST_ID_HEADER,
  apiSecurityHeaders,
  logRequest,
  requestIdFor,
} from './observability';
import { handleProviderTest } from './providerTest';
import {
  getQuota,
  getWindow,
  recordUsage,
  secondsUntilUtcMidnight,
  touchUser,
  utcDayFor,
} from './quota';

export type { Env } from './env';

const adminTokenMatches = (provided: string | null, expected: string | undefined): boolean => {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
};

/** Flag evaluation degrades to an empty list on store failure — never blocks. */
const evaluateAllFlagsSafe = async (
  env: Env,
  ctx: FlagEvaluationContext,
): Promise<FlagEvaluation[]> => {
  try {
    return await evaluateAllFlags(env.DB, ctx);
  } catch {
    return [];
  }
};

const handleBrowserRun = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);

  const options = { accountId: env.CF_ACCOUNT_ID, apiToken: env.BROWSER_RUN_API_TOKEN };
  if (!browserRunConfigured(options)) {
    return errorPayload(
      'Browser Run is not configured on the Worker yet: set the CF_ACCOUNT_ID variable and the BROWSER_RUN_API_TOKEN secret (a Cloudflare API token with "Browser Run - Edit" permission), then retry.',
      'browser_run_unconfigured',
      501,
    );
  }

  let parsed: { action: 'screenshot' | 'markdown' | 'content'; url: string };
  try {
    parsed = await parseBrowserRunRequest(request);
  } catch (error) {
    return errorPayload(
      error instanceof Error ? error.message : 'Invalid Browser Run request',
      'bad_request',
      400,
    );
  }

  try {
    const result = await runBrowserAction(options, parsed.action, parsed.url);
    await recordUsage(env.DB, user.uid, BROWSER_RUN_COST_TOKENS, 0).catch(() => undefined);
    return json({
      action: parsed.action,
      url: parsed.url,
      data: result.data,
      binary: result.binary,
      content_type: result.contentType,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Browser Run failed';
    return errorPayload(message, 'browser_run_error', 502);
  }
};

/** Routes that read or write D1 (`users`, `usage_daily`, `usage_windows`, `feature_flags`). */
const DB_BACKED_PATHS = new Set([
  '/v1/chat/completions',
  '/v1/me',
  '/v1/quota',
  '/v1/flags',
  '/v1/browser-run',
  '/v1/admin/flags',
]);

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
      return json({
        apiKey: env.FIREBASE_API_KEY,
        projectId: env.FIREBASE_PROJECT_ID,
      });
    }

    // ---- Public models list (auth required: no metadata leaks) ----
    if (path === '/v1/models' && request.method === 'GET') {
      await requireAuth(request, env);
      return json(modelsResponse());
    }

    // ---- Chat proxy (single live model: Gemo-2.7) ----
    if (path === '/v1/chat/completions' && request.method === 'POST') {
      return await handleChatCompletions(request, env, ctx);
    }

    if (path === '/v1/me' && request.method === 'POST') {
      const user = await requireAuth(request, env);
      await touchUser(env.DB, user.uid, user.email, user.displayName);
      const quota = await getQuota(env.DB, user.uid);
      const window = await getWindow(env.DB, user.uid);
      return json({
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        quota,
        window,
        resetsInSeconds: secondsUntilUtcMidnight(),
      });
    }

    if (path === '/v1/quota' && request.method === 'GET') {
      const user = await requireAuth(request, env);
      const quota = await getQuota(env.DB, user.uid);
      const window = await getWindow(env.DB, user.uid);
      return json({
        quota,
        window,
        resetsInSeconds: secondsUntilUtcMidnight(),
        day: utcDayFor(),
      });
    }

    if (path === '/v1/flags' && request.method === 'GET') {
      const user = await requireAuth(request, env);
      const evaluations = await evaluateAllFlagsSafe(env, {
        uid: user.uid,
        email: user.email,
        country: request.cf?.country ?? null,
      });
      return json({ flags: evaluations });
    }

    if (path === '/v1/browser-run' && request.method === 'POST') {
      return await handleBrowserRun(request, env);
    }

    if (path === '/v1/provider-test' && request.method === 'POST') {
      // Auth is optional: a missing header proceeds anonymously, a present
      // but invalid token stays a hard auth failure.
      const authHeader = request.headers.get('Authorization');
      if (authHeader) {
        await requireAuth(request, env);
      }
      return await handleProviderTest(request);
    }

    if (path === '/v1/admin/flags') {
      if (!adminTokenMatches(url.searchParams.get('token') ?? request.headers.get('x-admin-token'), env.ADMIN_TOKEN)) {
        return errorPayload('admin token required', 'forbidden', 403);
      }
      await ensureFlagsTable(env.DB);
      if (request.method === 'GET') {
        return json({ flags: await listFlagRows(env.DB) });
      }
      if (request.method === 'POST') {
        const body = (await request.json().catch(() => null)) as FlagUpsert | null;
        if (!body?.id || typeof body.id !== 'string') {
          return errorPayload('flag id is required', 'bad_request', 400);
        }
        const row = await upsertFlag(env.DB, body);
        return json({ flag: row });
      }
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) return errorPayload('id query param is required', 'bad_request', 400);
        const removed = await deleteFlag(env.DB, id);
        return json({ removed });
      }
      return errorPayload('method not allowed', 'bad_request', 405);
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
          : { name: WORKER_NAME, version: env.GEMO_VERSION ?? 'dev', runtime: 'workers' };
      return finalizeResponse(json(body, 200), origin, requestId, startedAt, path, request.method);
    }

    let response: Response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal error';
      response = errorPayload(message, 'internal_error', 500);
    }
    if (response.status === 404 && !path.startsWith('/v1/') && env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
      const shellUrl = new URL(request.url);
      shellUrl.pathname = '/index.html';
      shellUrl.search = '';
      const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), request));
      return shell.status === 404 ? asset : shell;
    }
    // A 101 Switching Protocols response cannot be re-wrapped.
    if (response.status === 101) {
      return response;
    }
    return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
  },
};
