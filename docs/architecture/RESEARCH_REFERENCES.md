# Gemo AI — Research References

Date: 2026-12-15

Only public documentation is cited. No private implementation is claimed, and no benchmark is
invented. Each entry records the source, the principle, why it applies to Gemo, what was
adapted, the limitation, and where the principle is implemented and tested.

---

## R1 — Streaming chat completions over SSE

Source: DeepSeek API Docs, *Chat Completions API* —
https://api-docs.deepseek.com/api/create-chat-completion

Principle: with `stream: true`, partial message deltas are sent as data-only server-sent events
and the stream is terminated by `data: [DONE]`.

Applies to Gemo: the browser must show text as it arrives, not after the full answer.

Adapted: Gemo decodes bytes incrementally, keeps a carry buffer for split lines and split UTF-8
characters, and treats `[DONE]` as a transport marker, not as proof of completion.

Limitation: `[DONE]` is a convention of OpenAI-compatible APIs. Other protocols (for example the
DeepSeek Responses API) end with a typed event and no `[DONE]`.

Implementation: `src/engine/sse.ts`, `src/engine/provider/openai.ts`.
Tests: `tests/engine.test.mjs` — split UTF-8, CRLF, multi-line data, clean and abrupt EOF.

---

## R2 — Usage reporting in streams

Source: DeepSeek API Docs, *Chat Completions API* (`stream_options.include_usage`) —
https://api-docs.deepseek.com/api/create-chat-completion

Principle: when `include_usage` is true, every chunk carries a `usage` field that is null except
on the last chunk; the last chunk before `[DONE]` carries the totals.

Applies to Gemo: the UI shows real token usage, and the Worker records it.

Adapted: the adapter requests `include_usage`, reads the last non-null usage, and marks it
`estimated: false`. Local estimates are marked `estimated: true`.

Limitation: not every OpenAI-compatible provider supports `stream_options`; some reject it.
Gemo's legacy capability cache already tracks this; the new adapter currently always sends it.

Implementation: `src/engine/provider/openai.ts` (`toUsage`).
Tests: `tests/engine.test.mjs` — provider usage is surfaced with `estimated: false`.

---

## R3 — Tool calls as structured function calls

Sources:
- DeepSeek API Docs, *Tool Calls* — https://api-docs.deepseek.com/guides/tool_calls
- MiniMax API Docs, *Tool Use & Interleaved Thinking* —
  https://platform.minimax.io/docs/guides/text-m2-function-call
- MiniMax API Docs, *Text Generation V2* (`/v1/text/chatcompletion_v2`) —
  https://platform.minimax.io/docs/api-reference/text-post

Principle: tools are declared with a name, a description and a JSON Schema; the model returns
`tool_calls` with an `id`, a `function.name` and `function.arguments` as a JSON string; results
return as messages correlated by that id.

Applies to Gemo: tools are capabilities of the chat app, not agents. The model decides when to
call one.

Adapted: Gemo validates the arguments against the declared schema before execution, checks
permissions, applies a timeout, and returns a failure to the model as an error message.

Limitation: the documentation describes the wire format, not a validation policy. Gemo's policy
(reject, never guess) is a product decision.

Implementation: `src/engine/tools/schema.ts`, `src/engine/tools/executor.ts`,
`src/engine/tools/registry.ts`.
Tests: `tests/engine.test.mjs` — invalid JSON, schema issues, unknown tool, permission denial,
timeout, parallel order.

---

## R4 — Streaming tool-call deltas

Source: MiniMax API Docs, *Tool Use & Interleaved Thinking* (streamed `tool_calls` with `index`)
— https://platform.minimax.io/docs/guides/text-m2-function-call

Principle: in a stream, a tool call arrives in fragments. `index` identifies the call, `id` and
`name` may arrive once, and `arguments` arrives in pieces that must be concatenated.

Applies to Gemo: a long argument string can be split across many chunks.

Adapted: the adapter keeps a map keyed by `index`, appends argument fragments, and emits a
`tool_call.completed` event only after the round's finish reason confirms the round is complete.
A truncated round never executes tools.

Limitation: providers differ on whether `index` is always present. The adapter falls back to the
current map size, which is correct only for sequential calls.

Implementation: `src/engine/provider/openai.ts`, `src/engine/chatEngine.ts`.
Tests: `tests/engine.test.mjs` — arguments split across two frames are reassembled.

---

## R5 — Context caching and prefix stability

Source: DeepSeek API Docs, *Context Caching* — https://api-docs.deepseek.com/guides/kv_cache

Principle: caching is automatic; a later request hits the cache only when it fully matches a
cached prefix unit. Stable prefixes are cheaper than reordered ones.

Applies to Gemo: the system prompt and tool definitions are large and repeated on every turn.

Adapted: the context builder keeps a stable order (system, then history, then the current user
message) and drops whole messages from the oldest end, so the remaining prefix stays stable.
Tool definitions are dropped before history when the budget is tight, because history carries
the conversation.

Limitation: Gemo cannot observe cache hits for every provider. Only provider-reported
`cachedInputTokens` is treated as fact.

Implementation: `src/engine/context/budget.ts`.
Tests: `tests/engine.test.mjs` — history dropped whole, tool results truncated, estimate marked.

---

## R6 — Billed usage includes tool rounds

Source: DeepSeek API Docs, *Web Tools* (usage is summed over inference steps) —
https://api-docs.deepseek.com/guides/web_tools

Principle: the reported usage covers the whole request, including every inference step of a
multi-round tool turn.

Applies to Gemo: a tool round is another model call and costs tokens.

Adapted: the engine sums usage across rounds and emits a cumulative `usage.updated`. It never
claims that tool use is free.

Limitation: providers that do not report usage per round cannot be summed exactly; Gemo then
shows only the last reported value.

Implementation: `src/engine/chatEngine.ts` (`addUsage`).
Tests: `tests/engine.test.mjs` — two rounds sum to 30 input and 11 output tokens.

---

## R7 — Reasoning is a separate channel

Sources:
- MiniMax API Docs, *Create Chat Completion* (OpenAI-compatible; `reasoning_content`) —
  https://platform.minimax.io/docs/api-reference/text-chat-openai
- DeepSeek API Docs, *Messages API* (`output_tokens_details.thinking_tokens`) —
  https://api-docs.deepseek.com/api/create-message

Principle: reasoning text is returned separately from visible content, and thinking tokens are
already included in output tokens.

Applies to Gemo: the UI has a reasoning view, and usage must not double-count.

Adapted: `reasoning.delta` is a distinct protocol event; `reasoningTokens` is a subset of
`outputTokens`.

Limitation: not every model exposes reasoning. The capability flag is declared per adapter and
is not guessed.

Implementation: `src/engine/protocol.ts`, `src/engine/provider/openai.ts`.
Tests: covered by the protocol validation test; a dedicated reasoning test is not yet written.

---

## R8 — Provider errors are data, not exceptions to hide

Source: DeepSeek API Docs, *Chat Completions API* (error object with `message`, `type`, `code`)
— https://api-docs.deepseek.com/api/create-chat-completion

Principle: errors carry a machine-readable type and a human message.

Applies to Gemo: the UI must show an honest reason, and retry only when retrying can help.

Adapted: HTTP status and error body are mapped to a small code set with a `retryable` flag.

Limitation: providers use different type strings; the mapping is by HTTP status first.

Implementation: `src/engine/errors.ts`.
Tests: `tests/engine.test.mjs` — HTTP 429 becomes `rate_limit` with `retryable: true`.

---

## What was not adopted

- MiniMax is not used as a model provider. Its documentation is used only for protocol shape.
- No claim is made about MiniMax or DeepSeek internal architecture.
- No performance number is claimed. The engine adds no artificial delay; latency was not
  measured in this phase.
