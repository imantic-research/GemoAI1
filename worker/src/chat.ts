/**
 * Chat proxy: the single /v1/chat/completions path. Auth, provider streaming,
 * usage accounting and SSE reframing live here; the router in index.ts only
 * dispatchs.
 *
 * v2.12 — Seamless stream continuity (the root fix for mid-answer cut-offs).
 *
 * Root cause measured live (2026-12): a long-lived Cloudflare→provider SSE
 * connection (measured on discovery-api.intern-ai.org.cn; kept as the design
 * driver after every provider switch (ModelScope then Coarena), same edge behavior) drops at random
 * points — 3 of 5 sampled streams died mid-answer (at 1.0s, 1.6s and 36.2s),
 * while the exact same requests completed 6/6 directly and 4/4 through a
 * byte-identical local replica of this proxy. The worker's own code was
 * exonerated; the drop is on a network segment no application can control.
 *
 * Therefore the root fix is recovery, not prevention: when the upstream ends
 * without a completion signal (no finish_reason AND no [DONE]) while the client
 * is still connected, the worker transparently re-opens the upstream and keeps
 * streaming into the SAME client response — the partial text is replayed as a
 * trailing assistant message plus a strict continue instruction (both shapes
 * validated live against the provider), a seam strips any repeated tail, and a
 * `: gemo-continuity` SSE comment marks the recovery (parsers ignore it).
 * Rules that stay non-negotiable:
 *  - [DONE] and finish_reason are never invented;
 *  - a stream that ends with a real finish_reason/[DONE] is complete — never
 *    continued;
 *  - a drop while tool_call frames were streaming is closed honestly (tool
 *    arguments are JSON; a truncated call cannot be safely continued here);
 *  - if recovery is impossible (reopen failed, budget exhausted, tool frames),
 *    the stream closes exactly as before: partial text preserved, no fake
 *    completion — the client's S6 policy still owns the honest error.
 */
import { AuthError } from './auth';
import { timeoutSignal } from './abort';
import { classifyUpstreamFailure, providerErrorResponse } from './errors';
import { errorPayload, json, requireAuth } from './http';
import { checkRateLimit } from './rateLimit';
import type { Env } from './env';
import {
  DEFAULT_MODEL_ID,
  resolveModelRecord,
  resolveRegionFallback,
  type ModelProvider,
} from './models';
import { translateModelFrame } from './frames';
import { providerEndpoint, resolveProviderProtocol } from '../../src/services/providers/core/protocol';
import { SseDecoder } from '../../src/engine/sse';
import {
  CONTINUATION_USER_INSTRUCTION,
  continuationSeamDisplay,
  createContinuationSeam,
  type ContinuationSeam,
} from '../../src/engine/continuationSeam';
import {
  fetchUpstreamWithRetry,
  readRetryAfterSeconds,
  stripOutputCaps,
} from './upstream';
import { estimatePromptTokens, getDailyLimit, recordUsage, recordWindowSeconds } from './quota';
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

/** Extract assistant text from any documented `delta.content` shape. */
const contentTextOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    let out = '';
    for (const part of value) out += contentTextOf(part);
    return out;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const text = record.text ?? record.content;
    return typeof text === 'string' ? text : '';
  }
  return '';
};

/** Per-user count of active main (non-background) chat turns in this isolate. */
const activeMainByUser = new Map<string, number>()

const acquireMainTurn = (uid: string): void => {
  activeMainByUser.set(uid, (activeMainByUser.get(uid) ?? 0) + 1)
}

const releaseMainTurn = (uid: string): void => {
  const next = (activeMainByUser.get(uid) ?? 0) - 1
  if (next > 0) activeMainByUser.set(uid, next)
  else activeMainByUser.delete(uid)
}

/** Exposed for tests: how many main turns this isolate is serving for a user. */
export const activeMainTurnsForUser = (uid: string): number => activeMainByUser.get(uid) ?? 0

export type GemoStreamOptions = {
  /** v3.6.0 — ترويسات إضافية شفافة (مثل x-gemo-failover عند التحويل الطارئ). */
  extraHeaders?: Record<string, string>;
  /** Client disconnect signal; cancels the upstream reader. */
  signal?: AbortSignal;
  /** Maximum silence between upstream chunks before the stream ends. */
  idleTimeoutMs?: number;
  /**
   * v2.12 — opens the next upstream round for seamless recovery. Returns the
   * streaming Response, or null when recovery is impossible (non-OK status,
   * non-SSE content type, network failure). The partial-answer context is
   * built by the caller from the original request.
   */
  reopen?: (messages: unknown[]) => Promise<Response | null>;
  /** The client's original messages array — the base of every recovery round. */
  originalMessages?: unknown[];
  /** Upper bound of upstream rounds in one client response (first + recoveries). */
  maxRounds?: number;
  /** v3.0 — المعرف العام للنموذج المطلوب (يُختم على كل إطار قبل العميل). */
  publicModelId?: string;
};

type UsagePair = { prompt: number; completion: number };

const addUsage = (total: UsagePair, next: UsagePair): UsagePair => ({
  prompt: total.prompt + next.prompt,
  completion: total.completion + next.completion,
});

type RoundOutcome = {
  /** finish_reason or [DONE] arrived — the answer is complete. */
  completed: boolean;
  /** The client disconnected mid-round (writer threw). */
  clientGone: boolean;
};

/**
 * Streams one upstream response into the client controller.
 *
 * Frame handling per event:
 *  - [DONE] is forwarded only once the round already saw a finish_reason; a
 *    lone [DONE] (truncation marker) is held back and treated as a drop, so
 *    recovery can continue the answer instead of ending it. A held [DONE] is
 *    flushed at the final honest close — never invented, never duplicated.
 *  - finish_reason marks the round completed and is forwarded unchanged.
 *  - In recovery rounds (roundStartContent non-empty) content deltas pass
 *    through the continuation seam: a repeated tail is stripped, a pending
 *    overlap is held back until it resolves, and the mutated frame is
 *    re-serialized once.
 */
const streamRound = async (
  upstream: Response,
  options: {
    idleTimeoutMs: number;
    signal?: AbortSignal;
    /** Publishes the live reader so an outer client-abort cancels it at once. */
    activeReader: { current: ReadableStreamDefaultReader<Uint8Array> | null };
    /** The engine's clientCancelled flag — the honest "client is gone" marker. */
    clientCancelledRef: { value: boolean };
    seamRef: { seam: ContinuationSeam | null };
    emittedRef: { length: number };
    /** v3.0 — المعرف العام الذي يراه العميل في كل إطار. */
    publicModelId: string;
    state: {
      contentText: string;
      reasoningText: string;
      sawToolActivity: boolean;
      sawFinish: boolean;
      heldDone: boolean;
      usageTotal: UsagePair;
      sawUsage: boolean;
    };
  },
  write: (bytes: Uint8Array) => void,
): Promise<RoundOutcome> => {
  const { idleTimeoutMs, signal, activeReader, clientCancelledRef, seamRef, emittedRef, publicModelId, state } = options
  const decoder = new SseDecoder()
  const encoder = new TextEncoder()
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let clientGone = false
  let reachedEof = false
  let sawDone = false
  // Coalesce every frame from one upstream read into a single client write.
  // This cuts controller.enqueue calls on the hot path and keeps frames whole.
  let pendingOut = ''
  const queueOut = (line: string): void => {
    pendingOut += line
  }
  const flushPending = (): void => {
    if (!pendingOut) return
    const bytes = encoder.encode(pendingOut)
    pendingOut = ''
    write(bytes)
  }

  const cancelUpstream = (reason?: unknown): void => {
    if (!reader) return
    void reader.cancel(reason).catch(() => undefined)
  }

  const waitForRead = (
    target: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<ReadableStreamReadResult<Uint8Array> | null> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        resolve(null)
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const cleanup = (): void => {
        if (timer) clearTimeout(timer)
        timer = null
        signal?.removeEventListener('abort', onAbort)
      }
      const finish = (callback: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        callback()
      }
      const onAbort = (): void =>
        finish(() => {
          cancelUpstream(signal?.reason)
          resolve(null)
        })
      timer = setTimeout(() => {
        finish(() => {
          cancelUpstream(new Error('upstream idle timeout'))
          resolve(null)
        })
      }, idleTimeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      target.read().then(
        (result) => finish(() => resolve(result)),
        (error) => finish(() => reject(error)),
      )
    })

  const handleFrame = (data: string): void => {
    if (data === '[DONE]' || data.trim() === '[DONE]') {
      sawDone = true
      if (state.sawFinish) {
        queueOut('data: [DONE]\n\n')
      } else {
        // A lone [DONE] (no finish_reason) is a truncation marker, not a
        // completion: hold it back so recovery can continue the answer.
        state.heldDone = true
      }
      return
    }
    if (data.charCodeAt(0) !== 123) {
      // Not a JSON object line (or split weirdly): forward through the
      // legacy translator — no per-frame JSON work on the hot path.
      const found = extractUsageFromLine(data)
      if (found) {
        state.usageTotal = addUsage(state.usageTotal, found)
        state.sawUsage = true
      }
      queueOut(`data: ${translateModelFrame(data, publicModelId)}\n\n`)
      return
    }
    // CPU-lean frame analysis (v2.12.1). The Worker runs under the platform
    // CPU-time budget, and a full JSON.parse + JSON.stringify per frame was
    // measured at ~1.4us/frame — a 4,600-frame answer burned ~6.3ms of CPU
    // by itself and the runtime killed the invocation mid-answer
    // («Worker exceeded CPU time limit», measured live on the deployed
    // Worker). Targeted scans do the identical job at ~0.25us/frame:
    //  - every chat-completions frame is a JSON object;
    //  - the model rename is a single literal replacement, no re-serialize;
    //  - content/reasoning unescape only the tiny matched string;
    //  - unexpected model values fall back to the exact JSON path.
    let out = data
    {
      const modelMatch = /"model"\s*:\s*"([^"]*)"/.exec(data)
      if (modelMatch && modelMatch[1] !== publicModelId) {
        out = data.replace(modelMatch[0], () => `"model":"${publicModelId}"`)
      }
      const finishMatch = /"finish_reason"\s*:\s*"([^"]*)"/.exec(data)
      if (finishMatch && finishMatch[1]) {
        state.sawFinish = true
      }
      if (!state.sawToolActivity && data.includes('"tool_calls"')) {
        state.sawToolActivity = true
      }
      const usageFound = extractUsageFromLine(data)
      if (usageFound) {
        state.usageTotal = addUsage(state.usageTotal, usageFound)
        state.sawUsage = true
      }
      let content = ''
      const contentMatch = /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(data)
      let contentFromJson = false
      if (contentMatch) {
        try {
          content = JSON.parse('"' + contentMatch[1] + '"') as string
        } catch {
          content = ''
        }
      } else if (data.includes('"content"')) {
        // `content` may be an array of parts or a {text} object on newer
        // gateways. Fall back to a full parse only for those rare frames so
        // the hot path stays regex-only.
        try {
          const frame = JSON.parse(data) as {
            choices?: { delta?: { content?: unknown } }[]
          }
          content = contentTextOf(frame.choices?.[0]?.delta?.content)
          contentFromJson = content.length > 0
        } catch {
          content = ''
        }
      }
      if (content && seamRef.seam) {
        // Recovery round with prior visible text: run the seam. Replacement
        // semantics turn into an append-only difference so already-emitted
        // text is never un-emitted.
        const seam = seamRef.seam
        const displayed = continuationSeamDisplay(seam, content)
        const emit = displayed.length > emittedRef.length ? displayed.slice(emittedRef.length) : ''
        if (emit !== content) {
          // JSON.stringify(emit) already carries the surrounding quotes —
          // the rewritten frame must stay valid JSON. A function replacer is
          // mandatory: `$&`, `$'` and `` $` `` inside model text are replacement
          // patterns in String.replace and corrupted the frame when passed
          // as a string, silently dropping the recovered answer.
          if (contentMatch) {
            out = out.replace(contentMatch[0], () => `"content":${JSON.stringify(emit)}`)
          } else if (contentFromJson) {
            try {
              const frame = JSON.parse(out) as {
                choices?: { delta?: { content?: unknown } }[]
              }
              const delta = frame.choices?.[0]?.delta
              if (delta) {
                delta.content = emit
                out = JSON.stringify(frame)
              }
            } catch {
              /* keep the raw frame if it cannot be rewritten safely */
            }
          }
        }
        if (emit) {
          emittedRef.length = displayed.length
          state.contentText += emit
        }
      } else if (content) {
        state.contentText += content
      }
      const reasoningMatch = /"(?:reasoning_content|reasoning_text|reasoning|thinking)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(data)
      if (reasoningMatch) {
        try {
          state.reasoningText += JSON.parse('"' + reasoningMatch[1] + '"') as string
        } catch {
          /* malformed escape — the raw value is unusable for continuation */
        }
      }
    }
    queueOut(`data: ${out}\n\n`)
  }

  try {
    if (!upstream.body) {
      throw new Error('The upstream response has no body.')
    }
    reader = upstream.body.getReader()
    activeReader.current = reader
    for (;;) {
      const read = await waitForRead(reader)
      if (read === null) break
      if (read.done) {
        reachedEof = true
        break
      }
      for (const frameData of decoder.push(read.value)) {
        handleFrame(frameData.data)
      }
      flushPending()
      if (sawDone) break
    }
    if (reachedEof || sawDone) {
      for (const frameData of decoder.end()) {
        handleFrame(frameData.data)
      }
      flushPending()
    } else {
      for (const frameData of decoder.endAbrupt()) {
        handleFrame(frameData.data)
      }
      flushPending()
    }
  } catch {
    // The read/write failure taxonomy decides recoverability:
    //  - an UPSTREAM read error (the network drop measured live) is a
    //    recoverable truncation — the recovery loop must try to reopen;
    //  - a WRITE error means the CLIENT is gone (or aborted) — no recovery.
    // clientCancelled/signal.aborted are the only honest "client gone"
    // markers here, so a bare upstream rejection never masquerades as one.
    for (const frameData of decoder.endAbrupt()) {
      try {
        handleFrame(frameData.data)
      } catch {
        /* the client is gone — stop flushing */
      }
    }
    try {
      flushPending()
    } catch {
      /* the client is gone — stop flushing */
    }
    clientGone = clientCancelledRef.value || signal?.aborted === true
  } finally {
    if (!reachedEof) {
      cancelUpstream(signal?.reason)
    }
    if (reader) {
      try {
        reader.releaseLock()
      } catch {
        /* Lock is already released when the stream was cancelled. */
      }
    }
    activeReader.current = null
  }
  return {
    completed: state.sawFinish,
    clientGone,
  }
}

/**
 * The continuity engine: keeps ONE client response open across up to
 * `maxRounds` upstream rounds. Lifecycle guarantees (unchanged from v2.9.1
 * plus recovery):
 *  - client disconnect (signal) or a failed writer cancels the current upstream;
 *  - an idle upstream or a dropped upstream triggers recovery when `reopen`
 *    is configured and the partial answer is text-safe — otherwise the stream
 *    ends honestly (no invented [DONE]);
 *  - the reader lock, timers and writer are released exactly once;
 *  - usage accounting runs exactly once, in the scanner's finally, summing
 *    every round that reported usage.
 */
export const proxyGemoStream = (
  upstream: Response,
  ctx: ExecutionContext,
  onComplete: (usage: UsagePair | null) => Promise<void>,
  options: GemoStreamOptions = {},
): Response => {
  const signal = options.signal
  const idleTimeoutMs = options.idleTimeoutMs ?? UPSTREAM_IDLE_TIMEOUT_MS
  const maxRounds = options.maxRounds ?? 4
  // The live upstream reader of the round in flight (client-abort target).
  const activeReader: { current: ReadableStreamDefaultReader<Uint8Array> | null } = {
    current: null,
  }
  let clientCancelled = false
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
  // A function read keeps TypeScript from narrowing the controller to null
  // after the ReadableStream constructor callback assigns it.
  const currentController = (): ReadableStreamDefaultController<Uint8Array> | null =>
    streamController;

  const cancelUpstream = (reason?: unknown): void => {
    const reader = activeReader.current
    if (!reader) return;
    void reader.cancel(reason).catch(() => undefined);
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
    const state = {
      contentText: '',
      reasoningText: '',
      sawToolActivity: false,
      sawFinish: false,
      heldDone: false,
      usageTotal: { prompt: 0, completion: 0 },
      sawUsage: false,
    }
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let reachedCompletion = false

    const writeChunk = (bytes: Uint8Array): void => {
      if (clientCancelled || signal?.aborted) {
        throw new Error('stream cancelled')
      }
      currentController()?.enqueue(bytes)
    }

    // Round bookkeeping lives in the scanner function scope: the honest
    // close-reason report in `finally` must be able to read both.
    let round = 0
    let closeReason = 'rounds-exhausted'

    try {
      pingTimer = setInterval(() => {
        if (signal?.aborted || clientCancelled) return
        try {
          writeChunk(encoder.encode(': ping\n\n'))
        } catch {
          /* the client is gone — the scanner cleanup closes upstream */
        }
      }, 12_000)

      let roundResponse: Response | null = upstream
      let zeroProgressRetries = 0
      while (
        roundResponse &&
        round < maxRounds &&
        !reachedCompletion &&
        !clientCancelled &&
        !signal?.aborted
      ) {
        round += 1
        const seamRef = {
          seam:
            round > 1 && state.contentText ? createContinuationSeam(state.contentText) : null,
        }
        const emittedRef = { length: 0 }
        const outcome = await streamRound(
          roundResponse,
          {
            idleTimeoutMs,
            signal,
            activeReader,
            clientCancelledRef: { get value() { return clientCancelled } },
            seamRef,
            emittedRef,
            publicModelId: options.publicModelId ?? DEFAULT_MODEL_ID,
            state,
          },
          writeChunk,
        )
        if (outcome.completed) {
          reachedCompletion = true
          break
        }
        if (outcome.clientGone || clientCancelled || signal?.aborted) {
          closeReason = 'client-gone'
          break
        }
        if (state.sawToolActivity) {
          closeReason = 'tool-activity'
          break
        }
        if (!options.reopen || !Array.isArray(options.originalMessages)) {
          closeReason = 'no-reopen'
          break
        }
        if (round >= maxRounds) {
          closeReason = 'rounds-exhausted'
          break
        }

        let nextMessages: unknown[] | null = null
        if (state.contentText.trim().length > 0) {
          nextMessages = [
            ...options.originalMessages,
            { role: 'assistant', content: state.contentText },
            { role: 'user', content: CONTINUATION_USER_INSTRUCTION },
          ]
        } else if (state.reasoningText.trim().length > 0) {
          // The drop happened during the thinking phase: replay the partial
          // reasoning (accepted live by the provider) and continue from there.
          nextMessages = [
            ...options.originalMessages,
            { role: 'assistant', content: '', reasoning_content: state.reasoningText },
            { role: 'user', content: CONTINUATION_USER_INSTRUCTION },
          ]
        } else if (zeroProgressRetries < 1) {
          // Nothing was delivered at all (headers then drop): one plain retry
          // of the original request — no duplication is possible.
          zeroProgressRetries += 1
          nextMessages = [...options.originalMessages]
        }
        if (!nextMessages) {
          closeReason = 'no-continuable-context'
          break
        }
        writeChunk(encoder.encode(`: gemo-continuity round=${round + 1}\n\n`))
        const reopened = await options
          .reopen(nextMessages)
          .catch(() => null as Response | null)
        if (!reopened || !reopened.ok || !reopened.body) {
          closeReason = 'reopen-failed'
          break
        }
        closeReason = 'rounds-exhausted'
        roundResponse = reopened
      }
    } catch {
      /* Recovery bookkeeping never breaks the client stream; the per-round
         scanner already flushed everything it could. */
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      signal?.removeEventListener('abort', onClientAbort)
      if (!reachedCompletion) {
        cancelUpstream(signal?.reason)
      }
      if (!reachedCompletion && !clientCancelled && !signal?.aborted) {
        try {
          currentController()?.enqueue(
            encoder.encode(`: gemo-close reason=${closeReason} rounds=${round}\n\n`),
          )
        } catch {
          /* client already gone */
        }
      }
      // A held lone [DONE] is flushed exactly once at the honest close.
      if (state.heldDone && !reachedCompletion && !clientCancelled && !signal?.aborted) {
        try {
          currentController()?.enqueue(encoder.encode('data: [DONE]\n\n'))
        } catch {
          /* client already gone */
        }
      }
      try {
        currentController()?.close()
      } catch {
        /* client aborted or stream already closed — nothing to write */
      }
      await onComplete(state.sawUsage ? state.usageTotal : null).catch(() => undefined)
    }
  })();
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      ...(options.extraHeaders ?? {}),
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

  // v3.0 — في وضع الضيف (بلا Firebase) يُطبَّق سقف لطيف لكل IP على المسار
  // نفسه كي لا يُستنزف المفتاح العام آلياً؛ المستخدمون المُوثّقون بلا سقف هنا.
  if (user.uid.startsWith('guest:')) {
    const guestLimit = await checkRateLimit(env, request, 'chat-guest', user.uid);
    if (!guestLimit.allowed) {
      return json(
        {
          error: {
            message:
              'Too many requests from this network in a minute. Please slow down and retry shortly.',
            type: 'rate_limited',
            code: 429,
          },
        },
        429,
        { 'Retry-After': String(Math.max(1, guestLimit.retryAfterSeconds)) },
      );
    }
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
  let modelRecord = resolveModelRecord(payload.model);
  const requestedModelId = modelRecord.id;
  let publicModelId = modelRecord.id;
  let upstreamModel = modelRecord.upstream_id;

  // v3.2 — توجيه متعدد المزوّدين: بطاقة النموذج تحدد الـendpoint والمفتاح.
  // Coarena (gpt-6-*) ← GEMO_BASE_URL + GEMO_API_KEY؛
  // ModelScope (deepseek/qwen) ← GEMO_SCOPE_BASE_URL + GEMO_SCOPE_KEY.
  // v3.6.0 — تُحلّ من جديد عند التحويل الطارئ (انظر أدناه)، لذا تُحسب بدالة.
  let modelProvider: ModelProvider = modelRecord.provider;
  let upstreamBaseUrl = '';
  let upstreamApiKey: string | undefined;
  let upstreamSecretName = '';
  const configureUpstream = (record: typeof modelRecord): void => {
    modelRecord = record;
    publicModelId = record.id;
    upstreamModel = record.upstream_id;
    modelProvider = record.provider;
    const scope = modelProvider === 'modelscope';
    upstreamBaseUrl = scope
      ? (env.GEMO_SCOPE_BASE_URL || 'https://api-inference.modelscope.ai/v1')
      : env.GEMO_BASE_URL;
    upstreamApiKey = scope ? env.GEMO_SCOPE_KEY : env.GEMO_API_KEY;
    upstreamSecretName = scope ? 'GEMO_SCOPE_KEY' : 'GEMO_API_KEY';
  };
  configureUpstream(modelRecord);

  if (!upstreamApiKey) {
    return providerErrorResponse({
      kind: 'provider_unconfigured',
      message:
        `The model provider for "${publicModelId}" (${modelProvider}) is not configured on the server ` +
        `(missing ${upstreamSecretName}). Set the Worker secret with ` +
        '`wrangler secret put ' + upstreamSecretName + '` and retry.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  // v3.0 — الحد اليومي (10M توكن/يوم، يتجدد 00:00 UTC): فحص واحد قبل
  // الطلب العلوي — قراءة مفهرسة رخيصة على D1 (مثل فلسفة Google AI Studio)،
  // لا تضيف إلا ملي ثوانٍ قليلة ولا تلمس مسار البث نفسه.
  try {
    const daily = await getDailyLimit(env.DB, user.uid);
    if (daily.exhausted) {
      const hours = Math.floor(daily.resetsInSeconds / 3600);
      const minutes = Math.floor((daily.resetsInSeconds % 3600) / 60);
      return json(
        {
          error: {
            message:
              `You have reached your daily limit of ${daily.limitTokens.toLocaleString('en-US')} tokens ` +
              `on the ${daily.planLabel} plan. Your limit refreshes in ${hours}h ${minutes}m (00:00 UTC). ` +
              'Open Settings → Usage to watch the reset countdown.',
            type: 'daily_limit_reached',
            code: 429,
            resetsInSeconds: daily.resetsInSeconds,
            plan: daily.plan,
            limitTokens: daily.limitTokens,
            usedTokens: daily.usedTokens,
          },
        },
        429,
        { 'Retry-After': String(daily.resetsInSeconds) },
      );
    }
  } catch {
    // D1 unavailable: never block the user on the counter — the honest
    // accounting below still records what it can.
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
  const requestPayload = stripOutputCaps(payload);
  let upstreamBody: Record<string, unknown> = { ...requestPayload, model: upstreamModel };
  let upstreamProtocol = resolveProviderProtocol({ baseUrl: upstreamBaseUrl });
  let upstreamUrl = providerEndpoint(upstreamBaseUrl, upstreamProtocol, 'chat', {
    model: upstreamModel,
    stream: true,
  });
  const rebuildUpstreamRequest = (): void => {
    upstreamBody = { ...requestPayload, model: upstreamModel };
    upstreamProtocol = resolveProviderProtocol({ baseUrl: upstreamBaseUrl });
    upstreamUrl = providerEndpoint(upstreamBaseUrl, upstreamProtocol, 'chat', {
      model: upstreamModel,
      stream: true,
    });
  };
  /** v3.6.0 — الطراز المطلوب أصلاً عندما حدث تحويل طارئ (للترويسة الشفافة). */
  let regionFailoverFrom: string | null = null;
  const failoverHeaders = (): Record<string, string> =>
    regionFailoverFrom ? { 'X-Gemo-Failover': `${regionFailoverFrom} -> ${publicModelId}` } : {};
  const upstreamHeaders = (stream: boolean): Record<string, string> => ({
    Authorization: `Bearer ${upstreamApiKey}`,
    'Content-Type': 'application/json',
    ...(stream ? { Accept: 'text/event-stream' } : {}),
  });

  // Background work (title, memory, compact) is marked by the client. It must
  // never run while a main turn is active for the same user: that keeps the
  // provider quota for the reply the user is waiting on.
  const isBackground = request.headers.get('x-gemo-background') === '1';
  if (isBackground && activeMainTurnsForUser(user.uid) > 0) {
    return providerErrorResponse({
      kind: 'provider_rate_limited',
      message:
        'A main chat turn is active for this user; background work is deferred so it cannot use the provider quota needed by the main reply.',
      status: 429,
      upstreamStatus: 429,
      retryAfterSeconds: 2,
    });
  }
  const retryOptions = isBackground
    ? { maxAttempts: 1, skipDuringCooldown: true }
    : { coordinateCooldown: true };
  if (!isBackground) acquireMainTurn(user.uid);
  let mainReleased = false;
  const releaseMain = (): void => {
    if (mainReleased) return;
    mainReleased = true;
    releaseMainTurn(user.uid);
  };

  const connect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
  let upstreamResponse: Response;
  try {
    const outcome = await fetchUpstreamWithRetry(
      upstreamUrl,
      {
        method: 'POST',
        headers: upstreamHeaders(payload.stream === true),
        body: JSON.stringify(upstreamBody),
        signal: connect.signal,
      },
      retryOptions,
    );
    upstreamResponse = outcome.response;
  } catch {
    connect.cleanup();
    releaseMain();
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
  }

  if (!upstreamResponse.ok) {
    let text = await upstreamResponse.text().catch(() => null);
    const firstText = text;
    // v3.6.0 — تحوّل طارئ شفاف عند سياسة مناطق المزوّد: Smart Placement لا يضمن
    // الخروج من منطقة مسموحة (أول طلب من كل colo ينفّذ عند المستخدم)، فكان
    // المستخدم قرب منطقة محجوبة يحصل على خطأ صريح على الطراز الافتراضي. يُعاد
    // الطلب مرة واحدة على النموذج الشقيق من المزوّد الآخر قبل كتابة أي بايت
    // للعميل؛ الإطارات والترويسة تحمل الطراز الفعلي فلا يُنسب الرد لطراز لم يجبه.
    const regionBlocked =
      /model_region_restricted|not available in your country or region/i.test(text ?? '');
    const fallback = regionBlocked ? resolveRegionFallback(modelRecord) : null;
    if (fallback) {
      configureUpstream(fallback);
      const fallbackConfigured = Boolean(
        fallback.provider === 'modelscope' ? env.GEMO_SCOPE_KEY : env.GEMO_API_KEY,
      );
      if (fallbackConfigured) {
        rebuildUpstreamRequest();
        try {
          const retryConnect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
          const outcome = await fetchUpstreamWithRetry(
            upstreamUrl,
            {
              method: 'POST',
              headers: upstreamHeaders(payload.stream === true),
              body: JSON.stringify(upstreamBody),
              signal: retryConnect.signal,
            },
            retryOptions,
          );
          retryConnect.cleanup();
          if (outcome.response.ok) {
            upstreamResponse = outcome.response;
            regionFailoverFrom = requestedModelId;
            text = null;
          } else {
            // The fallback refused too: report the original (region) reason — it is the honest one.
            text = firstText;
          }
        } catch {
          // fall through to the honest provider error below
        }
      }
    }
    if (upstreamResponse.ok && regionFailoverFrom) {
      // served by the fallback — continue into the normal streaming path
    } else {
      connect.cleanup();
      releaseMain();
      return providerErrorResponse(
        classifyUpstreamFailure(upstreamResponse.status, text, {
          retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
        }),
      );
    }
  }

  if (payload.stream === true) {
    const contentType = (upstreamResponse.headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const text = await upstreamResponse.text().catch(() => null);
      const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text);
      connect.cleanup();
      releaseMain();
      return providerErrorResponse(
        classifyUpstreamFailure(effectiveStatus, text, {
          retryAfterSeconds: readRetryAfterSeconds(upstreamResponse),
        }),
      );
    }
    // The stream owns its own per-read timeout; the connect timeout is done.
    connect.cleanup();
    // v2.12 — reopen: seamless recovery rounds for mid-stream drops. A failed
    // reopen returns null and the stream closes honestly with the partial
    // answer already delivered (no JSON error mid-stream).
    const reopen = (messages: unknown[]): Promise<Response | null> => {
      const retryConnect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
      return fetchUpstreamWithRetry(
        upstreamUrl,
        {
          method: 'POST',
          headers: upstreamHeaders(true),
          body: JSON.stringify({ ...upstreamBody, messages }),
          signal: retryConnect.signal,
        },
        retryOptions,
      )
        .then((outcome) => {
          const response = outcome.response;
          if (!response.ok) return null;
          const type = (response.headers.get('Content-Type') ?? '').toLowerCase();
          if (!type.includes('text/event-stream')) return null;
          return response;
        })
        .catch(() => null as Response | null)
        .finally(() => retryConnect.cleanup());
    };
    try {
      return proxyGemoStream(
        upstreamResponse,
        ctx,
        (usage) => {
          releaseMain();
          return record(usage);
        },
        {
          signal: request.signal,
          reopen,
          originalMessages: payload.messages,
          publicModelId,
          ...(regionFailoverFrom
            ? { extraHeaders: { 'X-Gemo-Failover': `${regionFailoverFrom} -> ${publicModelId}` } }
            : {}),
        },
      );
    } catch (error) {
      releaseMain();
      throw error;
    }
  }

  // Non-stream: the connect signal stays linked to the client until the body
  // is fully read, so a client abort cancels the upstream body read too.
  let text: string;
  try {
    text = await upstreamResponse.text();
  } catch {
    connect.cleanup();
    releaseMain();
    if (request.signal.aborted) return errorPayload('Request cancelled', 'cancelled', 499);
    if (connect.timedOut()) {
      return providerErrorResponse({
        kind: 'provider_error',
        message:
          'The model provider stopped answering before the response completed (body timeout). This is a provider-connectivity problem, not your Gemo session.',
        status: 502,
        upstreamStatus: 0,
      });
    }
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider stopped answering before the response completed. This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  }
  connect.cleanup();
  releaseMain();
  const usage = extractUsageFromBody(text);
  await record(usage);
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    parsed.model = publicModelId;
    return json(parsed, upstreamResponse.status, failoverHeaders());
  } catch {
    /* keep the upstream body untouched when it is not JSON */
    return new Response(text, {
      status: upstreamResponse.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...failoverHeaders() },
    });
  }
};
