# Gemo AI — Protocols and Contracts

Version: `gemo.stream/1`
Status: implemented in `src/engine/protocol.ts` and covered by `tests/engine.test.mjs`.

---

## 1. Stream protocol

Every event has:

| Field | Type | Rule |
|---|---|---|
| `type` | string | one of the types below |
| `requestId` | string | same for the whole request |
| `seq` | integer | starts at 1, +1 per event |
| `at` | number | epoch milliseconds |

### Event types

| Type | Extra fields | Meaning |
|---|---|---|
| `request.accepted` | — | the engine accepted the turn |
| `stream.started` | `protocol`, `model` | the stream is open |
| `message.started` | `messageId` | a new assistant message (one per round) |
| `text.delta` | `messageId`, `text` | visible text |
| `reasoning.delta` | `messageId`, `text` | reasoning text, only when the provider supports it and the user allows it |
| `tool_call.started` | `callId`, `name` | the model began a tool call |
| `tool_call.arguments.delta` | `callId`, `delta` | partial JSON arguments |
| `tool_call.completed` | `callId`, `name`, `arguments` | the round finished and the call is complete |
| `tool.execution.started` | `callId`, `name` | execution began |
| `tool.execution.completed` | `callId`, `name`, `output`, `durationMs` | execution succeeded |
| `tool.execution.failed` | `callId`, `name`, `code`, `message`, `durationMs` | execution failed, timed out or was rejected |
| `usage.updated` | `usage`, `estimated` | token usage; `estimated` is false only for provider-reported values |
| `message.completed` | `messageId`, `stopReason`, `text` | the assistant message is final |
| `stream.completed` | `rounds` | terminal: the turn completed |
| `stream.failed` | `code`, `message`, `retryable` | terminal: the turn failed |
| `stream.cancelled` | `reason` | terminal: the client cancelled |

### Ordering contract

1. `request.accepted` is first.
2. `stream.started` follows it.
3. `message.started` opens each round.
4. `tool_call.completed` is emitted only after the provider finished the round with
   `finish_reason: tool_calls`. A truncated round never produces it.
5. `tool.execution.*` events carry the same `callId` as their `tool_call.*` events.
6. `message.completed` closes the round.
7. Exactly one terminal event ends the stream. Nothing follows it.
8. `seq` has no gaps.

`validateStream(events)` checks rules 1–8 and returns every issue it finds.

### Stop reasons

| Value | Meaning |
|---|---|
| `end_turn` | the model finished its answer |
| `tool_use` | the model asked for tools and the round budget ended |
| `max_tokens` | the provider cut the answer at its output limit |
| `content_filter` | the provider filtered the content |
| `interrupted` | the stream ended without a finish reason |

---

## 2. Provider adapter contract

```ts
type ProviderAdapter = {
  id: string
  capabilities(model: string): ProviderCapabilities
  stream(request: ProviderRequest): AsyncGenerator<ProviderEvent>
}
```

- `stream` yields `text.delta`, `reasoning.delta`, `tool_call.delta`, `usage` and exactly one
  final `finish`.
- `stream` throws `EngineError` on transport, HTTP or protocol failure.
- `stream` honours `request.signal` and stops promptly.
- Capabilities are declared, not assumed. `streaming: false` means the adapter refuses to stream.

The OpenAI-compatible adapter (`src/engine/provider/openai.ts`) is the only implementation today.
It sends `stream: true` and `stream_options: { include_usage: true }`, reads SSE frames, assembles
tool-call deltas by index, and maps `finish_reason` to the engine's finish values.

---

## 3. Tool contract

```ts
type ToolDefinition = {
  id: string                 // stable, never reused
  name: string               // unique, model-facing
  description: string
  inputSchema: Record<string, unknown>  // JSON Schema subset
  permissions: ToolPermission[]
  timeoutMs: number
  parallelSafe: boolean
  execute(input, context): Promise<string>
}
```

Guarantees enforced by `src/engine/tools/executor.ts`:

- unknown tool → `rejected`
- missing permission → `rejected`
- invalid JSON → `rejected`
- schema mismatch → `rejected`
- timeout → `timeout`
- thrown error → `failed`
- abort → `cancelled`

Every call produces exactly one result with the same `callId`. A failure is returned to the
model as `ERROR: <message>` in a `role: "tool"` message; it is never turned into a success.

---

## 4. Error contract

`EngineError` carries `code`, `message`, `retryable` and an optional `status`. The code set is
listed in `TARGET_ARCHITECTURE.md` §8. HTTP mapping:

| Status | Code |
|---|---|
| 401, 403 | `auth` |
| 429 | `rate_limit` (retryable) |
| 400, 422 | `protocol` |
| 413 | `context_overflow` |
| 5xx | `provider_unavailable` (retryable) |

---

## 5. Usage contract

```ts
type Usage = {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  reasoningTokens?: number
}
```

- Provider-reported usage is exact and emitted with `estimated: false`.
- Local estimates are emitted with `estimated: true` and are never presented as provider usage.
- `reasoningTokens` is a subset of `outputTokens`; it is never added on top.
- Tool definitions, tool arguments and tool results are billed by the provider. The engine does
  not claim that tool use is free.

---

## 6. HTTP API (existing, unchanged in this phase)

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/healthz` | GET | no | liveness |
| `/version` | GET | no | build identity |
| `/v1/firebase-config` | GET | no | Firebase web config |
| `/v1/models` | GET | yes | model list |
| `/v1/chat/completions` | POST | yes | chat proxy (stream and non-stream) |
| `/v1/me` | POST | yes | identity sync |
| `/v1/quota` | GET | yes | usage window |
| `/v1/flags` | GET | yes | feature flags |
| `/v1/browser-run` | POST | yes | Browser Run proxy |
| `/v1/provider-test` | POST | optional | provider reachability |
| `/v1/admin/flags` | GET/POST/DELETE | admin token | flag admin |

The new engine does not change these routes. It changes how the client consumes the stream once
the cutover is done.
