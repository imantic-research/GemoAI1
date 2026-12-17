# Provider System Rebuild — Phase 0 Audit & Milestone 1

Status: Milestone 1 implemented (contracts, registry, capability engine, protocol/auth,
probes, storage migration, conflict fixes). Remaining phases listed at the end.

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
| C1 | `capabilityRegistry.runProviderDiagnostics` reads Zustand directly | `capabilityRegistry.ts` | Remaining (Phase 7) |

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

Remaining rebuild work (not done in Milestone 1):

1. **Diagnostics (Phase 7)** — one `runProviderDiagnostics`/connection test path that
   takes a provider record (no Zustand read), merges verify + models + capability report,
   and is used by `ProviderCenter` and tests.
2. **Store decoupling / fallback unification (Phases 2, 3)** — split the monolithic
   `store.ts` (persistence, active selection, pinned models, efforts, fallback bridge)
   into provider registry vs preference slices; make `capabilityRegistry` and
   `reachability` independent of store singletons.
3. **Operation/capability registries** — `operationRegistry.ts`, `modelModality.ts`,
   `capabilityRegistry` still carry BYO modality/operation data. Fold what is live into
   the capability engine and delete unused branches.
4. **Catalog cleanup (Phase 9)** — remove or isolate placeholder entries with
   `{resource}` templates; keep live catalog entries only.
5. **UI wiring (Phase 8)** — `ProviderCenter` should show the canonical capability axes
   from `core/modelCapabilities` and the unified diagnostics verdict.
6. **Live verification (Phase 10)** — real provider calls (Gemo Cloud, one OpenAI-compatible,
   one Anthropic) are still required. Typecheck/unit tests are not proof of real traffic.
7. **Deploy verification (Phase 11)** — not run here.

## 5. Verification recorded for Milestone 1

- `npm run type` — pass
- `npm run lint` — 0 warnings / 0 errors
- `npm run test:unit` — 354/354 before the new test file; see final run for updated count
- `npm run test:engine` — 22/22
- `npm run test:integration` — 7/7
- `npm run build` — success
- `tests/provider-core.test.mjs` — 6/6 (protocol, capability axes, probes, storage)

No Thinking Engine file was modified. No tools/streaming files were modified.
