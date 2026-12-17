/**
 * worker/src/responses.ts — Responses API ⇄ Chat Completions bridge (v2.10).
 *
 * The Jarvis channel (https://jarvisai.to/v1 — the gateway behind the
 * GPT-6.1 Sol / GPT-6 Astra / GPT-6.3 Astra models) speaks ONLY the OpenAI
 * Responses API at POST /responses, in streaming mode only (verified live:
 * chat/completions → 400 "unsupported_endpoint", stream:false → 400
 * "stream_required"). The Worker keeps its public API unchanged — the SPA
 * keeps talking chat-completions to /v1/chat/completions — and this module
 * owns both directions of the translation:
 *
 *   1. chatToResponsesRequest — request body translation (pure).
 *   2. createResponsesFrameConverter — SSE event translation, one Responses
 *      frame in, zero or more chat-completions data frames out (pure, state
 *      per connection), mirroring the event vocabulary of the official
 *      Responses streaming API and of the live gateway.
 *   3. assembleResponsesStream — buffer a whole Responses SSE stream into
 *      one non-streaming chat-completions JSON (for the client's hidden
 *      auxiliary calls that still send stream:false).
 *
 * Message/item shapes are shared with the SPA engine through
 * src/engine/provider/responsesWire.ts — one converter, no drift.
 */
import {
  responsesInputItems,
  responsesInstructions,
  responsesReasoning,
  responsesTools,
  type WireChatMessage,
} from '../../src/engine/provider/responsesWire';
import { SseDecoder } from '../../src/engine/sse';

/** A chat-completions request body exactly as the SPA sends it. */
export type ChatCompletionsPayload = {
  model?: string;
  messages?: unknown;
  tools?: unknown;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  [key: string]: unknown;
};

/**
 * Translate one chat-completions request body into a Responses request body.
 * `stream` is always true: the gateway answers in streaming mode only. When
 * the client asked for a non-streaming reply, the caller buffers the stream
 * back together with assembleResponsesStream.
 */
export const chatToResponsesRequest = (
  payload: ChatCompletionsPayload,
  upstreamModel: string
): Record<string, unknown> => {
  const messages = Array.isArray(payload.messages)
    ? (payload.messages as WireChatMessage[])
    : [];
  const body: Record<string, unknown> = {
    model: upstreamModel,
    input: responsesInputItems(messages),
    stream: true,
  };
  const instructions = responsesInstructions(messages);
  if (instructions) {
    body.instructions = instructions;
  }
  const tools = responsesTools(payload.tools);
  if (tools) {
    body.tools = tools;
    body.tool_choice = typeof payload.tool_choice === 'string' ? payload.tool_choice : 'auto';
  }
  if (typeof payload.temperature === 'number') {
    body.temperature = payload.temperature;
  }
  if (typeof payload.top_p === 'number') {
    body.top_p = payload.top_p;
  }
  if (typeof payload.parallel_tool_calls === 'boolean') {
    body.parallel_tool_calls = payload.parallel_tool_calls;
  }
  Object.assign(body, responsesReasoning(payload));
  return body;
};

export type ChatWireFrame = {
  /** chat-completions data frames to write to the client. */
  frames: string[];
  /** true when the Responses stream reached its terminal event ([DONE] follows). */
  done: boolean;
  /** Extracted usage (terminal frame) for honest accounting. */
  usage: { prompt: number; completion: number } | null;
};

const emptyResult = (): ChatWireFrame => ({ frames: [], done: false, usage: null });

/**
 * Per-connection SSE translator. Feed each decoded SSE frame's event name and
 * data; receive the chat-completions frames to forward. Pure aside from the
 * state the closure owns.
 */
export const createResponsesFrameConverter = (publicModelId: string) => {
  const toolIndexByItemId = new Map<string, number>();
  let sawFunctionCall = false;
  let created = Math.floor(Date.now() / 1000);
  let responseId = '';

  const toolIndexOf = (itemId: string): number => {
    let index = toolIndexByItemId.get(itemId);
    if (index === undefined) {
      index = toolIndexByItemId.size;
      toolIndexByItemId.set(itemId, index);
    }
    return index;
  };

  const chunk = (
    delta: Record<string, unknown>,
    finishReason?: string | null,
    usage?: Record<string, unknown>
  ): string => {
    const choice: Record<string, unknown> = { index: 0, delta };
    if (finishReason !== undefined && finishReason !== null) {
      choice.finish_reason = finishReason;
    }
    return JSON.stringify({
      id: responseId || 'chatcmpl-responses',
      object: 'chat.completion.chunk',
      created,
      model: publicModelId,
      choices: [choice],
      ...(usage ? { usage } : {}),
    });
  };

  return (eventName: string, data: string): ChatWireFrame => {
    if (!data || data === '[DONE]') {
      return emptyResult();
    }
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return emptyResult();
    }
    const type = typeof event.type === 'string' ? event.type : eventName;
    switch (type) {
      case 'response.output_text.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta) {
          return { frames: [chunk({ content: delta })], done: false, usage: null };
        }
        return emptyResult();
      }
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta) {
          // The SPA's chat adapter normalizes reasoning_content natively.
          return { frames: [chunk({ reasoning_content: delta })], done: false, usage: null };
        }
        return emptyResult();
      }
      case 'response.output_item.added': {
        const item = event.item as { type?: string; call_id?: string; name?: string } | undefined;
        if (item?.type === 'function_call') {
          sawFunctionCall = true;
          const index = toolIndexOf(typeof event.item_id === 'string' ? event.item_id : '');
          return {
            frames: [
              chunk({
                tool_calls: [
                  {
                    index,
                    id: item.call_id ?? '',
                    type: 'function',
                    function: { name: item.name ?? '', arguments: '' },
                  },
                ],
              }),
            ],
            done: false,
            usage: null,
          };
        }
        return emptyResult();
      }
      case 'response.function_call_arguments.delta': {
        const delta = event.delta;
        if (typeof delta === 'string' && delta) {
          sawFunctionCall = true;
          const index = toolIndexOf(typeof event.item_id === 'string' ? event.item_id : '');
          return {
            frames: [
              chunk({
                tool_calls: [{ index, function: { arguments: delta } }],
              }),
            ],
            done: false,
            usage: null,
          };
        }
        return emptyResult();
      }
      case 'response.completed': {
        const response = (event.response ?? {}) as {
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            input_tokens_details?: { cached_tokens?: number | null };
            output_tokens_details?: { reasoning_tokens?: number | null };
          };
        };
        const usage = response.usage;
        const prompt = typeof usage?.input_tokens === 'number' ? usage.input_tokens : 0;
        const completion = typeof usage?.output_tokens === 'number' ? usage.output_tokens : 0;
        const usageWire = {
          prompt_tokens: prompt,
          completion_tokens: completion,
          ...(typeof usage?.input_tokens_details?.cached_tokens === 'number'
            ? { prompt_tokens_details: { cached_tokens: usage.input_tokens_details.cached_tokens } }
            : {}),
          ...(typeof usage?.output_tokens_details?.reasoning_tokens === 'number'
            ? {
                completion_tokens_details: {
                  reasoning_tokens: usage.output_tokens_details.reasoning_tokens,
                },
              }
            : {}),
        };
        return {
          frames: [chunk({}, sawFunctionCall ? 'tool_calls' : 'stop', usageWire)],
          done: true,
          usage: { prompt, completion },
        };
      }
      case 'response.incomplete': {
        return { frames: [chunk({}, 'length')], done: true, usage: null };
      }
      case 'response.failed':
      case 'error': {
        const error = (event.error ?? {}) as { message?: string };
        const response = (event.response ?? {}) as { error?: { message?: string } | null };
        const message =
          error.message ?? response.error?.message ?? 'The upstream Responses stream failed.';
        // The SPA chat adapter turns chunk.error into a provider error.
        return {
          frames: [JSON.stringify({ error: { message } })],
          done: true,
          usage: null,
        };
      }
      case 'response.created': {
        const response = (event.response ?? {}) as { id?: string; created_at?: number };
        if (typeof response.id === 'string' && response.id) {
          responseId = response.id;
        }
        if (typeof response.created_at === 'number') {
          created = response.created_at;
        }
        return emptyResult();
      }
      default:
        return emptyResult();
    }
  };
};

type AssembledCall = { id: string; name: string; arguments: string };

type AssembledState = {
  content: string;
  reasoning: string;
  toolCalls: AssembledCall[];
  usage: { prompt: number; completion: number } | null;
  failed: string | null;
};

/**
 * Buffer a whole Responses SSE stream into one chat-completions JSON body —
 * for the client's hidden auxiliary calls (titles, memory extraction) that
 * still send stream:false. The upstream is always streamed (gateway rule),
 * so non-streaming replies are assembled here, honestly and completely.
 */
export const assembleResponsesStream = async (
  upstream: Response,
  publicModelId: string,
  timeoutMs: number
): Promise<{ ok: true; body: string } | { ok: false; status: number; body: string }> => {
  const decoder = new SseDecoder();
  const converter = createResponsesFrameConverter(publicModelId);
  const state: AssembledState = {
    content: '',
    reasoning: '',
    toolCalls: [],
    usage: null,
    failed: null,
  };

  const absorb = (result: ChatWireFrame): boolean => {
    if (result.usage) {
      state.usage = result.usage;
    }
    for (const frame of result.frames) {
      let parsed: {
        choices?: {
          delta?: {
            content?: string;
            reasoning_content?: string;
            tool_calls?: {
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }[];
          };
        }[];
        error?: { message?: string };
      };
      try {
        parsed = JSON.parse(frame);
      } catch {
        continue;
      }
      if (parsed.error?.message) {
        state.failed = parsed.error.message;
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      if (typeof delta?.content === 'string') {
        state.content += delta.content;
      }
      if (typeof delta?.reasoning_content === 'string') {
        state.reasoning += delta.reasoning_content;
      }
      for (const call of delta?.tool_calls ?? []) {
        const index = typeof call.index === 'number' ? call.index : state.toolCalls.length;
        while (state.toolCalls.length <= index) {
          state.toolCalls.push({ id: '', name: '', arguments: '' });
        }
        if (call.id) {
          state.toolCalls[index].id = call.id;
        }
        if (call.function?.name) {
          state.toolCalls[index].name = call.function.name;
        }
        if (call.function?.arguments) {
          state.toolCalls[index].arguments += call.function.arguments;
        }
      }
    }
    return result.done;
  };

  try {
    if (!upstream.body) {
      return { ok: false, status: 502, body: 'The upstream response has no body.' };
    }
    const reader = upstream.body.getReader();
    const deadline = Date.now() + timeoutMs;
    let reachedEnd = false;
    while (!reachedEnd) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('timeout');
      }
      const read = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), remaining)
        ),
      ]);
      if (read.done) {
        for (const frame of decoder.end()) {
          reachedEnd = absorb(converter(frame.event, frame.data)) || reachedEnd;
        }
        break;
      }
      for (const frame of decoder.push(read.value)) {
        if (absorb(converter(frame.event, frame.data))) {
          reachedEnd = true;
          break;
        }
      }
    }
  } catch {
    state.failed = state.failed ?? 'The upstream stream ended before the response completed.';
  }

  if (state.failed) {
    return { ok: false, status: 502, body: JSON.stringify({ error: { message: state.failed } }) };
  }

  const message: Record<string, unknown> = { role: 'assistant', content: state.content };
  if (state.reasoning) {
    message.reasoning_content = state.reasoning;
  }
  if (state.toolCalls.length > 0) {
    message.tool_calls = state.toolCalls.map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: call.arguments },
    }));
  }
  const body = JSON.stringify({
    id: 'chatcmpl-responses',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: publicModelId,
    choices: [
      { index: 0, message, finish_reason: state.toolCalls.length > 0 ? 'tool_calls' : 'stop' },
    ],
    ...(state.usage
      ? { usage: { prompt_tokens: state.usage.prompt, completion_tokens: state.usage.completion } }
      : {}),
  });
  return { ok: true, body };
};
