# Gemo AI — Target Architecture

Date: 2026-12-15
Status: the engine core is implemented and tested. The store and UI cutover is not complete.
This document separates what exists from what is planned. Do not read a plan as a fact.

---

## 1. Principles

1. One authoritative implementation per responsibility.
2. The chat engine owns the turn. It has no React, no store and no UI state.
3. Provider dialects live in provider adapters, never in the engine.
4. Model-generated tool arguments are untrusted input and are validated before execution.
5. A provider end-of-stream is not a completion. Completion comes from a finish reason.
6. A failed tool is reported as a failure, never as a successful result.
7. Token counts from the provider are exact; local counts are estimates and are labelled.
8. The frontend keeps its visual identity. Only its backend integration changes.

---

## 2. Target directory tree (implemented part marked with *)

```
src/
  engine/                        * provider-independent chat core
    protocol.ts                  * versioned stream event schema + validation
    sse.ts                       * single SSE decoder (bytes -> frames)
    errors.ts                    * normalized error taxonomy
    provider/
      types.ts                   * adapter interface + capability model
      openai.ts                  * OpenAI-compatible adapter
    tools/
      types.ts                   * tool contract
      schema.ts                  * argument parsing + JSON Schema validation
      registry.ts                * single authoritative tool registry
      executor.ts                * validated, permissioned, timed execution
    context/
      budget.ts                  * context selection + token budget
    chatEngine.ts                * the turn loop
    index.ts                     * public surface
  services/                      existing app services (migration in progress)
    api/                         transport and legacy provider stream
    chat/                        store, persistence, UI-facing state
    tools/                       legacy tool runtime (to be removed after cutover)
    providers/                   provider catalog and capability cache
    tokens/                      legacy budget helpers (to be merged)
  components/                    UI (unchanged)
  app/                           shell and routing (unchanged)
worker/src/                      edge proxy (phased rewrite)
```

Dependency direction:

```
components -> services/chat -> engine -> provider adapter -> network
worker/src  -> upstream provider (no dependency on src/)
```

The engine must never import from `src/services/` or `src/components/`. This is enforced by
review, not yet by a lint rule.

---

## 3. Responsibilities

| Module | Owns | Must not own |
|---|---|---|
| `engine/protocol.ts` | event schema, sequence rules, terminal rules | transport, UI |
| `engine/sse.ts` | byte-to-frame decoding | provider JSON meaning |
| `engine/provider/openai.ts` | request shape, wire parsing, finish mapping, usage fields | tool execution, UI |
| `engine/tools/*` | tool contract, validation, permissions, timeouts, correlation | model calls |
| `engine/context/budget.ts` | what enters the request, truncation, estimate report | persistence |
| `engine/chatEngine.ts` | one turn: stream, tool rounds, terminal event | rendering, storage |
| `services/chat` | conversation state, persistence, UI projection | provider protocol |
| `worker/src` | auth, proxy, usage, edge policy | chat turn logic |

---

## 4. Request lifecycle

1. UI calls the chat service with the conversation and the user message.
2. The service prepares context with `prepareContext` (budget, truncation, tool specs).
3. The service calls `runChat` with an adapter, the prepared messages, the registry and an
   `AbortSignal`.
4. The engine emits `request.accepted`, `stream.started`, then one `message.started` per round.
5. Text and reasoning deltas are forwarded as they arrive. No artificial delay is added.
6. Tool-call deltas are assembled per index. A call is emitted as `tool_call.completed` only
   when the round finished with `tool_calls`.
7. The executor validates and runs the calls. Each call produces exactly one result event.
8. Results are appended as `role: "tool"` messages and the next round starts.
9. The turn ends with exactly one of `stream.completed`, `stream.failed`, `stream.cancelled`.

---

## 5. Streaming lifecycle

```
request.accepted
stream.started
  message.started
  text.delta* | reasoning.delta*
  tool_call.started -> tool_call.arguments.delta* -> tool_call.completed
  tool.execution.started -> tool.execution.completed | tool.execution.failed
  usage.updated*
  message.completed
  (next round, or)
stream.completed | stream.failed | stream.cancelled
```

Rules:

- `seq` increases by one. A gap is a protocol error.
- Exactly one terminal event. Nothing follows it.
- `stream.failed` is used for provider, transport and protocol failures.
- `stream.cancelled` is used for client cancellation, including cancellation during a tool run.
- A partial answer is kept in the events already emitted; it is never relabelled as complete.

---

## 6. Tool execution lifecycle

```
model requests call
  -> registry lookup        (unknown -> rejected)
  -> permission check       (missing -> rejected)
  -> JSON parse             (invalid -> rejected)
  -> schema validation      (issues -> rejected)
  -> execute with timeout   (timeout -> timeout, throw -> failed)
  -> one result per callId
  -> result or error text returned to the model
```

Parallel execution happens only when every tool in the batch declares `parallelSafe`. Results
keep declaration order, not completion order.

---

## 7. Persistence lifecycle

Unchanged in this phase. Conversations live in IndexedDB (`src/services/chat/db.ts`); usage
windows live in D1 (`migrations/0002_usage_windows.sql`). The engine is stateless: it receives
messages and returns events. Persistence stays in the service layer.

---

## 8. Error model

| Code | Meaning | Retryable |
|---|---|---|
| `auth` | provider rejected the key | no |
| `rate_limit` | provider asked to slow down | yes |
| `provider_unavailable` | network or 5xx | yes |
| `timeout` | connect or idle timeout | yes |
| `protocol` | malformed stream or request | no |
| `cancelled` | client aborted | no |
| `context_overflow` | request too large | no |
| `tool_unknown` | model called an unregistered tool | no |
| `tool_invalid_arguments` | arguments failed validation | no |
| `tool_timeout` | tool exceeded its budget | no |
| `tool_failed` | tool threw | no |
| `internal` | unexpected engine fault | no |

The engine never swallows an error. Every failure becomes a terminal event with a code.

---

## 9. Security boundaries

- Provider keys stay in the Worker. The engine runs in the browser with the user's session and
  never stores a provider secret.
- Tool permissions are granted per request. A tool outside the granted set is refused before
  execution.
- Model-generated arguments are parsed and validated; they are never evaluated as code.
- Tool output is data. It is truncated by the budget module before it re-enters the model.
- The Worker does not trust client-supplied user ids, roles or usage values.
- The Worker has no internal rate limiter by product decision (see audit F7). This is explicit,
  not accidental.

---

## 10. Migration status

| Phase | Status |
|---|---|
| 1. Repository audit | done — `REPOSITORY_AUDIT.md` |
| 2. Architecture design | done — this document |
| 3. Protocols and contracts | done — `PROTOCOLS.md` |
| 4. Engine implementation | done — `src/engine/`, 20 tests |
| 5. Frontend cutover to the engine | done — see `PHASE2_INTEGRATION.md` |
| 6. Data and infrastructure migration | done for the Worker: split into route/chat/http/frames modules, shared SSE decoder and token estimator, deployed to production (see `PHASE3_REPORT.md`) |
| 7. Full quality pipeline | type, lint, unit, engine, integration, e2e, build pass |
| 8. Legacy removal | done — `streamOpenAIMessage`, `api/sse.ts`, `thinkFilter.ts`, `streamTermination.ts`, `toolCallAggregator.ts`, `worker/src/sseReframe.ts`, duplicate estimators and dead `agent_tool_calls` branches deleted; artifacts panel uses the engine adapter |
| 9. Final verification | browser shell + mock-provider browser tests in Phase 2; live provider smoke test 5/5 on deepseek-v4.1-flash-1017; Worker deployed and probed |

The chat path now runs on the engine: `streamReply` -> `engineStream` -> `runChat` ->
`engineEventMap` -> `reply.applyEvent`. See `PHASE2_INTEGRATION.md` for the exact mapping and
`PHASE3_REPORT.md` for the Worker rebuild and legacy removal.

### What is still dual

See `PHASE3_REPORT.md` §6. The Worker and SPA now share one SSE decoder and one token
estimator. Remaining: legacy `src/services/tools/core/executor.ts` (used for UI tool cards)
and `src/services/tools/contextCompact.ts` (trail compaction) are still on the chat path
while the engine has its own executor and budget module.
