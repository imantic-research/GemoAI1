# Gemo AI — Worker Architecture Audit & Re-Engineering

Scope: `worker/src/**`, `wrangler.jsonc`, Worker-facing routes in the SPA, and the
shared modules the Worker imports (`src/engine/sse.ts`,
`src/engine/context/tokenEstimate.ts`, `src/services/providers/core/protocol.ts`).

Constraints kept: no Provider Core rewrite, no engine/thinking changes, no API
shape changes, no removed capability without evidence, no deploy.

---

## 1. Old architecture

```
Client (SPA, engine/provider adapters, tools, reasoning, context)
        │  Authorization: Bearer <Firebase ID token>
        ▼
worker/src/index.ts  (router, CORS, security headers, SPA fallback,
        │             /healthz, /version, /v1/firebase-config, /v1/models,
        │             /v1/me, /v1/quota, /v1/flags, /v1/admin/flags,
        │             /v1/browser-run, /v1/provider-test, /v1/chat/completions)
        ├── chat.ts         raw OpenAI-compatible proxy to ONE upstream
        │                   (GEMO_BASE_URL + GEMO_API_KEY), model-name translation
        │                   via frames.ts, shared SseDecoder, waitUntil usage scan
        ├── upstream.ts     429 retry (4 attempts, backoff + Retry-After cap),
        │                   stripOutputCaps()
        ├── auth.ts         Firebase accounts:lookup verification + isolate cache
        ├── quota.ts        D1 usage_daily + usage_windows (display only)
        ├── flags.ts        D1 feature_flags evaluation + CRUD
        ├── browserRun.ts   Cloudflare Browser Run REST proxy
        ├── providerTest.ts SSRF guard + provider reachability/SSRF-safe probe
        ├── cors.ts / observability.ts / errors.ts / frames.ts / http.ts / env.ts
        └── src/engine/sse.ts + tokenEstimate.ts (shared with SPA)
```

Boundary decision: the Worker is an edge gateway (auth, provider proxy,
accounting, flags, probes). Conversation logic — tools runtime, thinking
engine, context management, search/deep research, provider adapters, diagnostics
— stays in the SPA. Moving those into the Worker would duplicate Main Engine
code and break the "one implementation" rule. The Worker must, however,
forward everything the SPA sends without weakening it (tools, reasoning deltas,
tool_calls, usage, finish_reason, cancellation).

## 2. Weaknesses found (with evidence)

| # | Severity | Problem | Evidence (old code) | Impact |
|---|----------|---------|---------------------|--------|
| W1 | High | Client cancellation did not reach upstream | `chat.ts` called `fetchUpstreamWithRetry(url, {...})` with no `signal`; `proxyGemoStream` had no abort listener and never cancelled `reader` | Aborted turns kept the provider request running (quota burn + upstream load); retries continued after disconnect |
| W2 | High | Upstream reader leaked when the client/writer failed | In `proxyGemoStream`, a failed `writer.write` entered `catch`/`finally` without `reader.cancel()`; no `releaseLock()` | Upstream connection held open until platform timeout; repeated cancellations leak resources |
| W3 | High | Downstream stream cancel not propagated | Proxy used `TransformStream` + `writer`; cancelling the response body only failed on the next write | If the upstream stalled, cancel waited for the full idle/platform timeout |
| W4 | High | No timeouts on chat connect/body/stream or auth | `fetch` calls had no `AbortSignal` in `chat.ts`, `auth.ts`, `browserRun.ts` | A stalled upstream or Firebase lookup hung the request until Cloudflare's platform limit |
| W5 | Medium | Retries ignored abort during backoff | `fetchUpstreamWithRetry` used a non-abortable `sleep` | Cancelled requests kept waiting and retrying (up to 16s budget) |
| W6 | Medium | Upstream `Retry-After` lost on final error | `classifyUpstreamFailure(status, body)` never set `retryAfterSeconds` even though `providerErrorResponse` supported it | Client could not honor the provider's real wait window after retries exhausted |
| W7 | Medium | Provider protocol/auth duplicated in `providerTest.ts` | Local `isAnthropicHost` + Bearer/x-api-key header builder + endpoint strings instead of Provider Core | Drift risk vs Provider Core protocol resolution (e.g. `/anthropic` gateways) |
| W8 | Medium | Dead/confused code | `status: result.ok ? 200 : 200`; `classifyUpstreamFailure` had `>= 500 ? 'provider_error' : 'provider_error'`; Worker was never type-checked (`tsconfig` excludes `worker`) — hidden bug: `jsonOrNull` declared `string \| null` but returned `undefined` | Latent type errors; unclear intent |
| W9 | Medium | Schema bootstrap flags were isolate-global | `let schemaReady` / `let tableReady` booleans shared across DB bindings; expired auth-cache entries not pruned | Extra DDL per cold start with multiple bindings; cache held expired tokens until 2048 entries |
| W10 | Low | Artificial accounting cap | `MAX_RECORDABLE_REQUEST_SECONDS = 900` capped each request's active seconds at 10 min | Long research streams under-counted the display-only 5-hour window |
| W11 | Low | Unnecessary JSON round-trip | Non-stream chat did `JSON.parse(translated)` after `JSON.stringify(parsed)` | Extra serialization on every non-stream response |
| W12 | Low | Monolithic router file | `index.ts` mixed route dispatch with browser-run, account and admin-flags handlers | Harder to test/maintain |

Not weaknesses (kept on purpose): no internal rate limiter (product decision
F7, provider is the only authority), output-cap stripping ("بلا حدود"),
single-model catalog, anonymous `/v1/provider-test` with optional auth and SSRF
guard, display-only quota.

## 3. Capability matrix (before → after)

Legend: ✅ works in Worker using the primary implementation · ⚠️ partial / independent copy · ❌ missing · n/a by design.

| Capability | Main Engine | Worker before | Worker after | Notes |
|---|---|---|---|---|
| Provider protocol | OpenAI-compatible + Anthropic adapters (`src/engine/provider/*`) | ⚠️ raw OpenAI proxy in `chat.ts`; duplicated Anthropic logic in `providerTest.ts` | ✅ raw OpenAI proxy for single Gemo upstream (unchanged, by design); `providerTest.ts` now uses Provider Core `resolveProviderProtocol` / `providerAuthHeaders` / `providerEndpoint` | Single upstream is OpenAI-compatible; Provider Core is the one protocol source for probes |
| Model registry / capabilities | Provider Core `registry.ts`, `modelCapabilities.ts` | ⚠️ static `models.ts` mirror of Gemo-2.7 | ✅ unchanged mirror (`maxOutputTokens` absent, 1M context, text+image) — consistent with Provider Core registry | No second capability engine added |
| SSE parsing | `src/engine/sse.ts` | ✅ shared `SseDecoder` | ✅ shared `SseDecoder` | No duplicate parser |
| Streaming passthrough | Engine protocol events | ✅ frames passed unchanged, model translated | ✅ same + cancel/timeout lifecycle | Reasoning/tool frames never filtered |
| Reasoning / Thinking | Reasoning planner + adapters (client) | ✅ transparent passthrough | ✅ transparent passthrough | Worker does not own thinking decisions; no duplicate logic |
| Tools runtime | `src/engine/tools/*` (client executes tools) | ✅ forwards `tools`, `tool_choice`, tool deltas | ✅ same | Worker intentionally not a tool executor (tools need browser/files/workspace) |
| Search / Deep research | SPA services/tools | ✅ transparent proxy | ✅ transparent proxy | Boundary kept |
| Context management | SPA context/token budget | ✅ shared `estimateMessagesTokens` for accounting fallback | ✅ same | No context rewriting at edge |
| Cancellation | Adapters + engine | ❌ no signal to upstream; reader not cancelled | ✅ request signal → fetch + reader.cancel; downstream cancel → upstream cancel; abortable retry sleep | New tests cover abort, reader.cancel, retry abort |
| Timeouts | Adapter connect/idle timeouts | ❌ none | ✅ connect 90s, stream idle 90s (aligned with the SPA watchdog), non-stream body 90s, Firebase 10s, provider probe 20s, Browser Run 30s | Centralized in `limits.ts` |
| Retries | Client recovery | ✅ 429 retry with backoff/Retry-After | ✅ same + abortable; `Retry-After` now reaches the final 429 response | |
| Error propagation | `EngineError` + provider errors | ⚠️ classification OK, Retry-After dropped | ✅ status class + scrubbed detail + `Retry-After` header/body | |
| Unified diagnostics | Provider Core diagnostics (client) | ❌ not in Worker (by design) | ❌ not in Worker (by design) | No duplication |
| Auth / keys | Firebase client session | ✅ Firebase lookup + isolate cache (no timeout, no prune) | ✅ timeout + expired-entry eviction; secrets never logged | |
| Usage accounting | Client tracker | ✅ D1 accounting, 10-min clamp | ✅ D1 accounting, UTC-day clamp; per-binding schema WeakSet | Display only, never blocks |
| Provider probe | Client reachability/vision probes + `/v1/provider-test` | ⚠️ own protocol/auth copy | ✅ Provider Core protocol/auth, SSRF guard, 20s timeout | |
| Browser Run | SPA feature | ⚠️ proxy without timeout/cancel | ✅ timeout + cancel propagation | |
| Feature flags | SPA consumes `/v1/flags` | ✅ D1 evaluation | ✅ moved to `routes/account.ts`, logic unchanged | |
| CORS / security headers | `_headers` (static) | ✅ strict same-origin default | ✅ unchanged | |

## 4. New architecture

```
worker/src/
  index.ts              entry + router only (health, version, firebase-config,
                        models, chat, provider-test, SPA fallback, finalize headers)
  routes/
    account.ts          handleMe / handleQuota / handleFlags
    browser.ts          handleBrowserRunRoute (auth + validation + billing)
    adminFlags.ts       handleAdminFlags (+ adminTokenMatches)
  chat.ts               chat proxy + SSE reframing + cancellation + timeouts
  upstream.ts           429 retry (abortable), Retry-After parsing, cap stripping
  providerTest.ts       SSRF guard + provider probe via Provider Core protocol
  auth.ts               Firebase verification, bounded/pruned cache, timeout
  browserRun.ts         Browser Run client with timeout + cancellation
  quota.ts              usage accounting/window, per-DB schema ready
  flags.ts              flag evaluation/CRUD, per-DB table ready
  limits.ts             classified timeout/bound constants (A/B/C/D audit)
  abort.ts              timeout + parent signal linking with cleanup
  cors.ts, errors.ts, frames.ts, http.ts, models.ts, env.ts, observability.ts
  worker-env.d.ts       minimal ambient types so unit-build type-checks the Worker
```

Dependency direction: `index → routes/chat → Provider Core protocol + src/engine/sse
+ tokenEstimate` only; no Worker code imports React/Zustand/SPA services.

## 5. Files split / changed

- New: `worker/src/limits.ts`, `worker/src/abort.ts`, `worker/src/worker-env.d.ts`,
  `worker/src/routes/account.ts`, `worker/src/routes/browser.ts`,
  `worker/src/routes/adminFlags.ts`, `tests/worker-lifecycle.test.mjs`,
  `scripts/worker-smoke.mjs`.
- Changed: `worker/src/index.ts` (router only), `worker/src/chat.ts`
  (cancellation/timeouts/cleanup/single parse), `worker/src/upstream.ts`
  (abortable retry, exported Retry-After parser), `worker/src/errors.ts`
  (Retry-After + dead branch), `worker/src/providerTest.ts` (Provider Core
  protocol, real timeout coverage, dead ternary), `worker/src/auth.ts`
  (timeout + cache pruning), `worker/src/browserRun.ts` (timeout + cancel),
  `worker/src/quota.ts` (day clamp, WeakSet schema), `worker/src/flags.ts`
  (WeakSet table flag, `jsonOrNull` type fix),
  `tests/unit-build.mjs` (type-checks all Worker modules; rewrites `../`
  imports), `package.json` (`test:worker`, `test:worker:runtime`).

## 6. Limits classified

| Class | Limit | Decision |
|---|---|---|
| A Platform | CPU/memory/subrequest limits of Cloudflare Workers | Untouched |
| B Security | SSRF host rules, `BROWSER_RUN_MAX_URL_LENGTH=2000`, auth cache 2048 entries, upstream detail 300-char scrub | Kept |
| C Application | 429 retry: 4 attempts, 1/3/6s ±20% jitter, Retry-After cap 8s, 16s budget; connect 90s; stream idle 90s; Firebase 10s; probe 20s; Browser Run 30s | Kept (explicit, documented in `limits.ts`); timeouts were missing before (W4) |
| C Application | Per-request accounting clamp 900s | Raised to 86400s (one UTC day) — old value was an accidental under-count of long streams, still bounded |
| D Accidental | No abort on retry sleep, no body timeout, no cleanup on writer failure, dropped Retry-After | Removed / fixed |
| D Accidental | Internal rate limiter | Already removed before this audit (kept removed) |

No platform limit was raised and no unbounded resource path was opened.

## 7. Tests

- `tests/worker-lifecycle.test.mjs` (17 tests): limits, abort helper, abortable
  retry, pre-aborted retry, Retry-After propagation, error scrubbing, Provider
  Core protocol integration for OpenAI/Anthropic/gateway probes, streaming
  happy path with cap stripping + model translation + usage recording,
  non-stream path, upstream 401 classification, client abort cancels upstream,
  downstream `reader.cancel` cancels upstream, idle timeout ends without
  fabricated `[DONE]`, 3 concurrent streams with isolated content and usage,
  invalid payloads, missing bearer, missing provider key.
  Upstreams are real local HTTP servers with real Node fetch/sockets; only the
  Firebase lookup is stubbed so a signed-in request can enter the handler.
- Existing regressions kept green: `worker-stream`, `worker-upstream`,
  `provider-proxy`, `security`, `thinking-root`, `unit`, and the full `npm run ci`.
- `scripts/worker-smoke.mjs`: real `wrangler dev` (workerd) runtime with real
  HTTP requests, including real provider connectivity via `/v1/provider-test`
  (request body key read from environment, never printed).

## 8. Real Worker runtime results

`node scripts/worker-smoke.mjs` → **12/12** on workerd:

- `/healthz`, `/version` (security headers, request id)
- `/v1/models` without auth → 401; invalid Firebase token → real lookup failure 401
- CORS preflight same-origin 204 / foreign 403
- unknown `/v1/*` 404; `/v1/admin/flags` without token 403
- `/v1/provider-test` SSRF guard 400; invalid JSON/chat without auth 401
- live `/v1/provider-test` (`mode: "models"`) against the real provider from
  workerd → `ok: true`, 11 models

Not tested live end-to-end: `/v1/chat/completions` through a deployed/signed-in
Worker with a real Firebase ID token (no valid token in this environment). The
chat path is covered by the lifecycle tests against a real local HTTP upstream
and real fetch/streams, plus the workerd routing/auth/provider-test checks.
No deploy was performed.

## 9. Remaining risks

- **Chat proxy is still OpenAI-compatible raw passthrough** for the single Gemo
  upstream. That is intentional for byte-faithful streaming/tools reasoning,
  but if the upstream protocol changes to Anthropic native, `chat.ts` needs a
  protocol branch (currently only `providerTest.ts` is protocol-aware).
- **No authenticated live chat test** through a real Firebase token; see above.
- **Anonymous `/v1/provider-test`** remains open by design (signed-out users
  probing providers); it is SSRF-guarded and timed out, but still consumes
  Worker subrequests for arbitrary public hosts. Product decision logged.
- **D1 production schema/quotas** were exercised only through local D1 in
  workerd and unit fakes, not against production data.
- **Worker is type-checked through `tests/unit-build.mjs`** (which compiles all
  `worker/src` modules), not through root `tsconfig.json`; a dedicated worker
  tsconfig would make `npm run type` cover it directly.

## 10. Git diff / commit

See the commit that adds this document (`git show --stat <commit>`); no deploy
or push was performed by this change set.
