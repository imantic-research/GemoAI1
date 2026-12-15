# Gemo AI — Phase 2 Audit

Date: 2026-12-15

This audit answers the five open points from the Phase 2 review. Every result below was
observed in this session, not inferred.

---

## 1. The old chat path is not used

Static search over the repository for `streamOpenAIMessage`:

| Caller | Use |
|---|---|
| `src/services/chat/store/stream/index.ts` | none — it imports only `completeText` and calls `engineStream` |
| `src/components/artifacts/artifactsPanelState.ts` | artifacts panel (separate feature) |
| `tests/*.mjs`, `scripts/*.mjs` | legacy tests and dev scripts |

Search for `runToolBatches`: no source caller remains. `tests/tool-contract.test.mjs` now
asserts that the string is absent from `stream/tools.ts`.

In `src/services/chat/store/stream/index.ts`:

- line 388 calls `engineStream(ctx, openAIRequest, { model: finalModel })`;
- line 541 is a `break` where `runToolBatches` used to run, with a comment that the branch is
  unreachable because the engine never emits `agent_tool_calls`.

The old `agent_tool_calls` handling inside `consumeStream` is still present but unreachable in
chat. It is listed under "remaining dead code" below.

## 2. Duplicate tool-call protection

The old `runToolBatches` repeat guard was removed with the module. A new, explicit guard now
lives in the engine (`src/engine/chatEngine.ts`):

- key: tool `name` + raw `arguments`;
- limit: `maxRepeatedToolCalls` (default 3) per turn;
- the call over the limit is not executed;
- the engine emits `tool.execution.failed` with code `tool_duplicate`;
- the model receives `ERROR: Duplicate tool call refused: ...` as the tool result, so it can
  reuse the earlier result.

Test: `tests/engine.test.mjs` — "identical tool calls beyond the limit are refused with
tool_duplicate". The test asserts 3 runs, 1 refusal, and that the refusal reaches the model.
Result: pass (engine suite 21/21).

## 3. Conversation save and restore

Verified in the real browser against a deterministic mock provider:

1. Sent `hello browser`.
2. Streamed answer arrived: `Hello from the mock provider.`
3. Reloaded `/chat/<id>`.
4. The page rendered the user message and the answer again.
5. IndexedDB `chat-demo` -> `sessions` contained:

```json
{
  "id": "d4809a25-bba0-48bf-982e-a7fb0a3abb74",
  "title": "hello browser",
  "messages": [
    { "role": "user", "text": "hello browser" },
    { "role": "assistant", "status": "done", "text": "Hello from the mock provider." }
  ]
}
```

## 4. Streaming cancellation

Verified in the real browser with a slow stream (`SLOWTEST`):

1. Stream produced incremental words up to about word 25.
2. Clicked `Stop`.
3. UI stopped; the assistant message ends with a `Continue` button.
4. IndexedDB recorded `status: "stopped"` and kept the partial text (220 characters from
   `Start word0 ... word31`). The stream did not continue after the click.

Test: `tests/engine-integration.test.mjs` — cancellation keeps partial text and never emits
`message_stop`.

## 5. Tool execution in the real browser

Verified with `@tools usetool remember this` against the mock provider:

- The mock returned a `memory_save` tool call.
- The engine executed it through the existing tool runtime.
- UI showed "Tool activity — Completed — Saved to memory".
- Final answer: `Checking memory. Hello from the mock provider.`
- IndexedDB blocks for the assistant message, in order:
  `text` -> `process_stage(done)` -> `tool_step(done)` -> `text` -> `process_stage(done)`,
  with `status: "done"` and `stopReason: "end_turn"`.

## 6. Hidden old calls and remaining dead code

Found by search:

- `src/services/api/openai.ts` still emits `agent_tool_calls` (line 723). Used by the artifacts
  panel and legacy tests/scripts, not by chat.
- `src/services/chat/store/stream/index.ts` still handles `agent_tool_calls` in
  `consumeStream` and still contains the unreachable tool branches after the model call. They
  cannot run because the engine never emits that event.
- `src/services/tools/core/executor.ts` still exports `partitionBatch` and `runParallel`,
  used by tests and `scripts`; chat uses `src/engine/tools/executor.ts`.
- Duplicate token estimators remain (`tokenEstimate.ts`, `contextCompact.ts`,
  `worker/src/quota.ts`).
- The Worker keeps its own SSE reframer (`worker/src/sseReframe.ts`).

These are listed for Phase 3/4 cleanup. None of them is on the chat execution path.

## 7. Test results (this session)

| Command | Result |
|---|---|
| `npm run type` | exit 0 |
| `npm run lint` | exit 0, 0 warnings |
| `npm run test:engine` | 21/21 pass |
| `npm run test:integration` | 7/7 pass |
| `npm run test:unit` | 325/325 pass |
| `npm run test:e2e` | 3/3 pass |
| `npm run build` | exit 0 |

Browser test setup (test only, not product code):

- `scripts/mock-chat-provider.mjs` listens on `127.0.0.1:8787`; the dev-server `/v1` proxy
  forwards to it.
- A custom provider (`mock-local`) was written to `localStorage` for the test and removed by
  clearing site data afterwards. No real provider credentials were used.
