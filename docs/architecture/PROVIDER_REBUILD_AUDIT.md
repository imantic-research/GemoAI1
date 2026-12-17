# Provider System Rebuild — Phase 0 Audit & Milestone 1

Status: Milestone 2 implemented (contracts, registry, capability engine, protocol/auth,
probes, storage migration, store split, unified diagnostics, ProviderCenter wiring,
catalog/modality cleanup, live verification). Deploy is not done (no Cloudflare credentials).

## 1. Current dependency map (before rebuild)

```
src/services/providers/
  types.ts               Provider, DiscoveredModel, ProviderContext, ProviderKind('openai')
  store.ts               Zustand store + localStorage + vault hydration + fallback bridge
    ├── api/openai.ts    providerProxyCall, listModels, verifyOpenAIKey, completeText (Bearer only)
    ├── reasoning/capabilities.ts (getValidEffort)          ← provider → Thinking Engine
    ├── modelModality.ts (isChatCapableModel)
    ├── capabilityCache.ts (invalidate*)
    ├── keyVault.ts
    └── operationRegistry.ts (Zustand, catalog ingest, chat receipts)
  capabilityRegistry.ts  getModelCapabilities, discoverModels, runProviderDiagnostics
    ├── reasoning/capabilities.ts (resolveReasoningCapabilities)  ← provider → Thinking Engine
    ├── modelModality.ts, visionProbe.ts, store.ts (Zustand read)
  reachability.ts        direct fetch probe + TTL cache
    └── reasoning/planner.ts (offReasoningWire)                   ← provider → Thinking Engine
  visionProbe.ts         direct fetch vision probe + receipt cache
    └── reasoning/planner.ts (offReasoningWire)                   ← provider → Thinking Engine
  modelModality.ts       modality classification + operation validation
  operationRegistry.ts   Zustand operation receipts (chat/speech/embeddings)
  fallbackSelection.ts   pure fallback selector
  catalog.ts             BYO provider catalog (1112 lines, includes placeholders)
```

Consumers: `chat/store/stream/*`, `chat/store/engine.ts`, `chat/store/send.ts`,
`chat/requestSnapshot.ts`, `api/{openai,patientComplete,speech}`, `preview/webPreview`,
`components/settings/{ProviderCenter,settingsDialogState}`, `components/chatInput/*`,
`components/messages/*`, `services/memory|tools|usage`, `main.tsx`.

Worker connections: `worker/src/providerTest.ts` (auth/SSRF), `worker/src/chat.ts` +
`upstream.ts` (Gemo Cloud proxy, strips output caps), `worker/src/models.ts`
(single public model).

Thinking Engine boundary (must stay untouched): `src/services/reasoning/*`.
Provider code still calls into it for reasoning facts and the hidden off-wire; this is
the one accepted direction and was **not** modified.

## 2. Findings (from Phase 0)

| # | Finding | Evidence | Resolution in Milestone 1 |
|---|---------|----------|---------------------------|
| V1 | Worker header said "v3.0 router", package/wrangler 2.9.1 | `worker/src/index.ts:2` | Fixed to 2.9.1 |
| V2 | `.env.example` documented removed `RATE_LIMIT_PER_MINUTE` | `.env.example` | Removed, replaced with note |
| V3 | Gemo Cloud snapshot declared `maxOutputTokens: 32768` while worker strips caps ("بلا حدود") | `store.ts`, `worker/src/models.ts` | Snapshot now `null` (no fabricated cap) |
| D1 | `OFFICIAL_PROVIDER_ID`, `DEEPSEEK_PROVIDER_ID` exported but only used for cleanup | `store.ts` | Un-exported, moved to `LEGACY_PROVIDER_IDS` |
| D2 | `ProviderKind = 'openai'` only | `types.ts` | Now `'openai' \| 'anthropic'`; derived from base URL |
| D3 | Duplicate tool-calling table inside `capabilityRegistry` | `capabilityRegistry.ts` | Moved to `core/registry.ts` (`knownToolCalling`) |
| A1 | Probes hard-coded `Authorization: Bearer` even for Anthropic hosts | `visionProbe.ts`, `reachability.ts`, `api/openai.ts` | Protocol-aware auth + endpoints (`core/protocol.ts`, `core/probe.ts`) |
| A2 | Worker `probeChatAuth` posted OpenAI shape to Anthropic hosts | `worker/src/providerTest.ts` | Anthropic branch uses `/messages` + x-api-key |
| S1 | Mixed storage namespaces (`chat-demo:*`, `gemo:*`, `gemo.*`) | multiple | New key module `storageKeys.ts` (`gemo:provider:*`) + legacy read migration |
| C1 | `capabilityRegistry.runProviderDiagnostics` reads Zustand directly | `capabilityRegistry.ts` | Fixed: takes `ProviderDiagnosticInput` record; no Zustand import |

## 3. New core modules (Milestone 1)

| Module | Responsibility |
|--------|----------------|
| `core/contracts.ts` | Canonical `ModelCapabilities` (10 axes: context, max output, vision, tools, reasoning, streaming, structured output, image gen, audio, embeddings) + evidence contract |
| `core/registry.ts` | Single source of truth: built-in provider ids, Gemo-2.7 definition, known tool-calling facts, legacy provider ids |
| `core/protocol.ts` | Protocol resolution (`openai-chat` / `anthropic-messages`), `providerKindFor`, auth headers, endpoint URLs |
| `core/modelCapabilities.ts` | Capability engine: registry → metadata → explicit facts → probes; unknown stays unknown |
| `core/probe.ts` | Protocol-aware reachability + vision probe request builders |
| `storageKeys.ts` | One provider key namespace + legacy read fallback |

## 4. Delete / rebuild list

Rebuilt now: protocol/auth, model capability contract, built-in registry, probe requests,
Gemo snapshot, storage keys, tool-calling facts.

Milestone 2 rebuild work (completed):

1. **Store decoupling (Phases 2, 3)** — `store.ts` is now the Zustand UI slice only
   (providers list + active id). Pure record helpers live in `providerRecord.ts`
   (`builtinProviders`, `normalizeBaseUrl`, `normalizeDiscoveredModel`,
   `providerContextFor`). Pinned models and per-model efforts live in
   `providerPreferences.ts` (UI preferences). `store.ts` re-exports them so callers
   do not change.
2. **Unified diagnostics (Phase 7)** — `runProviderDiagnostics` takes a plain
   `ProviderDiagnosticInput` (context + models + defaultModel), never reads Zustand,
   and attaches the canonical ten-axis `capabilities` contract to its report.
   Default model registration and capability contract are explicit checks.
3. **Capability UI wiring (Phase 8)** — `ProviderCenter` renders the ten-axis
   `CapabilityGrid` for the cloud model and the selected API model, plus a `Check`
   action that runs the unified diagnostics and shows every check result.
4. **Operation/capability cleanup (Phase 9)** — removed dead operation-validation and
   speech-helper branches from `modelModality.ts` (no `OperationId` import left).
5. **Catalog cleanup (Phase 9)** — removed the five `{resource}` / `{project}` template
   entries and the `placeholder` flag from `catalog.ts`; the browser lists live
   endpoints only.
6. **Live verification (Phase 10)** — ran real provider traffic with the available
   `GEMO_API_KEY` through `npm run test:live:provider` (streaming, tools, reasoning
   matrix, cancellation, honest auth error) and `scripts/live-provider-core.mjs`
   (unified diagnostics + ten-axis contract on the live model). Anthropic and other
   OpenAI-compatible providers need their own keys; those were not tested live.
7. **Deploy verification (Phase 11)** — not run: no Cloudflare deploy credentials in
   this environment.

## 5. Verification recorded for Milestone 1

- `npm run type` — pass
- `npm run lint` — 0 warnings / 0 errors
- `npm run test:unit` — 354/354 before the new test file; see final run for updated count
- `npm run test:engine` — 22/22
- `npm run test:integration` — 7/7
- `npm run build` — success
- `tests/provider-core.test.mjs` — 6/6 (protocol, capability axes, probes, storage)

Milestone 2 verification:
- `npm run type` / `npm run lint` (0 warnings) / `npm run audit:icons` — pass
- `npm run test:unit` — 364/364 (new `tests/provider-diagnostics.test.mjs`)
- `npm run test:engine` — 22/22, `npm run test:integration` — 7/7
- `npm run build` — success
- `npm run test:live:provider` — real traffic, see live run log
- `node scripts/live-provider-core.mjs` — real diagnostics + capability contract, see log

## Milestone 3 — cancellation fix and final verification

- **Cancellation cause:** the OpenAI-compatible and Anthropic adapters removed the
  fetch abort listener after response headers and attached the body-reader abort
  listener without checking an already-aborted signal. On early consumer exit
  (`break`) the reader lock was released without cancelling the response body,
  so the connection stayed open. The live cancellation check also waited for a
  `text.delta` without a deadline and did not leave the loop after `abort()`.
- **Fix:** both adapters now cancel the body if the signal is already aborted,
  cancel it in `finally` when the stream did not finish normally, and always
  release the reader lock safely. `scripts/live-smoke.mjs` adds a 20s deadline,
  aborts on the first partial text, breaks out of the loop, and disables
  reasoning for the cancellation probe so it measures cancellation only.
- **Tests:** three new engine tests use a never-ending stream to prove abort and
  consumer break end promptly, cancel the underlying body, and release the lock.
- **Final verification:** `npm run ci` pass (unit 364/364, engine 25/25,
  integration 7/7, build ok). `node scripts/live-smoke.mjs` 11/11 real traffic
  (models, streaming, tools, reasoning matrix, cancellation, honest 401).
  `node scripts/live-provider-core.mjs` 6/6 (unified diagnostics + ten axes).
- **UI check:** ProviderCenter opened in the browser; add/edit/delete provider,
  active model change, ten-axis capability grid, and Check diagnostics were
  exercised. Only environment console errors appeared (preview manifest 403,
  dev HMR WebSocket, local worker proxy 504, expected 401 for a fake key).
- **Not live-tested:** Anthropic or a second OpenAI-compatible provider (no
  keys in the environment), and the built-in Gemo Cloud worker (no session /
  Wrangler credentials). Anthropic protocol and cancellation are covered by
  the mock-server engine tests.

No Thinking Engine file was modified. No tools/streaming files were modified.
