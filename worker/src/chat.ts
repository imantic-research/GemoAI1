/**
 * Chat proxy: the single /v1/chat/completions path. Auth, provider streaming,
 * usage accounting and SSE reframing live here; the router in index.ts only
 * dispatches.
 */
import { AuthError } from './auth';
import { classifyUpstreamFailure, providerErrorResponse } from './errors';
import { errorPayload, json, requireAuth } from './http';
import type { Env } from './env';
import { GEMO_MODEL_ID, resolveUpstreamModel } from './models';
import { translateModelFrame } from './frames';
import { SseDecoder } from '../../src/engine/sse';
import { fetchUpstreamWithRetry, stripOutputCaps } from './upstream';
import { estimatePromptTokens, recordUsage, recordWindowSeconds } from './quota';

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

/** A 200 JSON body from the gateway can still carry a semantic error type. */
const effectiveErrorStatus = (status: number, body: string | null): number => {
  if (!body || status !== 200) return status;
  const match = /"(?:type|code)"\s*:\s*"([^"]+)"/.exec(body);
  if (!match) return status;
  if (/rate.?limit/i.test(match[1])) return 429;
  if (/insufficient|balance/i.test(match[1])) return 402;
  if (/content.?filter/i.test(match[1])) return 421;
  return status;
};

/**
 * Drop reasoning-only frames at the edge when Thinking is off in the app.
 * Frames that carry visible text, tool calls, usage or finish stay untouched.
 */
const isReasoningOnlyFrame = (data: string): boolean => {
  if (!data.includes('reasoning')) {
    return false;
  }
  try {
    const frame = JSON.parse(data) as {
      choices?: { delta?: { content?: string | null; tool_calls?: unknown[] } }[];
    };
    const delta = frame.choices?.[0]?.delta;
    if (!delta) {
      return false;
    }
    const hasVisibleText = typeof delta.content === 'string' && delta.content.length > 0;
    const hasToolCalls = Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0;
    return !hasVisibleText && !hasToolCalls;
  } catch {
    return false;
  }
};

const proxyGemoStream = (
  upstream: Response,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
  options: { dropReasoning?: boolean } = {},
): Response => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const scanner = (async (): Promise<void> => {
    const encoder = new TextEncoder();
    const decoder = new SseDecoder();
    let usage: { prompt: number; completion: number } | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    const writeEvent = async (data: string): Promise<void> => {
      if (data === '[DONE]') {
        await writer.write(encoder.encode('data: [DONE]\n\n'));
        return;
      }
      if (options.dropReasoning === true && isReasoningOnlyFrame(data)) {
        return;
      }
      const found = extractUsageFromLine(data);
      if (found) usage = found;
      await writer.write(encoder.encode(`data: ${translateModelFrame(data, GEMO_MODEL_ID)}\n\n`));
    };
    try {
      const reader = upstream.body!.getReader();
      pingTimer = setInterval(() => {
        writer.write(encoder.encode(': ping\n\n')).catch(() => undefined);
      }, 12_000);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const frame of decoder.push(value)) {
          await writeEvent(frame.data);
        }
      }
      // Clean EOF: dispatch the pending event once, per the SSE spec.
      // [DONE] is never invented here; the client's S6 policy decides.
      for (const frame of decoder.end()) {
        await writeEvent(frame.data);
      }
    } catch {
      // Upstream broke mid-stream: deliver the completed lines, drop the half
      // line, and never fabricate [DONE].
      for (const frame of decoder.endAbrupt()) {
        await writeEvent(frame.data).catch(() => undefined);
      }
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer);
      }
      try {
        await writer.close();
      } catch {
        /* client aborted — nothing to write */
      }
      await onComplete(usage).catch(() => undefined);
    }
  })();
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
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

export const handleChatCompletions = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  let user;
  try {
    user = await requireAuth(request, env);
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', 401);
    throw error;
  }

  let payload: {
    model?: string;
    stream?: boolean;
    messages?: unknown;
    [key: string]: unknown;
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
  const upstreamModel = resolveUpstreamModel(payload.model);

  if (!env.GEMO_API_KEY) {
    return providerErrorResponse({
      kind: 'provider_unconfigured',
      message:
        'The model provider is not configured on the server (missing GEMO_API_KEY). Set the Worker secret with `wrangler secret put GEMO_API_KEY` and retry.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  const startedAt = Date.now();
  const record = (usage: { prompt: number; completion: number } | null) => {
    // Accounting only — no limit is enforced here.
    const tokens = recordUsage(
      env.DB,
      user.uid,
      usage ? usage.prompt : estimated,
      usage ? usage.completion : 0,
    ).catch(() => undefined);
    const seconds = recordWindowSeconds(env.DB, user.uid, (Date.now() - startedAt) / 1000).catch(
      () => undefined,
    );
    return Promise.all([tokens, seconds]).then(() => undefined);
  };

  // Output caps are stripped: the provider's own limits are the only limits.
  const body = JSON.stringify({ ...stripOutputCaps(payload), model: upstreamModel });

  let upstreamResponse: Response;
  try {
    const outcome = await fetchUpstreamWithRetry(
      `${env.GEMO_BASE_URL.replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GEMO_API_KEY}`,
          'Content-Type': 'application/json',
          ...(payload.stream === true ? { Accept: 'text/event-stream' } : {}),
        },
        body,
      },
    );
    upstreamResponse = outcome.response;
  } catch {
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream). This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  if (!upstreamResponse.ok) {
    const text = await upstreamResponse.text().catch(() => null);
    return providerErrorResponse(classifyUpstreamFailure(upstreamResponse.status, text));
  }

  if (payload.stream === true) {
    const contentType = (upstreamResponse.headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const text = await upstreamResponse.text().catch(() => null);
      const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text);
      return providerErrorResponse(classifyUpstreamFailure(effectiveStatus, text));
    }
    const dropReasoning = (request.headers.get('x-gemo-reasoning') ?? '').toLowerCase() === 'off';
    return proxyGemoStream(upstreamResponse, ctx, record, { dropReasoning });
  }

  const text = await upstreamResponse.text();
  const usage = extractUsageFromBody(text);
  await record(usage);
  let translated = text;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    parsed.model = GEMO_MODEL_ID;
    translated = JSON.stringify(parsed);
  } catch {
    /* keep the upstream body untouched when it is not JSON */
  }
  return json(JSON.parse(translated), upstreamResponse.status);
};
