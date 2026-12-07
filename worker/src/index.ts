// Gemo AI Worker — single-origin deployment.
//
// 1. Serves the built SPA from [assets] (same origin → no CORS surface).
// 2. /v1/chat/completions — OpenAI-compatible proxy to the upstream pool.
//    Authenticated with the caller's Firebase ID token; per-user daily token
//    quota (1,000,000) enforced via D1; public model ids (Super Gemo / Gemo
//    Free / Gemo Lite) are rewritten to upstream ids so users never see
//    provider internals. v1.48.7: Super Gemo + Gemo Free run on OpenRouter
//    free-model chains (key in the OPENROUTER_API_KEY secret); Gemo Lite runs
//    on the in-house Workers AI binding; MiMo remains the degradation path.
// 3. /v1/quota — live daily usage for the signed-in user.
// 4. /v1/composio/* — server-side Composio integration (toolkits, connect
//    links, connections, tools, execution) keyed by Firebase UID. The Composio
//    API key lives only in a Worker secret, never in frontend code.

import { extractBearerToken, verifyFirebaseIdToken, AuthError } from './auth';
import {
  classifyUpstreamFailure,
  providerErrorResponse,
  type ProviderFailure,
} from './errors';
import {
  deleteFlag,
  evaluateAllFlags,
  evaluateFlag,
  getFlagRow,
  listFlagRows,
  upsertFlag,
  ensureFlagsTable,
  type FlagEvaluation,
  type FlagEvaluationContext,
  type FlagUpsert,
} from './flags';
import {
  BROWSER_RUN_COST_TOKENS,
  browserRunConfigured,
  parseBrowserRunRequest,
  runBrowserAction,
} from './browserRun';
import {
  QuotaExceededError,
  ensureWithinQuota,
  getQuota,
  recordUsage,
  touchUser,
  estimatePromptTokens,
  secondsUntilUtcMidnight,
  utcDayFor,
} from './quota';
import {
  resolveUpstreamModel,
  modelsResponse,
  isWorkersAiModel,
  isOpenRouterModel,
  openRouterChainOf,
  publicIdForUpstream,
  MIMO_FALLBACK,
} from './models';
import { handleProviderTest } from './providerTest';
import {
  listToolkits,
  searchToolkits,
  listConnections,
  createConnectLink,
  disconnect,
  listAgentTools,
  searchSessionTools,
  connectionDiagnostics,
  executeTool,
  ComposioError,
} from './composio';
import { resolveIntegrationStates } from './state';
import { corsHeaders, parseAllowedOrigins, preflightResponse, resolveCorsOrigin } from './cors';
import { callerIdentity, checkRateLimit, resolveRateLimit } from './rateLimit';
import {
  REQUEST_ID_HEADER,
  WORKER_NAME,
  apiSecurityHeaders,
  logRequest,
  requestIdFor,
} from './observability';

export interface Env {
  DB: D1Database;
  /** v1.42.0 — Cloudflare Workers AI binding: Gemo Cloud image generation and the
   * Gemo Lite tier run in-house (@cf/*), no external key.
   * v1.52.1 — OPTIONAL: Freebuff Sites does not provide a Workers AI binding, so a
   * deployment without `ai` in its Wrangler config must still build and serve. Every
   * call site checks the binding first and answers with an honest 503 instead of
   * throwing on undefined. */
  AI?: WorkersAiBinding;
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  MIMO_BASE_URL: string;
  MIMO_API_KEY: string;
  /** v1.48.7 — OpenRouter key (user's temporary upstream for Gemo Free / Super Gemo).
   * Lives ONLY in a Worker secret; never logged, never echoed, never in the SPA. */
  OPENROUTER_API_KEY?: string;
  COMPOSIO_API_KEY: string;
  DAILY_TOKEN_LIMIT: string;
  /** v1.48.5 — Feature-flag tier override (e.g. 20M payment tier) is evaluated
   * per user from the feature_flags D1 table; DAILY_TOKEN_LIMIT stays the base. */
  /** v1.48.5 — Cloudflare Browser Run proxy (REST API): account id + a dedicated
   * API token secret with "Browser Run - Edit" permission. Unset → honest 501. */
  CF_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  /** v1.48.5 — Feature-flag admin endpoints (/v1/admin/flags) guard token. */
  ADMIN_TOKEN?: string;
  /** Comma-separated extra origins allowed to call /v1 (unset = same-origin). */
  ALLOWED_ORIGINS?: string;
  /** Burst cap per identity per 60s (default 30). */
  RATE_LIMIT_PER_MINUTE?: string;
  /** Reported by /version so a deploy can be identified without guesswork. */
  GEMO_VERSION?: string;
  /** v1.52.1 — static assets binding. On Cloudflare Workers the platform serves
   * assets before the Worker (`run_worker_first`), so this is never hit there; on
   * Freebuff Sites every request reaches the Worker, so non-API paths are
   * forwarded to the assets binding instead of returning 404. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

/** Minimal structural type for the Workers AI binding (no external types dep) */
interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

const DAILY_LIMIT_FALLBACK = 1_000_000;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

const errorPayload = (message: string, code: string, status: number): Response =>
  json(
    {
      error: { message, type: code, code: status },
    },
    status,
  );

const requireAuth = async (request: Request, env: Env) =>
  verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearerToken(request));

/** Honest answer when a feature needs the optional Workers AI binding (v1.52.1). */
const missingAiResponse = (feature: string): Response =>
  errorPayload(
    `${feature} runs on Cloudflare Workers AI, which is not bound in this deployment. Bind the AI binding in the Worker configuration, or use an image/chat provider configured in Settings → Providers.`,
    'model_unavailable',
    503,
  );

/**
 * v1.48.5 — Resolve the caller's effective daily token limit: the DAILY_TOKEN_LIMIT
 * var is the base; the `token_limit_tier` feature flag (Flagship-style, D1-backed)
 * can override it per user (payment tiers, gradual rollout, kill switch).
 * Failure of the flag store degrades to the base limit — quota must never open up
 * because infrastructure hiccuped.
 */
const resolveUserTokenLimit = async (
  env: Env,
  ctx: FlagEvaluationContext,
): Promise<number> => {
  const base = Number(env.DAILY_TOKEN_LIMIT) || DAILY_LIMIT_FALLBACK;
  try {
    const row = await getFlagRow(env.DB, 'token_limit_tier');
    if (!row) return base;
    const evaluation = evaluateFlag(row, ctx);
    const override = typeof evaluation.value === 'number'
      ? evaluation.value
      : Number(evaluation.value);
    if (Number.isFinite(override) && override > 0) {
      // A variant can only ever RAISE the limit for its holder; the kill-switch
      // path (enabled = false) yields the default value (base) — instant rollback.
      return Math.max(base, Math.floor(override));
    }
    return base;
  } catch {
    return base;
  }
};

/** v1.48.5 — constant-time comparison for the admin token guard. */
const adminTokenMatches = (provided: string | null, expected: string | undefined): boolean => {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
};

// ---------------------------------------------------------------------------
// SSE usage extraction — forwards bytes untouched while scanning for the final
// `usage` object so the quota is authoritative, not estimated.
// ---------------------------------------------------------------------------

const extractUsageFromLine = (line: string): { prompt: number; completion: number } | null => {
  const marker = '"usage"';
  const index = line.lastIndexOf(marker);
  if (index === -1) return null;
  let depth = 0;
  let start = -1;
  let end = -1;
  for (let i = index + marker.length; i < line.length; i += 1) {
    const char = line[i];
    if (char === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        end = i + 1;
        break;
      }
    }
  }
  if (start === -1 || end === -1) return null;
  try {
    const usage = JSON.parse(line.slice(start, end)) as {
      prompt_tokens?: number;
      completion_tokens?: number;
    };
    if (typeof usage.prompt_tokens === 'number' || typeof usage.completion_tokens === 'number') {
      return {
        prompt: usage.prompt_tokens ?? 0,
        completion: usage.completion_tokens ?? 0,
      };
    }
  } catch {
    /* partial JSON — ignore, next line may carry the full object */
  }
  return null;
};

interface UsageScanResult {
  streamed: boolean;
  usage: { prompt: number; completion: number } | null;
}

const proxyChatStream = (
  upstream: Response,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Response => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  // Scan upstream in the background and forward bytes as they arrive. The
  // scan must never be awaited before returning the Response — the client
  // only starts reading after the Response is handed out.
  const scanner = (async (): Promise<UsageScanResult> => {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let line = '';
    let usage: { prompt: number; completion: number } | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    try {
      const reader = upstream.body!.getReader();
      // v1.56.0: keep the SSE wire warm while a reasoning model is silent —
      // prevents the browser idle watchdog from declaring a healthy stream dead.
      pingTimer = setInterval(() => {
        writer.write(encoder.encode(': ping\n\n')).catch(() => undefined);
      }, 12_000);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
        line += decoder.decode(value, { stream: true });
        const parts = line.split(/\r?\n/);
        line = parts.pop() ?? '';
        for (const part of parts) {
          const trimmed = part.trim();
          if (trimmed.startsWith('data:')) {
            const found = extractUsageFromLine(trimmed);
            if (found) usage = found;
          }
        }
      }
    } catch {
      /* upstream aborted — quota for what already streamed is still recorded */
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer);
      }
      try {
        await writer.close();
      } catch {
        /* client aborted */
      }
    }
    return { streamed: true, usage };
  })()
    .then((result) => onComplete(result.usage))
    .catch(() => undefined);
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: upstream.headers,
  });
};

// ---------------------------------------------------------------------------
// v1.48.0 — Gemo Lite on Cloudflare Workers AI (Gemo Cloud built-in).
// The public id gemo-lite resolves (models.ts MODEL_RENAMES) to the upstream
// @cf/mistralai/mistral-small-3.1-24b-instruct — an "@cf/" upstream id routes
// here instead of the MiMo pool. Both shapes are normalized to the exact
// OpenAI-compatible wire format the SPA already speaks:
//   - non-stream: choices[0].message.content + usage;
//   - stream: chat.completion.chunk SSE frames + usage on the last frame + [DONE].
// Workers AI streaming emits `data: {"response": "..."}` lines (final line may
// carry `usage`); some CF chat models already emit OpenAI-shaped frames — those
// are forwarded untouched. Usage is recorded against the same daily quota.
// ---------------------------------------------------------------------------

const WORKERS_AI_PUBLIC_ID = 'gemo-lite';
const WORKERS_AI_MAX_OUTPUT_TOKENS = 8_192;

interface WorkersAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

interface WorkersAiRunResult {
  response?: unknown;
  usage?: WorkersAiUsage;
}

const buildWorkersAiInput = (payload: {
  messages?: unknown;
  max_tokens?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stream?: unknown;
}): Record<string, unknown> => {
  const input: Record<string, unknown> = { messages: payload.messages };
  if (typeof payload.max_tokens === 'number' && payload.max_tokens > 0) {
    input.max_tokens = Math.min(Math.floor(payload.max_tokens), WORKERS_AI_MAX_OUTPUT_TOKENS);
  }
  if (typeof payload.temperature === 'number') {
    input.temperature = payload.temperature;
  }
  if (typeof payload.top_p === 'number') {
    input.top_p = payload.top_p;
  }
  return input;
};

const chatChunkFrame = (
  delta: Record<string, unknown>,
  finishReason: string | null,
  usage?: WorkersAiUsage,
): string => {
  const chunk: Record<string, unknown> = {
    id: 'chatcmpl-gemo-lite',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: WORKERS_AI_PUBLIC_ID,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) {
    chunk.usage = {
      prompt_tokens: usage.prompt_tokens ?? 0,
      completion_tokens: usage.completion_tokens ?? 0,
      total_tokens: (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
    };
  }
  return `data: ${JSON.stringify(chunk)}\n\n`;
};

/**
 * Streams the Workers AI response converted to OpenAI SSE. Returns the
 * collected usage through the completion callback (quota stays authoritative).
 */
const streamWorkersAi = (
  upstream: ReadableStream<Uint8Array>,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Response => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let usage: WorkersAiUsage | null = null;

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  const scanner = (async (): Promise<void> => {
    let buffer = '';
    try {
      const reader = upstream.getReader();
      // v1.56.0: keep the SSE wire warm while a reasoning model is silent —
      // prevents the browser idle watchdog from declaring a healthy stream dead.
      const pingTimer = setInterval(() => {
        writer.write(encoder.encode(': ping\n\n')).catch(() => undefined);
      }, 12_000);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() ?? '';
        for (const line of parts) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let parsed: Record<string, unknown> | null = null;
          try {
            parsed = JSON.parse(data) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (parsed && parsed.usage && typeof parsed.usage === 'object') {
            usage = parsed.usage as WorkersAiUsage;
          }
          // Already-OpenAI frames (choices[].delta.content) are forwarded as-is.
          const choices = parsed?.choices;
          if (Array.isArray(choices) && choices.length > 0) {
            await writer.write(encoder.encode(`data: ${JSON.stringify(parsed)}\n\n`));
            continue;
          }
          const response = parsed?.response;
          if (typeof response === 'string' && response.length > 0) {
            await writer.write(encoder.encode(chatChunkFrame({ content: response }, null)));
          }
        }
      }
    } catch {
      /* upstream aborted — what already streamed is kept */
    } finally {
      try {
        const finalUsage = usage ?? undefined;
        await writer.write(
          encoder.encode(
            chatChunkFrame({}, 'stop', finalUsage)
          ),
        );
        clearInterval(pingTimer);
        await writer.write(encoder.encode('data: [DONE]\n\n'));
        await writer.close();
      } catch {
        /* client aborted */
      }
      await onComplete(
        usage
          ? { prompt: usage.prompt_tokens ?? 0, completion: usage.completion_tokens ?? 0 }
          : null,
      ).catch(() => undefined);
    }
  })();
  ctx.waitUntil(scanner);

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
};

const handleWorkersAiChat = async (
  payload: { stream?: unknown } & Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  estimated: number,
  record: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Promise<Response> => {
  // v1.52.1 — optional binding: no AI in this deployment (Freebuff Sites) → 503.
  if (!env.AI) return missingAiResponse('The Gemo Lite tier');
  const cfModel = resolveUpstreamModel(WORKERS_AI_PUBLIC_ID);
  const input = buildWorkersAiInput(payload);

  // Streaming: Workers AI emits its own SSE — normalized to OpenAI frames.
  if (payload.stream === true) {
    input.stream = true;
    let upstream: ReadableStream<Uint8Array>;
    try {
      const result = (await env.AI.run(cfModel, input)) as unknown;
      if (!(result instanceof ReadableStream)) {
        return errorPayload('Workers AI stream failed: no stream returned', 'model_error', 502);
      }
      upstream = result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Workers AI request failed';
      return errorPayload(`Model error: ${message}`, 'model_error', 502);
    }
    return streamWorkersAi(upstream, ctx, record);
  }

  // Non-streaming: single run, normalized to the OpenAI completion body.
  let result: WorkersAiRunResult;
  try {
    result = (await env.AI.run(cfModel, input)) as WorkersAiRunResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Workers AI request failed';
    return errorPayload(`Model error: ${message}`, 'model_error', 502);
  }
  const content = typeof result.response === 'string' ? result.response : '';
  const usage = result.usage;
  await record(
    usage
      ? { prompt: usage.prompt_tokens ?? estimated, completion: usage.completion_tokens ?? 0 }
      : null,
  );
  return json({
    id: 'chatcmpl-gemo-lite',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: WORKERS_AI_PUBLIC_ID,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: usage?.prompt_tokens ?? estimated,
      completion_tokens: usage?.completion_tokens ?? 0,
      total_tokens:
        (usage?.prompt_tokens ?? estimated) + (usage?.completion_tokens ?? 0),
    },
  });
};

// ---------------------------------------------------------------------------
// v1.48.7 — OpenRouter upstream for Gemo Free / Super Gemo (user command:
// «رح نغير دعم gemo Claude لي هذه موقت لي تبع OpenRouter … ادعم فقط و شغل في
// gemo flash and gemo Max غير تسميه Gemo Max = Super Gemo and Gemo flash to
// Gemo Free و هوا Gemo Free رح نستخدم فيه تبع OpenRouter free model»).
//
// Contract:
//  • The key lives ONLY in the OPENROUTER_API_KEY secret — never logged,
//    never echoed, never in the SPA bundle.
//  • Every chain member (worker/src/models.ts) was live-tested (HTTP 200 +
//    real completion + cost 0) before being wired in, per «اختبر قبل ماتضيف».
//  • The chain is walked on retryable upstream failures (403/404/408/429/5xx,
//    and 200-bodies carrying an error object); the LAST upstream error is
//    reported honestly through the provider_* classifier — no silent provider
//    swaps, no fake "network error".
//  • Wire translation (the SPA speaks the DeepSeek/OpenAI dialect):
//      - delta.reasoning / message.reasoning (OpenRouter) → reasoning_content
//        so Thinking blocks stream through the existing client channel;
//      - `model` on every frame is rewritten to the public id (gemo-free /
//        super-gemo) — upstream ids never reach the client;
//      - streams request `usage: { include: true }` so quota stays
//        authoritative instead of estimated.
// ---------------------------------------------------------------------------

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const retryableUpstreamStatus = (status: number): boolean =>
  status === 403 || status === 404 || status === 408 || status === 429 || status >= 500;

/** True when an HTTP-200 OpenRouter body is actually an error envelope. */
const isOpenRouterErrorBody = (body: unknown): number | null => {
  if (typeof body !== 'object' || body === null) return null;
  const error = (body as { error?: { code?: unknown } }).error;
  if (!error || typeof error !== 'object') return null;
  const code = typeof error.code === 'number' ? error.code : null;
  return code ?? 502;
};

/**
 * OpenRouter → client wire translation for one SSE `data:` payload.
 * Returns the JSON string to forward (or the input untouched for [DONE]).
 */
const translateOpenRouterFrame = (data: string, publicId: string): string => {
  if (!data || data === '[DONE]') return data;
  let frame: Record<string, unknown>;
  try {
    frame = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return data;
  }
  if (typeof frame.model === 'string') frame.model = publicId;
  const choices = frame.choices;
  if (Array.isArray(choices)) {
    for (const choice of choices) {
      const item = choice as {
        delta?: Record<string, unknown>;
        message?: Record<string, unknown>;
      };
      // OpenRouter streams reasoning as `delta.reasoning`; the client's thinking
      // channel reads `delta.reasoning_content` (DeepSeek dialect). Translate —
      // string deltas are renamed, null placeholders dropped entirely.
      if (item.delta && 'reasoning' in item.delta) {
        if (typeof item.delta.reasoning === 'string') {
          item.delta.reasoning_content = item.delta.reasoning;
        }
        delete item.delta.reasoning;
      }
      if (item.message && 'reasoning' in item.message) {
        if (typeof item.message.reasoning === 'string') {
          item.message.reasoning_content = item.message.reasoning;
        }
        delete item.message.reasoning;
      }
    }
  }
  return JSON.stringify(frame);
};

/** Translate a non-streaming OpenRouter completion body to the client dialect. */
const translateOpenRouterBody = (text: string, publicId: string): string => {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    if (typeof body.model === 'string') body.model = publicId;
    const choices = body.choices;
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        const message = (choice as { message?: Record<string, unknown> }).message;
        if (message && typeof message.reasoning === 'string') {
          message.reasoning_content = message.reasoning;
          delete message.reasoning;
        }
      }
    }
    return JSON.stringify(body);
  } catch {
    return text;
  }
};

/**
 * Streams an OpenRouter SSE response through to the client with wire
 * translation. Usage is scanned from the final chunk (usage.include).
 */
const streamOpenRouter = (
  upstream: Response,
  publicId: string,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Response => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const scanner = (async (): Promise<void> => {
    let line = '';
    let usage: { prompt: number; completion: number } | null = null;
    try {
      const reader = upstream.body!.getReader();
      // v1.56.0: keep the SSE wire warm while a reasoning model is silent —
      // prevents the browser idle watchdog from declaring a healthy stream dead.
      const pingTimer = setInterval(() => {
        writer.write(encoder.encode(': ping\n\n')).catch(() => undefined);
      }, 12_000);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        line += decoder.decode(value, { stream: true });
        const parts = line.split(/\r?\n/);
        line = parts.pop() ?? '';
        for (const part of parts) {
          const trimmed = part.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          const found = extractUsageFromLine(trimmed);
          if (found) usage = found;
          const translated = translateOpenRouterFrame(data, publicId);
          await writer.write(encoder.encode(`data: ${translated}\n\n`));
        }
      }
    } catch {
      /* upstream aborted — quota for what already streamed is recorded */
    } finally {
      try {
        clearInterval(pingTimer);
        await writer.write(encoder.encode('data: [DONE]\n\n'));
        await writer.close();
      } catch {
        /* client aborted */
      }
      await onComplete(usage).catch(() => undefined);
    }
  })();
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('Content-Type') ?? 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
    },
  });
};

/**
 * Gemo Free / Super Gemo on OpenRouter: walks the live-tested free-model chain
 * until one answers, streams or forwards the result, and surfaces the last
 * upstream error honestly when every member fails.
 */
const handleOpenRouterChat = async (
  payload: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  publicId: string,
  chain: readonly string[],
  estimated: number,
  record: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Promise<Response> => {
  const streaming = payload.stream === true;
  let lastFailure: ProviderFailure | null = null;

  for (let index = 0; index < chain.length; index += 1) {
    const upstreamModel = chain[index]!;
    const body: Record<string, unknown> = { ...payload, model: upstreamModel };
    if (streaming && typeof body.usage === 'undefined') {
      body.usage = { include: true };
    }
    // v1.48.7 token efficiency (user command «حسن كمان طريقه و كفائه إستهلاك
    // توكن اكثر ذكاء»): every free-chain member is a reasoning model — when the
    // caller did not pick a thinking level, cap Gemo Free (fast tier) reasoning
    // at 400 tokens via reasoning.max_tokens (live-proven: the capped request
    // ends finish:stop WITH content, while effort:'low' is ignored by the
    // Nvidia chain and exclude:true still burns the whole budget on hidden
    // thinking). Super Gemo keeps full-depth reasoning; an explicit client
    // choice (reasoning_effort / reasoning) is always honored untouched.
    if (
      publicId === 'gemo-free' &&
      typeof body.reasoning_effort === 'undefined' &&
      typeof body.reasoning === 'undefined'
    ) {
      body.reasoning = { max_tokens: 400 };
    }
    let upstream: Response;
    try {
      upstream = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
          // OpenRouter app attribution (scoreboards, not auth — harmless, honest).
          'X-Title': 'Gemo',
        },
        body: JSON.stringify(body),
      });
    } catch {
      lastFailure = {
        kind: 'provider_error',
        message:
          'The model provider could not be reached from the server (network failure between Gemo Cloud and OpenRouter). This is a provider-connectivity problem, not your Gemo session.',
        status: 502,
        upstreamStatus: 0,
      };
      continue;
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => null);
      lastFailure = classifyUpstreamFailure(upstream.status, text);
      // 401 on OpenRouter = the shared upstream key itself is broken — retrying
      // other free models with the same key cannot fix it; fail honestly now.
      if (upstream.status === 401) break;
      if (retryableUpstreamStatus(upstream.status) && index + 1 < chain.length) continue;
      break;
    }

    // HTTP 200 that actually carries an error envelope (OpenRouter routing).
    if (!streaming) {
      const text = await upstream.text().catch(() => '');
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
      const errorCode = isOpenRouterErrorBody(parsed);
      if (errorCode !== null) {
        lastFailure = classifyUpstreamFailure(errorCode, text);
        if (retryableUpstreamStatus(errorCode) && index + 1 < chain.length) continue;
        break;
      }
      await record(extractUsageFromBody(text));
      return new Response(translateOpenRouterBody(text, publicId), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    return streamOpenRouter(upstream, publicId, ctx, record);
  }

  return providerErrorResponse(
    lastFailure ?? {
      kind: 'provider_error',
      message: 'The model provider failed to answer. This is a provider outage, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    },
  );
};

/** Usage scan for a non-streaming completion body. */
const extractUsageFromBody = (text: string): { prompt: number; completion: number } | null => {
  try {
    const parsed = JSON.parse(text) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (parsed.usage) {
      return {
        prompt: parsed.usage.prompt_tokens ?? 0,
        completion: parsed.usage.completion_tokens ?? 0,
      };
    }
  } catch {
    /* non-JSON upstream body — fall back to the estimate */
  }
  return null;
};

const handleChatCompletions = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  let user;
  try {
    user = await requireAuth(request, env);
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', 401);
    throw error;
  }

  // v1.51.0 — per-user burst guard on top of the daily token quota (item 39).
  // The IP guard already ran in the router; this one follows the real identity
  // so a shared NAT cannot starve one user, and one user cannot flood alone.
  const burst = checkRateLimit(
    callerIdentity(request, user.uid),
    resolveRateLimit(env.RATE_LIMIT_PER_MINUTE),
  );
  if (!burst.allowed) {
    return json(
      {
        error: {
          message: 'Too many requests — slow down and retry shortly.',
          type: 'rate_limited',
          code: 429,
        },
      },
      429,
      { 'Retry-After': String(burst.retryAfterSeconds) },
    );
  }

  let payload: {
    model?: string;
    stream?: boolean;
    max_tokens?: unknown;
    temperature?: unknown;
    top_p?: unknown;
    messages?: unknown;
  };
  try {
    payload = await request.json();
  } catch {
    return errorPayload('Invalid JSON body', 'bad_request', 400);
  }
  if (!Array.isArray(payload.messages)) {
    return errorPayload('messages array is required', 'bad_request', 400);
  }

  const estimated = estimatePromptTokens(payload.messages);
  // v1.48.5 — per-user effective limit (base 1M; `token_limit_tier` flag can raise
  // to e.g. 20M for targeted/rolled-out cohorts; kill switch instantly reverts).
  const limit = await resolveUserTokenLimit(env, {
    uid: user.uid,
    email: user.email,
    country: request.cf?.country ?? null,
  });
  try {
    await ensureWithinQuota(env.DB, user.uid, limit, estimated);
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      return errorPayload(
        `Daily limit reached: ${error.snapshot.used.toLocaleString('en-US')} of ${error.snapshot.limit.toLocaleString('en-US')} tokens used today. Your allowance resets at 00:00 UTC.`,
        'quota_exceeded',
        429,
      );
    }
    throw error;
  }

  const upstreamModel = resolveUpstreamModel(payload.model);

  // v1.48.0 — Gemo Lite: "@cf/" upstream = in-house Workers AI (no external call).
  // Quota is checked/charged through the same record() path as the other tiers.
  if (isWorkersAiModel(upstreamModel)) {
    return await handleWorkersAiChat(payload, env, ctx, estimated, (usage) =>
      recordUsage(
        env.DB,
        user.uid,
        usage ? usage.prompt : estimated,
        usage ? usage.completion : 0,
      ).catch(() => undefined),
    );
  }

  const record = (usage: { prompt: number; completion: number } | null) =>
    recordUsage(
      env.DB,
      user.uid,
      usage ? usage.prompt : estimated,
      usage ? usage.completion : 0,
    ).catch(() => undefined);

  // v1.48.7 — Gemo Free / Super Gemo run on OpenRouter (user's temporary upstream;
  // the displayed tier names per the same command: Gemo Flash → Gemo Free,
  // Gemo MAX → Super Gemo). The secret stays server-side only.
  if (isOpenRouterModel(upstreamModel) && env.OPENROUTER_API_KEY) {
    return await handleOpenRouterChat(
      payload,
      env,
      ctx,
      publicIdForUpstream(upstreamModel),
      openRouterChainOf(upstreamModel),
      estimated,
      record,
    );
  }

  // Graceful degradation: without an OpenRouter key the legacy MiMo pool is
  // still the upstream for these tiers (its own key currently 401s until the
  // Token Plan is renewed — that failure surfaces honestly as provider_auth).
  if (!env.MIMO_API_KEY) {
    // v1.48.5 — fail fast with the truth: no upstream key on the Worker.
    return providerErrorResponse({
      kind: 'provider_unconfigured',
      message:
        'The model provider is not configured on the server (missing upstream API key). Gemo Cloud cannot reach the model pool until an upstream key is set.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  const mimoUpstream = MIMO_FALLBACK[upstreamModel] ?? upstreamModel;

  // v1.48.5 ROOT FIX — upstream failures are classified and wrapped:
  // type `provider_*` + honest message. A dead upstream key used to surface as a
  // bare 401 that the client misread as "Gemo session expired" (sign-in loop).
  // The caller's Firebase identity is fine in this branch — say so clearly.
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(`${env.MIMO_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.MIMO_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...payload, model: mimoUpstream }),
    });
  } catch {
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream pool). This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  if (!upstreamResponse.ok) {
    const text = await upstreamResponse.text().catch(() => null);
    const failure = classifyUpstreamFailure(upstreamResponse.status, text);
    return providerErrorResponse(failure);
  }

  if (payload.stream === true) {
    return proxyChatStream(upstreamResponse, ctx, record);
  }

  const text = await upstreamResponse.text();
  let usage: { prompt: number; completion: number } | null = null;
  try {
    const parsed = JSON.parse(text) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (parsed.usage) {
      usage = { prompt: parsed.usage.prompt_tokens ?? 0, completion: parsed.usage.completion_tokens ?? 0 };
    }
  } catch {
    /* non-JSON upstream body — fall back to the estimate */
  }
  await record(usage);
  return new Response(text, {
    status: upstreamResponse.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};

// ---------------------------------------------------------------------------
// v1.42.0 — Image generation on Cloudflare Workers AI (Gemo Cloud built-in).
// OpenAI-compatible /v1/images/generations: { model?, prompt, n?, size? } ->
// { created, data: [{ b64_json }] }. Public model ids only; each image is
// charged against the user's daily token quota (flat cost) so the free
// Workers-AI neuron allowance cannot be abused.
// ---------------------------------------------------------------------------

/** Public image model ids -> Workers AI models (allowlist, no arbitrary runs).
 *  v1.42.0 (live-verified 2026-12): the 2026-11-20 catalog refresh deprecated
 *  SDXL/lightning/dreamshaper and renamed FLUX ids to lowercase — verified against
 *  the live binding catalog: flux-1-schnell returns { image: base64 }, phoenix-1.0
 *  returns a binary ReadableStream (normalized below). flux-2* requires multipart
 *  input — excluded. */
const IMAGE_MODELS: Record<string, string> = {
  'gemo-image': '@cf/black-forest-labs/flux-1-schnell',
  'gemo-image-pro': '@cf/leonardo/phoenix-1.0',
};
const DEFAULT_IMAGE_MODEL = 'gemo-image';
/** Flat quota cost per generated image (tokens against the 1M/day allowance) */
const IMAGE_COST_TOKENS = 2_000;
const MAX_IMAGE_PROMPT_CHARS = 2_000;

/** Workers-runtime-safe base64 for binary payloads (no Node Buffer dependency) */
const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
};

const handleImageGeneration = async (request: Request, env: Env): Promise<Response> => {
  let user;
  try {
    user = await requireAuth(request, env);
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', 401);
    throw error;
  }

  let payload: { model?: string; prompt?: unknown };
  try {
    payload = await request.json();
  } catch {
    return errorPayload('Invalid JSON body', 'bad_request', 400);
  }
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
  if (!prompt) {
    return errorPayload('prompt is required', 'bad_request', 400);
  }
  if (prompt.length > MAX_IMAGE_PROMPT_CHARS) {
    return errorPayload(`prompt exceeds ${MAX_IMAGE_PROMPT_CHARS} characters`, 'bad_request', 400);
  }
  const publicModel = payload.model && IMAGE_MODELS[payload.model] ? payload.model : DEFAULT_IMAGE_MODEL;
  const cfModel = IMAGE_MODELS[publicModel];

  const limit = Number(env.DAILY_TOKEN_LIMIT) || DAILY_LIMIT_FALLBACK;
  try {
    await ensureWithinQuota(env.DB, user.uid, limit, IMAGE_COST_TOKENS);
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      return errorPayload(
        `Daily limit reached: ${error.snapshot.used.toLocaleString('en-US')} of ${error.snapshot.limit.toLocaleString('en-US')} tokens used today. Your allowance resets at 00:00 UTC.`,
        'quota_exceeded',
        429,
      );
    }
    throw error;
  }

  // v1.52.1 — optional binding: no AI in this deployment (Freebuff Sites) → 503.
  if (!env.AI) return missingAiResponse('Built-in image generation');

  // flux-1-schnell: 4-step distilled model, returns { image: base64 }.
  // phoenix-1.0 returns a binary ReadableStream — collected and base64-encoded.
  // Both shapes are normalized to a base64 data payload below.
  let result: unknown;
  try {
    result =
      publicModel === 'gemo-image'
        ? await env.AI.run(cfModel, { prompt, steps: 4 })
        : await env.AI.run(cfModel, { prompt });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'image model failed';
    return errorPayload(`Image model error: ${message}`, 'image_model_error', 502);
  }

  let b64: string | null = null;
  if (result instanceof ReadableStream) {
    // phoenix-1.0 streams raw image bytes — collect and encode
    const chunks: Uint8Array[] = [];
    const reader = result.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (total > 0) {
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      b64 = bytesToBase64(bytes);
    }
  } else if (result && typeof result === 'object') {
    const record = result as Record<string, unknown>;
    if (typeof record.image === 'string') b64 = record.image;
    else if (typeof record.img === 'string') b64 = record.img;
    else if (typeof record.base64 === 'string') b64 = record.base64;
  }
  if (!b64) {
    return errorPayload('Image model returned no image payload', 'image_model_error', 502);
  }

  await recordUsage(env.DB, user.uid, IMAGE_COST_TOKENS, 0).catch(() => undefined);

  return json({
    created: Math.floor(Date.now() / 1000),
    model: publicModel,
    data: [{ b64_json: b64, revised_prompt: null }],
  });
};

// ---------------------------------------------------------------------------
// v1.48.5 — Feature flag evaluation (user) + Browser Run proxy handlers
// ---------------------------------------------------------------------------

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

/**
 * POST /v1/browser-run { action: 'screenshot'|'markdown'|'content', url }
 * Same Firebase auth as every /v1 route; upstream auth stays in Worker secrets.
 * Unconfigured account/secret → honest 501 with setup instructions, never a
 * silent pretend-success. Every call is charged to the caller's daily quota.
 */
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

  const limit = await resolveUserTokenLimit(env, {
    uid: user.uid,
    email: user.email,
    country: request.cf?.country ?? null,
  });
  try {
    await ensureWithinQuota(env.DB, user.uid, limit, BROWSER_RUN_COST_TOKENS);
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      return errorPayload(
        `Daily limit reached: ${error.snapshot.used.toLocaleString('en-US')} of ${error.snapshot.limit.toLocaleString('en-US')} tokens used today. Your allowance resets at 00:00 UTC.`,
        'quota_exceeded',
        429,
      );
    }
    throw error;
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

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Routes that read or write D1 (`users`, `usage_daily`, `feature_flags`). */
const DB_BACKED_PATHS = new Set([
  '/v1/chat/completions',
  '/v1/images/generations',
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

    // v1.52.1 — a deployment can legitimately have no D1 bound (Freebuff Sites
    // preview, a static-only test). Answer honestly instead of throwing inside
    // the first query. /v1/models and /v1/provider-test do not touch storage, so
    // the model list and provider checks keep working without a database.
    if (!env.DB && DB_BACKED_PATHS.has(path)) {
      return errorPayload(
        'This deployment has no D1 database bound (DB), so quota, identity sync, flags, browser runs and Composio are unavailable. Bind a D1 database named DB and redeploy.',
        'storage_unavailable',
        503,
      );
    }

    try {
      // ---- Public models list (auth required: no metadata leaks) ----
      if (path === '/v1/models' && request.method === 'GET') {
        await requireAuth(request, env);
        return json(modelsResponse());
      }

      // ---- Chat proxy ----
      if (path === '/v1/chat/completions' && request.method === 'POST') {
        return await handleChatCompletions(request, env, ctx);
      }

      // ---- v1.42.0: Image generation (Gemo Cloud, Workers AI) ----
      if (path === '/v1/images/generations' && request.method === 'POST') {
        return await handleImageGeneration(request, env);
      }

      // ---- Identity sync + quota ----
      // v1.48.5 — both routes now report the caller's EFFECTIVE limit
      // (base DAILY_TOKEN_LIMIT, possibly raised by the token_limit_tier flag).
      if (path === '/v1/me' && request.method === 'POST') {
        const user = await requireAuth(request, env);
        await touchUser(env.DB, user.uid, user.email, user.displayName);
        const limit = await resolveUserTokenLimit(env, {
          uid: user.uid,
          email: user.email,
          country: request.cf?.country ?? null,
        });
        const quota = await getQuota(env.DB, user.uid, limit);
        return json({
          uid: user.uid,
          email: user.email,
          displayName: user.displayName,
          quota,
          resetsInSeconds: secondsUntilUtcMidnight(),
        });
      }

      if (path === '/v1/quota' && request.method === 'GET') {
        const user = await requireAuth(request, env);
        const limit = await resolveUserTokenLimit(env, {
          uid: user.uid,
          email: user.email,
          country: request.cf?.country ?? null,
        });
        const quota = await getQuota(env.DB, user.uid, limit);
        return json({ quota, resetsInSeconds: secondsUntilUtcMidnight(), day: utcDayFor() });
      }

      // ---- v1.48.5 — Feature flags (Flagship-style evaluation) ----
      if (path === '/v1/flags' && request.method === 'GET') {
        const user = await requireAuth(request, env);
        const evaluations = await evaluateAllFlagsSafe(env, {
          uid: user.uid,
          email: user.email,
          country: request.cf?.country ?? null,
        });
        return json({ flags: evaluations });
      }

      // ---- v1.48.5 — Browser Run proxy (Cloudflare headless browser REST) ----
      if (path === '/v1/browser-run' && request.method === 'POST') {
        return await handleBrowserRun(request, env);
      }

      // ---- v1.48.6 — CORS-free provider test proxy (Add Provider "Test" button) ----
      // The browser cannot call many providers directly (api.anthropic.com answers
      // 403 to CORS preflight — proven live), so the test runs server-side here.
      // Firebase-authenticated; the caller's api_key is used once and never stored.
      if (path === '/v1/provider-test' && request.method === 'POST') {
        await requireAuth(request, env);
        return await handleProviderTest(request);
      }

      // ---- v1.48.5 — Flag administration (guard: ADMIN_TOKEN secret) ----
      // /v1/admin/flags       GET    → full storage rows (honest diagnostics)
      // /v1/admin/flags       POST   → upsert one flag (FlagUpsert body)
      // /v1/admin/flags?id=…  DELETE → remove one flag
      // This is what drives 10% → 50% → 100% rollouts, targeting and kill switch.
      if (path === '/v1/admin/flags') {
        if (!adminTokenMatches(url.searchParams.get('token') ?? request.headers.get('x-admin-token'), env.ADMIN_TOKEN)) {
          return errorPayload('admin token required', 'forbidden', 403);
        }
        await ensureFlagsTable(env.DB);
        if (request.method === 'GET') {
          return json({ flags: await listFlagRows(env.DB) });
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => null) as FlagUpsert | null;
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

      // ---- Composio (all routes keyed by the Firebase UID) ----
      if (path.startsWith('/v1/composio/')) {
        if (!env.DB) {
          return errorPayload('This deployment has no D1 database bound (DB).', 'storage_unavailable', 503);
        }
        const user = await requireAuth(request, env);
        const key = env.COMPOSIO_API_KEY;
        const route = path.slice('/v1/composio/'.length);

        if (route === 'catalog' && request.method === 'GET') {
          const search = url.searchParams.get('search') ?? '';
          const catalog = search.trim()
            ? await searchToolkits(key, search)
            : await listToolkits(key);
          return json({ items: catalog });
        }

        if (route === 'connections' && request.method === 'GET') {
          return json({ items: await listConnections(key, user.uid) });
        }

        if (route === 'connect' && request.method === 'POST') {
          const body = await request.json().catch(() => null) as { slug?: string } | null;
          const slug = body?.slug?.trim().toLowerCase();
          if (!slug) return errorPayload('slug is required', 'bad_request', 400);
          const link = await createConnectLink(key, slug, user.uid);
          return json(link);
        }

        if (route === 'disconnect' && request.method === 'POST') {
          const body = await request.json().catch(() => null) as { id?: string } | null;
          if (!body?.id) return errorPayload('id is required', 'bad_request', 400);
          await disconnect(key, user.uid, body.id);
          return json({ success: true });
        }

        if (route === 'tools' && request.method === 'GET') {
          return json({ items: await listAgentTools(key, user.uid) });
        }

        // v1.31.0 — official Composio Skills workflow: semantic use_case search
        // inside a tool-router session (meta tools only run session-scoped).
        if (route === 'search' && request.method === 'POST') {
          const body = await request.json().catch(() => null) as { use_case?: string } | null;
          if (!body?.use_case?.trim()) return errorPayload('use_case is required', 'bad_request', 400);
          return json(await searchSessionTools(key, user.uid, body.use_case));
        }

        // v1.32.0 — safe diagnostics: hashed UID + truncated connection ids.
        if (route === 'debug' && request.method === 'GET') {
          return json(await connectionDiagnostics(key, user.uid));
        }

        // v1.33.0 — THE single source of truth for integration state (8 explicit
        // states). UI, agent pipeline and tool discovery all read this model.
        if (route === 'state' && request.method === 'GET') {
          return json(await resolveIntegrationStates(key, user.uid));
        }

        if (route === 'execute' && request.method === 'POST') {
          const body = await request.json().catch(() => null) as
            | { slug?: string; arguments?: Record<string, unknown> }
            | null;
          if (!body?.slug) return errorPayload('slug is required', 'bad_request', 400);
          const result = await executeTool(key, user.uid, body.slug, body.arguments ?? {});
          return json(result);
        }

        return errorPayload('Unknown Composio route', 'not_found', 404);
      }

      if (path.startsWith('/v1/')) {
        return errorPayload('Unknown API route', 'not_found', 404);
      }

      // Non-/v1 paths fall through to the SPA assets (run_worker_first covers /v1/*).
    } catch (error) {
      if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', error.status);
      if (error instanceof QuotaExceededError) {
        return errorPayload('Daily token quota exceeded', 'quota_exceeded', 429);
      }
      if (error instanceof ComposioError) {
        return errorPayload(error.message, error.code, error.status);
      }
      const message = error instanceof Error ? error.message : 'Internal error';
      return errorPayload(message, 'internal_error', 500);
    }

    return new Response('Not found', { status: 404 });
};

/**
 * v1.51.0 — one exit point for every Worker response (items 38, 40, 96, 97):
 * consistent CORS (allowlist, never `*`), the API hardening headers, the request
 * id echoed to the client, `Cache-Control: no-store` on /v1/*, and exactly one
 * structured access-log line per request.
 */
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
  if (path.startsWith('/v1/')) headers.set('Cache-Control', 'no-store');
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

    // ---- Unauthenticated liveness + build identity (item 96) ----
    if (path === '/healthz' || path === '/version') {
      const body =
        path === '/healthz'
          ? { ok: true }
          : { name: WORKER_NAME, version: env.GEMO_VERSION ?? 'dev', runtime: 'workers' };
      return finalizeResponse(
        json(body, 200),
        origin,
        requestId,
        startedAt,
        path,
        request.method,
      );
    }

    // ---- Edge burst guard, before any auth or D1 work (item 39) ----
    if (path.startsWith('/v1/') && request.method !== 'GET') {
      const burst = checkRateLimit(callerIdentity(request), resolveRateLimit(env.RATE_LIMIT_PER_MINUTE));
      if (!burst.allowed) {
        return finalizeResponse(
          json(
            {
              error: {
                message: 'Too many requests — slow down and retry shortly.',
                type: 'rate_limited',
                code: 429,
              },
            },
            429,
            { 'Retry-After': String(burst.retryAfterSeconds) },
          ),
          origin,
          requestId,
          startedAt,
          path,
          request.method,
        );
      }
    }

    let response: Response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      // handleRequest already maps known errors; this is the last-resort net.
      const message = error instanceof Error ? error.message : 'Internal error';
      response = errorPayload(message, 'internal_error', 500);
    }
    // v1.52.1 — the SPA shell, /static/*, the manifest and the favicons live in
    // the assets binding. Workers Static Assets normally answers these before the
    // Worker runs; platforms without that routing (Freebuff Sites) send every
    // request here, so forward instead of 404-ing the whole app.
    if (response.status === 404 && !path.startsWith('/v1/') && env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
      // Client-side route (e.g. /settings/providers): serve the shell so the SPA
      // router can resolve it, exactly like not_found_handling on Workers.
      const shellUrl = new URL(request.url);
      shellUrl.pathname = '/index.html';
      shellUrl.search = '';
      const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), request));
      return shell.status === 404 ? asset : shell;
    }
    return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
  },
};
