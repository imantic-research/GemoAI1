/**
 * Chat proxy: the single /v1/chat/completions path. Auth, provider streaming,
 * usage accounting and SSE reframing live here; the router in index.ts only
 * dispatches.
 *
 * v2.10 — two upstream channels behind one public API:
 *   - gemo   (Gemo-2.7 → deepseek-v4.1-flash-1017, chat-completions, unchanged)
 *   - jarvis (GPT-6.1 Sol / GPT-6 Astra / GPT-6.3 Astra → jarvisai.to/v1,
 *             Responses API translated by worker/src/responses.ts)
 * The client keeps speaking chat-completions; the wire translation for the
 * jarvis channel is owned by responses.ts, never by ad-hoc edits here.
 */
import { AuthError } from './auth';
import { timeoutSignal } from './abort';
import { classifyUpstreamFailure, providerErrorResponse } from './errors';
import { errorPayload, json, requireAuth } from './http';
import type { Env } from './env';
import { GEMO_MODEL_ID, resolveRequestedModel, type ResolvedModel } from './models';
import { translateModelFrame } from './frames';
import { SseDecoder, type SseFrame } from '../../src/engine/sse';
import {
  assembleResponsesStream,
  chatToResponsesRequest,
  createResponsesFrameConverter,
  type ChatCompletionsPayload,
} from './responses';
import {
  fetchUpstreamWithRetry,
  readRetryAfterSeconds,
  stripOutputCaps,
} from './upstream';
import { estimatePromptTokens, recordUsage, recordWindowSeconds } from './quota';
import { UPSTREAM_CONNECT_TIMEOUT_MS, UPSTREAM_IDLE_TIMEOUT_MS } from './limits';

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

export type GemoStreamOptions = {
  /** Client disconnect signal; cancels the upstream reader. */
  signal?: AbortSignal;
  /** Maximum silence between upstream chunks before the stream ends. */
  idleTimeoutMs?: number;
  /**
   * v2.10 — per-frame upstream transform: one decoded SSE frame in, the
   * chat-completions data frames to write to the client out ('[DONE]' is
   * allowed inside). Defaults to the gemo model-name translation.
   */
  transform?: (frame: SseFrame) => string[];
};

/**
 * Pass upstream frames to the client through the per-channel transform.
 * Filtering reasoning here used to hide what the model actually produced
 * when Thinking was off; the single reasoning plan on the client owns that
 * decision, and the edge never disguises the stream.
 *
 * Lifecycle guarantees:
 *  - client disconnect (signal) or a failed writer cancels the upstream body;
 *  - an idle upstream ends the stream honestly (no invented [DONE]);
 *  - the reader lock, timers and writer are released exactly once;
 *  - usage accounting runs exactly once, in the scanner's finally.
 */
export const proxyGemoStream = (
  upstream: Response,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
  options: GemoStreamOptions = {},
): Response => {
  const signal = options.signal;
  const idleTimeoutMs = options.idleTimeoutMs ?? UPSTREAM_IDLE_TIMEOUT_MS;
  const transform =
    options.transform ??
    ((frame: SseFrame) => [translateModelFrame(frame.data, GEMO_MODEL_ID)]);
  let upstreamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let clientCancelled = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  // A function read keeps TypeScript from narrowing the controller to null
  // after the ReadableStream constructor callback assigns it.
  const currentController = (): ReadableStreamDefaultController<Uint8Array> | null =>
    streamController;

  const cancelUpstream = (reason?: unknown): void => {
    if (!upstreamReader) return;
    void upstreamReader.cancel(reason).catch(() => undefined);
  };
  const onClientAbort = (): void => {
    cancelUpstream(signal?.reason);
  };
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    cancel(reason) {
      clientCancelled = true;
      cancelUpstream(reason);
    },
  });
  if (signal) {
    if (signal.aborted) onClientAbort();
    else signal.addEventListener('abort', onClientAbort, { once: true });
  }

  const scanner = (async (): Promise<void> => {
    const encoder = new TextEncoder();
    const decoder = new SseDecoder();
    let usage: { prompt: number; completion: number } | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let reachedEof = false;
    let sawDone = false;

    const writeChunk = (bytes: Uint8Array): void => {
      if (clientCancelled || signal?.aborted) {
        throw new Error('stream cancelled');
      }
      currentController()?.enqueue(bytes);
    };
    const writeEvent = async (data: string): Promise<void> => {
      if (data === '[DONE]') {
        sawDone = true;
        writeChunk(encoder.encode('data: [DONE]\n\n'));
        return;
      }
      const found = extractUsageFromLine(data);
      if (found) usage = found;
      writeChunk(encoder.encode(`data: ${data}\n\n`));
    };

    const waitForRead = (
      reader: ReadableStreamDefaultReader<Uint8Array>,
    ): Promise<ReadableStreamReadResult<Uint8Array> | null> =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          resolve(null);
          return;
        }
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = (): void => {
          if (timer) clearTimeout(timer);
          timer = null;
          signal?.removeEventListener('abort', onAbort);
        };
        const finish = (callback: () => void): void => {
          if (settled) return;
          settled = true;
          cleanup();
          callback();
        };
        const onAbort = (): void =>
          finish(() => {
            cancelUpstream(signal?.reason);
            resolve(null);
          });
        timer = setTimeout(() => {
          finish(() => {
            cancelUpstream(new Error('upstream idle timeout'));
            resolve(null);
          });
        }, idleTimeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        reader.read().then(
          (result) => finish(() => resolve(result)),
          (error) => finish(() => reject(error)),
        );
      });

    try {
      if (!upstream.body) {
        throw new Error('The upstream response has no body.');
      }
      const reader = upstream.body.getReader();
      upstreamReader = reader;
      pingTimer = setInterval(() => {
        if (signal?.aborted || clientCancelled) return;
        try {
          writeChunk(encoder.encode(': ping\n\n'));
        } catch {
          /* the client is gone — the scanner cleanup closes upstream */
        }
      }, 12_000);
      for (;;) {
        const read = await waitForRead(reader);
        if (read === null) break;
        if (read.done) {
          reachedEof = true;
          break;
        }
        for (const frame of decoder.push(read.value)) {
          for (const data of transform(frame)) {
            await writeEvent(data);
          }
        }
        if (sawDone) break;
      }
      // Clean EOF (or the provider's own [DONE]): dispatch the pending event
      // once, per the SSE spec. [DONE] is never invented here; the client's S6
      // policy decides.
      if (reachedEof || sawDone) {
        for (const frame of decoder.end()) {
          for (const data of transform(frame)) {
            await writeEvent(data);
          }
        }
      } else if (!signal?.aborted) {
        // Idle timeout: deliver the completed lines and drop the half line.
        for (const frame of decoder.endAbrupt()) {
          for (const data of transform(frame)) {
            await writeEvent(data).catch(() => undefined);
          }
        }
      }
    } catch {
      // Upstream broke mid-stream: deliver the completed lines, drop the half
      // line, and never fabricate [DONE].
      for (const frame of decoder.endAbrupt()) {
        for (const data of transform(frame)) {
          await writeEvent(data).catch(() => undefined);
        }
      }
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      signal?.removeEventListener('abort', onClientAbort);
      // An early exit (client aborted, writer failed, timeout, provider end
      // marker) must close the upstream body instead of leaving it open.
      if (!reachedEof) {
        cancelUpstream(signal?.reason);
      }
      if (upstreamReader) {
        try {
          upstreamReader.releaseLock();
        } catch {
          /* Lock is already released when the stream was cancelled. */
        }
        upstreamReader = null;
      }
      try {
        currentController()?.close();
      } catch {
        /* client aborted or stream already closed — nothing to write */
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

const requireUpstreamKey = (
  env: Env,
  secretName: 'GEMO_API_KEY' | 'JARVIS_API_KEY',
): Response | null => {
  if (env[secretName]) {
    return null;
  }
  return providerErrorResponse({
    kind: 'provider_unconfigured',
    message: `The model provider is not configured on the server (missing ${secretName}). Set the Worker secret with \`wrangler secret put ${secretName}\` and retry.`,
    status: 502,
    upstreamStatus: 0,
  });
};

/**
 * v2.10 — the jarvis channel: translate the chat-completions request to a
 * Responses request, stream the Responses SSE back as chat-completions
 * frames (or assemble it for the client's non-streaming hidden calls).
 * Same guarantees as the gemo path: honest errors, honest usage, output
 * caps stripped («بلا حدود»), retry on 429.
 */
const handleJarvisChat = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  payload: ChatCompletionsPayload,
  resolved: ResolvedModel,
  record: (usage: { prompt: number; completion: number } | null) => Promise<void>,
): Promise<Response> => {
  const unconfigured = requireUpstreamKey(env, 'JARVIS_API_KEY');
  if (unconfigured) {
    return unconfigured;
  }
  if (!env.JARVIS_BASE_URL) {
    return providerErrorResponse({
      kind: 'provider_unconfigured',
      message:
        'The model provider is not configured on the server (missing JARVIS_BASE_URL var). Set it in wrangler.jsonc and redeploy.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  const responsesBody = JSON.stringify(
    chatToResponsesRequest(stripOutputCaps(payload), resolved.upstreamId),
  );

  const connect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
  let upstreamResponse: Response;
  try {
    const outcome = await fetchUpstreamWithRetry(
      `${env.JARVIS_BASE_URL.replace(/\/+$/, '')}/responses`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.JARVIS_API_KEY}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: responsesBody,
        signal: connect.signal,
      },
    );
    upstreamResponse = outcome.response;
  } catch {
    if (request.signal.aborted) {
      return errorPayload('Request cancelled', 'cancelled', 499);
    }
    if (connect.timedOut()) {
      return providerErrorResponse({
        kind: 'provider_error',
        message:
          'The model provider did not answer in time (no response headers from the upstream). This is a provider-connectivity problem, not your Gemo session.',
        status: 502,
        upstreamStatus: 0,
      });
    }
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream). This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  } finally {
    connect.cleanup();
  }

  if (!upstreamResponse.ok) {
    const text = await upstreamResponse.text().catch(() => null);
    return providerErrorResponse(
      classifyUpstreamFailure(upstreamResponse.status, text, {
        retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
      }),
    );
  }

  const contentType = (upstreamResponse.headers.get('Content-Type') ?? '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    // A 200 JSON body from the gateway can still carry a semantic error.
    const text = await upstreamResponse.text().catch(() => null);
    const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text);
    if (effectiveStatus !== 200 || (text ?? '').includes('"error"')) {
      return providerErrorResponse(
        classifyUpstreamFailure(effectiveStatus, text, {
          retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
        }),
      );
    }
  }

  if (payload.stream === true) {
    const convert = createResponsesFrameConverter(resolved.publicId);
    return proxyGemoStream(upstreamResponse, ctx, record, {
      signal: request.signal,
      transform: (frame) => {
        const result = convert(frame.event, frame.data);
        // The Responses stream has no [DONE] marker: the terminal event
        // (completed/failed/incomplete) decides, and [DONE] follows it once.
        return result.done ? [...result.frames, '[DONE]'] : result.frames;
      },
    });
  }

  // Client asked for a non-streaming reply: the upstream is streamed anyway
  // (gateway rule) and assembled here into one honest chat-completions body.
  const assembled = await assembleResponsesStream(
    upstreamResponse,
    resolved.publicId,
    UPSTREAM_IDLE_TIMEOUT_MS,
  );
  if (!assembled.ok) {
    return providerErrorResponse(
      classifyUpstreamFailure(assembled.status, assembled.body, {}),
    );
  }
  const usage = extractUsageFromBody(assembled.body);
  await record(usage);
  return new Response(assembled.body, {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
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

  let payload: ChatCompletionsPayload;
  try {
    payload = (await request.json()) as ChatCompletionsPayload;
  } catch {
    return errorPayload('Invalid JSON body', 'bad_request', 400);
  }
  if (!Array.isArray(payload.messages)) {
    return errorPayload('messages array is required', 'bad_request', 400);
  }

  const estimated = estimatePromptTokens(payload.messages);
  const resolved = resolveRequestedModel(
    typeof payload.model === 'string' ? payload.model : undefined,
  );

  // v2.10 — one router, two channels; the client never learns the difference.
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

  if (resolved.channel === 'jarvis') {
    return await handleJarvisChat(request, env, ctx, payload, resolved, record);
  }

  const unconfigured = requireUpstreamKey(env, 'GEMO_API_KEY');
  if (unconfigured) {
    return unconfigured;
  }

  // Output caps are stripped: the provider's own limits are the only limits.
  const body = JSON.stringify({ ...stripOutputCaps(payload), model: resolved.upstreamId });

  const connect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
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
        signal: connect.signal,
      },
    );
    upstreamResponse = outcome.response;
  } catch {
    if (request.signal.aborted) {
      return errorPayload('Request cancelled', 'cancelled', 499);
    }
    if (connect.timedOut()) {
      return providerErrorResponse({
        kind: 'provider_error',
        message:
          'The model provider did not answer in time (no response headers from the upstream). This is a provider-connectivity problem, not your Gemo session.',
        status: 502,
        upstreamStatus: 0,
      });
    }
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream). This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  } finally {
    connect.cleanup();
  }

  if (!upstreamResponse.ok) {
    const text = await upstreamResponse.text().catch(() => null);
    return providerErrorResponse(
      classifyUpstreamFailure(upstreamResponse.status, text, {
        retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
      }),
    );
  }

  if (payload.stream === true) {
    const contentType = (upstreamResponse.headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const text = await upstreamResponse.text().catch(() => null);
      const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text);
      return providerErrorResponse(
        classifyUpstreamFailure(effectiveStatus, text, {
          retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
        }),
      );
    }
    return proxyGemoStream(upstreamResponse, ctx, record, { signal: request.signal });
  }

  const read = timeoutSignal(request.signal, UPSTREAM_IDLE_TIMEOUT_MS);
  let text: string;
  try {
    text = await upstreamResponse.text();
  } catch {
    if (request.signal.aborted) return errorPayload('Request cancelled', 'cancelled', 499);
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider stopped answering before the response completed. This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  } finally {
    read.cleanup();
  }
  const usage = extractUsageFromBody(text);
  await record(usage);
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    parsed.model = GEMO_MODEL_ID;
    return json(parsed, upstreamResponse.status);
  } catch {
    /* keep the upstream body untouched when it is not JSON */
    return new Response(text, {
      status: upstreamResponse.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
};
