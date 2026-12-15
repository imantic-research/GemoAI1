# Gemo AI — Phase 2: Frontend Integration Report

Date: 2026-12-15

## 1. What changed

The chat submission path now runs on the new engine.

```
send.ts -> streamReply -> engineStream -> runChat (src/engine)
                                    -> provider adapter (src/engine/provider/openai.ts)
                                    -> tool executor (src/engine/tools/executor.ts)
                                    -> existing executeToolCall (UI cards, files, trail)
          events: gemo.stream/1 -> engineEventMap -> reply.applyEvent -> Zustand / IndexedDB
```

One turn flow:

1. `sendMessage` creates the user message and the assistant placeholder (unchanged).
2. `streamReply` prepares context and the request exactly as before
   (`buildOpenAIRequest`, memory, skills, attachments).
3. `engineStream(ctx, request, { model })` builds the engine run:
   - messages from the prepared OpenAI request;
   - tools from `buildToolDeclarations(ctx.toolAvailability)`;
   - a `ToolRegistry` whose `execute` calls the existing `executeToolCall`, so
     tool cards, file delivery and trail behaviour stay the same;
   - the new provider adapter with the current provider context.
4. `runChat` owns model rounds and tool rounds, and emits `gemo.stream/1`.
5. `createEngineEventMapper` maps each protocol event to the reply event model
   (`content_block_start/delta/stop`, `message_delta`, `message_stop`).
6. `consumeStream` applies events through `reply.applyEvent`, flushes to Zustand,
   and `persist` saves to IndexedDB.

## 2. Files created

- `src/services/chat/engineEventMap.ts` — pure `gemo.stream/1` to reply-event mapper.
- `src/services/chat/engineStream.ts` — the store/engine bridge.
- `tests/engine-integration.test.mjs` — 7 integration tests.
- `docs/architecture/PHASE2_INTEGRATION.md` — this report.

## 3. Files modified

- `src/engine/provider/types.ts` — `extraBody` on `ProviderRequest`.
- `src/engine/provider/openai.ts` — `extraBody`, `headers`, `includeUsage` options.
- `src/engine/chatEngine.ts` — forwards `extraBody`.
- `src/services/chat/store/stream/index.ts` — chat now calls `engineStream`
  instead of `streamOpenAIMessage`; `runToolBatches` call replaced by a stop.
- `src/services/chat/store/stream/tools.ts` — removed `runToolBatches`; the file
  now owns single-call execution only.
- `tests/tool-contract.test.mjs` — the old assertion that required
  `runToolBatches` now checks the engine executor instead.
- `package.json` — added `test:integration` and wired it into `ci`.
- `tests/engine-build.mjs` — builds the event mapper for tests.

## 4. Files deleted

None in this phase.

## 5. Tests executed

| Command | Result |
|---|---|
| `npm run type` | exit 0 |
| `npm run lint` | exit 0, 0 warnings |
| `npm run test:engine` | 20/20 pass |
| `npm run test:integration` | 7/7 pass |
| `npm run test:unit` | 325/325 pass |
| `npm run test:e2e` | 3/3 pass |
| `npm run build` | exit 0 |

Integration tests cover: text streaming in one block, reasoning block, usage
mapping, terminal-event protection, tool round with result returned to the
model, failed tool returned as an error, provider failure, cancellation with
partial text kept, and the real `reply.applyEvent` reducer.

## 6. Browser verification

Performed with the cloud browser against the dev server:

- The page loads: title `Gemo AI`, welcome heading, suggestions, model picker,
  composer textbox and Send button are present.
- Typing text and pressing Send works at the UI level.
- Send opens the sign-in dialog because the active provider is Gemo Cloud and
  it requires a signed-in session.

Not verified in the browser:

- Real streamed text, tool calls, cancellation, persistence across reload.
- Reason: no provider credentials and no local Worker behind `/v1`. The cloud
  browser cannot reach a local mock provider.
- Console showed 403 on `manifest.webmanifest` (dev-server allowed host) and a
  504 on `/v1` (no Worker running). These are environment errors, not app
  logic errors.

## 7. Remaining limitations

The Phase 2 audit (`PHASE2_AUDIT.md`) records the follow-up evidence: old-path usage,
duplicate tool-call guard, real-browser persistence, cancellation, tool round and the
remaining dead code.

- `streamOpenAIMessage` in `src/services/api/openai.ts` still exists. It is no
  longer used by chat, but `src/components/artifacts/artifactsPanelState.ts`
  and legacy tests/scripts still call it.
- `runToolBatches` is gone, so step-budget finalization, repeat-call guard and
  loop-detection prompts that lived in the outer loop no longer run. The engine
  caps tool rounds with `maxToolRounds = TOOL_MAX_STEPS`.
- Duplicate token estimators (`tokenEstimate.ts`, `contextCompact.ts`,
  `worker/src/quota.ts`) are not merged yet.
- The Worker still has its own edge SSE reframer (`worker/src/sseReframe.ts`).
- The old `agent_tool_calls` event type is still declared and unused by chat.
- No live-provider smoke test was added.

## 8. Single authoritative chat path

`streamReply` calls `engineStream`, and `engineStream` calls `runChat`. The old
model/tool loop inside `streamReply` cannot execute tools anymore: the engine
never emits `agent_tool_calls`, and the old `runToolBatches` was removed. The
only remaining caller of the old provider stream is the artifacts panel, which
is a separate feature, not the chat path.
