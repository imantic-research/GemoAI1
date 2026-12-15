# Gemo AI — Phase 3 Report: Worker Rebuild and Root Cleanup

Date: 2026-12-15

## 1. Goal

Complete the backend/Worker rebuild and delete the legacy chat stack from its roots, then
verify with the real provider and model:

- Provider: `https://discovery-api.intern-ai.org.cn/v1`
- Model: `deepseek-v4.1-flash-1017`
- Worker: `https://gemo-chat.imanticresearch.workers.dev`

## 2. Worker rebuild

| Before | After |
|---|---|
| `worker/src/index.ts` (721 lines: router, auth, chat proxy, SSE proxy, usage scan) | `worker/src/index.ts` router; `chat.ts` chat proxy + SSE reframing; `http.ts` JSON/error/auth helpers; `env.ts` bindings; `frames.ts` model-name translation |
| `worker/src/sseReframe.ts` (own SSE parser) | deleted — the Worker uses the shared `src/engine/sse.ts` (`SseDecoder`) |
| `worker/src/quota.ts` own `estimatePromptTokens` walker | uses the shared `src/engine/context/tokenEstimate.ts` (`estimateMessagesTokens`) |

The shared SSE decoder `end()` now processes a final line without a trailing newline before
dispatching, per the WHATWG event-stream rule; both the SPA provider adapter and the Worker
benefit from the same behaviour.

The Worker routes, auth rules, 429 retries, output-cap stripping, usage accounting, D1
tables, flags, Browser Run and provider-test behaviour are unchanged.

## 3. Legacy code deleted from the roots

| Path | Reason |
|---|---|
| `src/services/api/openai.ts` → `streamOpenAIMessage` (+ old stream types/helpers) | chat already used the engine; artifacts panel migrated to `createOpenAICompatibleAdapter` |
| `src/services/api/sse.ts` | duplicate SSE reader; engine `SseDecoder` is the single parser |
| `src/services/api/thinkFilter.ts` | only used by the deleted legacy stream |
| `src/services/api/streamTermination.ts` | termination policy lives in the engine protocol/adapter |
| `src/services/tools/toolCallAggregator.ts` | delta assembly lives in the engine provider adapter |
| `src/services/tools/tokenEstimate.ts` implementation | moved to `src/engine/context/tokenEstimate.ts`; old path is a re-export only |
| `src/services/chat/store/stream/index.ts` dead code | `agent_tool_calls` callback/branches and the unreachable post-engine tool-selection block removed |
| `src/services/api/types.ts` `agent_tool_calls` event | no producer or consumer remains; engine protocol owns tool-call events |
| `tests/stream-lifecycle.test.mjs` | tested the deleted `streamOpenAIMessage` implementation |
| `scripts/live-stream-audit.mjs`, `scripts/repro-recovery.mjs`, `scripts/stream-live-check.mjs`, `scripts/measure-tokens.mjs`, `scripts/bench-frame.mjs` | one-off probes for the deleted stream / duplicated estimator / deleted reframer API |
| `GemoAI1-main (3).zip` | original source archive, not part of the product |

Replaced, not just deleted:

- `tests/e2e.pipeline.mjs` — now runs provider HTTP → engine adapter → `runChat` → real tool
  executor → reply reducer → view.
- `tests/usage-accounting.test.mjs` — streaming sections now test the engine adapter.
- `tests/tools-v2.test.mjs` — multi-invoke pairing now tested through the engine adapter.
- `tests/worker-stream.test.mjs` — tests the shared `SseDecoder`, `translateModelFrame`, and
  the new `worker/src/chat.ts` source invariants.
- `scripts/live-smoke.mjs` — new live provider smoke test on the engine path.

## 4. Live provider test (real key, real model)

Command: `GEMO_API_KEY=… node scripts/live-smoke.mjs` (key passed via environment only; never
written to a file or printed).

| Check | Result |
|---|---|
| `GET /models` lists `deepseek-v4.1-flash-1017` | PASS — 10 models, requested model present |
| Plain streaming: text, reasoning, usage, finish reason | PASS — TTFT 1701 ms, text `Gemo ready`, reasoning 60 chars, usage 39/20 tokens, finish `stop` |
| Tool round through `runChat` + real registry | PASS — 1 tool call, 1 executed, 2 rounds |
| Cancellation mid-stream | PASS — partial text kept after abort, stream stopped |
| Invalid key rejected | PASS — error code `auth` |

## 5. Worker deployment and live probes

Deployed with `wrangler deploy`:

- Version ID: `ee4565c3-4613-476e-9d7f-847775422724`
- URL: `https://gemo-chat.imanticresearch.workers.dev`

Probes after deploy:

| Probe | Result |
|---|---|
| `GET /healthz` | 200 |
| `GET /version` | 200 `{"name":"gemo-ai","version":"2.9.1","runtime":"workers"}` |
| `GET /v1/firebase-config` | 200, returns Firebase project config |
| `GET /v1/models` without auth | 401 |
| `POST /v1/chat/completions` without auth | 401 `auth_session` ("Missing bearer token") |
| `GET /chat/test-route` (SPA fallback) | 200 |

Not verified live on the deployed Worker: an authenticated `/v1/chat/completions` stream,
because that needs a signed-in Firebase session in a browser. The same provider/model path is
covered by the live smoke test above and by the Phase 2 browser tests with a mock provider.

## 6. What is still dual

- `src/services/tools/core/executor.ts` (legacy tool runtime that produces UI tool cards) is
  still wrapped by the engine registry bridge; the engine owns validation, permissions,
  timeouts and correlation.
- `src/services/tools/contextCompact.ts` (trail compaction) is still used by the chat store
  alongside `src/engine/context/budget.ts`.
- Legacy tests in `tests/` still read source text for some contracts; they pass and are kept
  as a regression net.

## 7. Checks run

| Command | Result |
|---|---|
| `npm run type` | exit 0 |
| `npm run lint` | 0 warnings, 0 errors |
| `npm run test:engine` | 21/21 pass |
| `npm run test:integration` | 7/7 pass |
| `npm run test:unit` | 286/286 pass |
| `npm run test:e2e` | 3/3 pass |
| `npm run build` | exit 0 |
| `scripts/live-smoke.mjs` | 5/5 pass |
| `wrangler deploy --dry-run` | exit 0 |
| `wrangler deploy` | deployed |

|  |  |
| --- | --- |
|  |  |
|  |  |
