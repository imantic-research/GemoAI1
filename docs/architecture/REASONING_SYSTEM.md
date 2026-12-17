# Gemo Reasoning System — Rebuild (2026-12-16)

This document records the audit, the new single-controller architecture, the
provider matrix, the deleted legacy code, and the remaining limits. It replaces
the old split between `services/providers/capabilities.ts` and
`services/chat/reasoningPlan.ts`.

## 1. Audit summary (root causes)

| Root cause | Where it lived | Fix |
| --- | --- | --- |
| Two competing sources of truth for effort/capabilities | `services/providers/capabilities.ts` + `services/chat/reasoningPlan.ts` | Deleted. One module tree `src/services/reasoning/`. |
| Model capability table was coarse (regex families, no wire dialect) | `capabilities.ts` | Per-model overrides + family rules that return protocol, dialect, off strategy, fields, structured-block support. |
| Provider requests were all assumed to be OpenAI chat completions | `services/providers/openai.ts`, `engineStream.ts` | Native `src/engine/provider/anthropic.ts` (`/v1/messages`); adapter chosen from the plan's protocol. |
| Reasoning text fields were read partially | `openai.ts` | Reads `reasoning_content`, `reasoning`, `reasoning_text`, `thinking`, structured `reasoning.text`, never duplicates a chunk. |
| Reasoning signatures were dropped between tool rounds | `chatEngine.ts`, `protocol.ts`, `engineEventMap.ts` | `reasoning.signature` event + `ChatMessage.reasoning[].signature`, replayed as signed `thinking` blocks. |
| Thinking Off was emulated by omission or flipped on retry | `store/engine.ts`, `store/stream/index.ts` | Off is sent with the model's native off field (`reasoning_effort:"none"`, `thinking:{type:"disabled"}`, `enable_thinking:false`). Models without a native off switch surface a constraint and never pretend Off. |
| Token budget mixed with reasoning activation | `tokens/requestParams.ts`, `tokens/registry.ts` | Token parameters only carry the dialect-correct output cap (`max_tokens` / `max_completion_tokens` / `max_output_tokens`). Reasoning wire fields come only from the planner. |
| Multi-layer hiding of reasoning/activities | `ActivityTimeline.tsx`, `Reasoning.tsx`, `activity.ts`, `reply.ts`, `toLocal.ts`, `AssistantMessage.tsx` | Removed: speech-mode suppression, folding of completed rows, recovery-row hiding, auto-collapse on completion, discovery tool downgrade to `skipped`, refusal stripping of thinking/text, refusal blanking of `ReplyArea`. |
| Unknown models got effort controls by default | old fallback | Unknown models resolve to `supportsThinking:false, efforts:[]`; explicit family rules (`agents-*`, `atria*`, `sage-*`, `intern-*s`) keep the documented Gemo deployments. |

## 2. Architecture

```
UI (EffortControl, ModelPicker)
  -> resolveReasoningCapabilities / getSupportedEfforts / canDisableThinking
  -> planReasoning  (src/services/reasoning/planner.ts)  <-- the ONLY controller
       -> capabilities (src/services/reasoning/capabilities.ts)
       -> adapters     (src/services/reasoning/adapters.ts) -> wire fields
  -> buildOpenAIRequest / TurnState.activeReasoning
  -> engineStream -> OpenAI-compatible adapter | Anthropic adapter (native)
       -> runChat -> stream parser (OpenAI aliases, Anthropic content blocks)
       -> engine events (reasoning.delta, reasoning.signature, tool_call.*, usage, finish)
  -> engineEventMap -> Gemo MessageStreamEvent (thinking_delta, signature_delta, ...)
  -> reply/view/activity -> ActivityTimeline + Reasoning
  -> IndexedDB (THINK blocks, tool steps, stages)
```

`planReasoning` returns one `ReasoningPlan` with separate fields:
`supported`, `requested`, `active`, `forced`, `mode`, `effort`, `budgetReserve`,
`budgetTokens`, `offStrategy`, `wire`, `constraint`. The core request path has
no provider-specific branches: each provider detail is in the capabilities
table or the adapter registry.

### Files

Created:

- `src/services/reasoning/types.ts` — contract types (`EffortLevel` incl. `xhigh`/`max`, `ReasoningPlan`, capabilities).
- `src/services/reasoning/capabilities.ts` — resolver, per-model overrides, family rules, learned server receipts (`markEffortUnsupported`, `markEffortValueUnsupported`, `markEffortParamSupported`, `markReasoningParamUnsupported`), `EFFORT_LEVEL_KEYS/ICONS`.
- `src/services/reasoning/adapters.ts` — dialect registry (`openai`, `openai-compatible`, `anthropic`, `deepseek`, `zai`, `moonshot`, `alibaba`), `OPENAI_REASONING_FIELDS`, `reasoningTextFromDelta`.
- `src/services/reasoning/planner.ts` — `planReasoning`.
- `src/services/reasoning/index.ts` — barrel.
- `src/engine/provider/anthropic.ts` — native Anthropic Messages adapter (system prompt, tool_use/tool_result merge, thinking/adaptive blocks, signature, SSE parser).
- `tests/reasoning-system.test.mjs` — capability, controller/wire, adapter stream, signature round-trip, timeline/view hiding tests.
- `docs/architecture/REASONING_SYSTEM.md` — this document.

Deleted:

- `src/services/providers/capabilities.ts` — replaced by `src/services/reasoning/capabilities.ts` (exports kept: `EFFORT_LEVEL_KEYS`, `getSupportedEfforts`, `supportsThinking`, learning helpers; `EffortLevel` re-exported).
- `src/services/chat/reasoningPlan.ts` — replaced by `src/services/reasoning/planner.ts`.

Modified (core):

- `src/engine/provider/types.ts`, `src/engine/provider/openai.ts`, `src/engine/index.ts` — reasoning aliases, `maxOutputField`, reasoning/signature blocks.
- `src/engine/protocol.ts`, `src/engine/chatEngine.ts` — `reasoning.signature` event, reasoning preserved across tool rounds.
- `src/services/chat/engineEventMap.ts` — signature mapping to `signature_delta`.
- `src/services/tokens/requestParams.ts`, `src/services/tokens/registry.ts` — token parameters = output cap only; model-specific output-cap field.
- `src/services/providers/store.ts`, `src/services/providers/capabilityRegistry.ts`, `src/services/chat/requestSnapshot.ts` — imports from the new reasoning module, `xhigh`/`max` accepted, Claude family detection.
- `src/services/chat/store/engine.ts`, `src/services/chat/store/stream/context.ts`, `src/services/chat/store/stream/index.ts`, `src/services/chat/engineStream.ts`, `src/services/chat/store/streamPhases.ts` — one plan per turn/attempt, native adapter selection, learned rejection of `thinking`/`enable_thinking`/`output_config`, retry keeps reasoning.
- `src/services/chat/activity.ts`, `src/services/chat/reply.ts`, `src/services/chat/history/toLocal.ts`, `src/components/messages/AssistantMessage.tsx`, `src/components/messages/timeline/ActivityTimeline.tsx`, `src/components/messages/timeline/Reasoning.tsx` — no hiding of completed reasoning/activities.
- `src/components/session/EffortControl.tsx`, `src/components/chatInput/ModelPicker.tsx`, `src/i18n/en.ts` — dynamic controls, `Extra High`/`Max` labels, always-on constraint note.
- `scripts/unit-build.mjs`, `tests/thinking-root.test.mjs`, `tests/r7-tokens.test.mjs`, `tests/update-r4-roots.test.mjs`, `package.json` — build list and tests updated to the new architecture.

## 3. Provider compatibility matrix

| Family / model | Protocol (native) | Dialect | Think Off | Efforts | Auto | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| GPT-5.1 | OpenAI chat | `openai` | `reasoning_effort:"none"` | low, medium, high | yes | `max_completion_tokens` |
| GPT-5.2+ | OpenAI chat | `openai` | `reasoning_effort:"none"` | low, medium, high, xhigh | yes | |
| GPT-5 / o-series / gpt-oss | OpenAI chat | `openai` | not supported (`canDisable:false`) | GPT-5: minimal–high; o: low–high | yes | constraint shown |
| Claude 3.7 / 4.0–4.5 | Anthropic `/v1/messages` | `anthropic` | `thinking:{type:"disabled"}` | low, medium, high | yes (manual budget or enabled) | budget ≥1024 and < max_tokens |
| Claude 4.6 | Anthropic `/v1/messages` | `anthropic` | `thinking:{type:"disabled"}` | low, medium, high, max | yes (`adaptive` + `display:"summarized"`) | |
| Claude 4.7+ | Anthropic `/v1/messages` | `anthropic` | `thinking:{type:"disabled"}` | low, medium, high, xhigh, max | yes | |
| Claude ≤ 3.5 | — | — | — | none | — | thinking unsupported |
| deepseek-v4.1-flash-1017, gemo-2.7 | OpenAI chat | `deepseek` | `thinking:{type:"disabled"}` (also `reasoning_effort:"none"`) | low, high, xhigh, max | yes | live-verified 2026-12-16: `medium`/`minimal` get 400; `enable_thinking:false` is ignored; unknown effort falls back to Auto, never disables |
| glm-5.3 | OpenAI chat | `zai` | `thinking:{type:"disabled"}` | low, high, max | yes | family rule only (no override); wire fields `reasoning_content/reasoning/reasoning_text` |
| kimi-k3.1-pro | OpenAI chat | `moonshot` | not supported (`canDisable:false`) | low, medium, high | yes | always thinks; constraint |
| qwen3.8-27b | OpenAI chat | `alibaba` | `enable_thinking:false` | low, medium, high | yes | |
| atria-dawn | OpenAI-compatible | `openai-compatible` | omitted (compatible off) | minimal, low, medium, high | yes | no wire field for Auto |
| Unknown model | OpenAI chat | `openai-compatible` | omit | none | — | no effort controls |

Notes:

- Claude served through a non-Anthropic explicit endpoint (OpenAI-compatible
  gateway) is planned as `openai-chat` / `openai-compatible`, with `reasoning_effort`
  for levels and field omission for Off (no Anthropic-only fields are sent to a
  generic gateway); Claude on `api.anthropic.com` or `providerKind: 'anthropic'`
  uses the native adapter.
- When a server rejects a reasoning field, `stream/index.ts` learns it via
  `markReasoningParamUnsupported` and retries without it (keeps thinking on).
- Learned capability receipts persist under the existing `localStorage` keys
  used by the old capabilities module.

## 4. OpenCode references studied

Fetched raw sources (2026-12-16, `anomalyco/opencode` @ `dev`):

- `packages/core/src/variant.ts` — per-model variant/effort resolution and
  provider-scoped protocol transforms (`openaiChat`, `deepseekChat`, `zaiChat`,
  `moonshotChat`, `alibabaChat`, `anthropicMessages`, `openrouter`, …).
- `packages/ai/src/protocols/anthropic-messages.ts` — Anthropic Messages
  request/stream state machine: thinking/redacted_thinking blocks, signatures,
  tool_use/tool_result merging, adaptive thinking, `output_config.effort`,
  `supportsEffortUpdates`.
- `packages/ai/src/protocols/openai-chat.ts` — OpenAI Chat lowering and SSE
  parser: reasoning field aliases, `reasoning_details`/`reasoning_opaque`,
  reasoning replay field selection, usage `reasoning_tokens`.

### What Gemo actually integrated

- One capability resolver with per-model overrides and learned server receipts
  (concept from `variant.ts` `supports`/`resolve`, implemented in our own table).
- Dialect-driven wire transforms and exact off switches (`thinking:{type:"disabled"}`,
  `reasoning_effort:"none"`, `enable_thinking:false`) in `adapters.ts`.
- Native Anthropic Messages adapter with thinking blocks, signatures and
  signed replay across tool rounds (`src/engine/provider/anthropic.ts`).
- OpenAI SSE aliases (`reasoning_content`, `reasoning`, `reasoning_text`,
  `thinking`, `reasoning.text`) normalized once in `provider/openai.ts`.
- One normalized engine event stream (`reasoning.delta`, `reasoning.signature`)
  independent of provider format.

### What is NOT integrated (verified gaps against the fetched sources)

- `reasoning_details` / `reasoning_opaque` parsing and replay (OpenRouter, Kimi
  structured details), and `redacted_thinking` block round-trip.
- Replaying plain reasoning on completed history turns. In-turn tool rounds now
  replay it (signed `thinking` blocks for Anthropic, `reasoning_content` for
  OpenAI-compatible adapters — OpenAI-compatible history across turns still
  omits it).
- OpenCode's multi-provider protocol matrix (Bedrock, Google Gemini, NVIDIA
  templates, Workers AI, Baseten, OpenRouter, …) and OpenAI Responses API
  (`reasoning.encrypted_content`, `reasoningSummary`).
- Provider-specific effort defaults from OpenCode's current `variant.ts` differ
  from Gemo's static table in one place: OpenCode `deepseekChat` defaults to
  `low/high/max` while Gemo's DeepSeek V4.1 entry is live-probed as
  `low/high/xhigh/max`. GLM 5.3 now follows the `glm` family rule only
  (`low/high/max`, `zai` dialect, `thinking:{type:"disabled"}` off) — the old
  per-model override that contradicted it was removed. GLM 5.3 values stay
  as documented until a real API probe confirms them.

## 5. Tests and evidence

### Live verification — deepseek-v4.1-flash-1017 (2026-12-16)

Endpoint: `https://discovery-api.intern-ai.org.cn/v1`, model
`deepseek-v4.1-flash-1017` (key supplied by the owner, never stored in the repo).
`GET /models` returned 10 models; the requested model is active with context
1,048,576 and text+image input. `node scripts/live-smoke.mjs`: **10/10 passed**.

| Probe (real HTTP) | Result |
| --- | --- |
| `reasoning_effort: low` via controller | 200, reasoning streamed, 26 reasoning tokens |
| `reasoning_effort: high` via controller | 200, reasoning streamed, 26 reasoning tokens |
| `reasoning_effort: xhigh` via controller | 200, reasoning streamed, 26 reasoning tokens |
| `reasoning_effort: max` via controller | 200, reasoning streamed, 30 reasoning tokens |
| `reasoning_effort: medium` (raw) | 400 `upstream_request_rejected`: must be low, high, xhigh, max, or integer in chat_template_kwargs |
| `reasoning_effort: minimal` (raw) | 400 same message |
| `reasoning_effort: none` (raw) | 200, zero reasoning tokens |
| `thinking: {type:"disabled"}` via controller Off | 200, zero reasoning text, zero reasoning tokens |
| `enable_thinking: false` (raw) | 200 but reasoning still produced → ignored, not used |
| `thinking disabled` + `reasoning_effort: high` | 200 but reasoning returned → conflicting pair, never sent |
| SSE stream (plain / effort high) | `delta.reasoning_content` before `delta.content`, finish `stop`, usage reported |
| Tool round (runChat) | 1 call, 1 executed, 2 rounds, completed |
| Cancellation | 13 partial chars kept after abort |
| Invalid key | rejected with code `auth` |

The shared channel returned occasional 429 `Channel rate limit reached for model`;
the live script retries 429 with a pause and reports it instead of hiding it.

### Automated (simulated, no network)

  - `tests/reasoning-system.test.mjs` — 19 tests: capabilities, controller plans,
    adapter streams, live-matrix wire expectations, capability report parity,
    timeline/view hiding guards.
- Other suites:
  - `tests/reasoning-system.test.mjs` — capability matrix, controller plans and
    exact wire bodies for OpenAI/Anthropic/DeepSeek/GLM/Kimi/Qwen/Atria/unknown,
    OpenAI stream aliases, Anthropic native request + SSE parse (thinking,
    signature, text, tool_use, usage), two-round `runChat` where the signed
    thinking block is replayed into the second request, mapper signature event,
    timeline/view no-hiding guarantees, source checks for removed hiding.
  - `tests/engine.test.mjs`, `tests/engine-integration.test.mjs` — engine loop,
    tool calls, cancellation, errors.
  - Full `npm run test:unit`, `npm run type`, `npm run lint`, `npm run build`.
- Live provider verification ran for `deepseek-v4.1-flash-1017` only; other
  provider families (OpenAI, Anthropic, GLM, Kimi, Qwen, Atria) are covered by
  the simulated adapter/request tests. `scripts/live-smoke.mjs` accepts
  `GEMO_BASE_URL`/`GEMO_MODEL`/`GEMO_API_KEY` to probe them when keys exist.
  In the post-implementation pass (2026-12-16) no provider credentials were
  present in the environment (`GEMO_API_KEY` unset; `.env.local` holds only
  Cloudflare/GitHub tokens), so real API verification for OpenAI, Claude,
  DeepSeek, GLM, Kimi, Qwen and Atria could not be re-run or extended.

### Browser UI verification — 2026-12-16 (local mock provider, not a live API)

Real browser (cloud Chromium) against the dev server and a deterministic
OpenAI-compatible SSE mock that streams `reasoning_content` before text (and
records each request body):

- Thinking On/Off with `gpt-5.1` / `deepseek-v4.1-flash-1017` / `glm-5.3`:
  On streams visible reasoning + final answer; Off sends `thinking:{type:"disabled"}`
  or `reasoning_effort:"none"`, hides the Effort row, and produces no reasoning
  row. Wire bodies logged: `reasoning_effort` high/max/medium and `thinking:disabled`.
- Effort slider reflects per-model options: GPT-5.1 `Auto/Low/Medium/High`,
  DeepSeek V4.1 `Auto/Low/High/Extra High/Max`, GLM 5.3 `Auto/Minimal/Low/Medium/High`.
- Model change updates the picker, effort list and labels; provider switch via
  command palette (`p1 → p2`) updates the model to `glm-5.3` and its efforts.
- Kimi K3.1 Pro shows Thinking on and disabled with the always-on note.
- Reasoning appears in the Timeline while streaming, stays expanded after the
  final answer, and remains visible after a full page reload. Completed
  reasoning rows are not removed; Abort shows `Cancelled` with partial reasoning
  kept; Error shows `Failed` + retry rows while old rows stay.
- Fixed from this pass: per-message effort labels (`requestSnapshot.effort` +
  unified `EFFORT_LEVEL_KEYS`) and clean-stream abort → `stream.cancelled`.
- Mock responses are not evidence for real provider compatibility.

## 6. Remaining limits

- Live API verification of each provider is pending credentials.
- Gemini has no native adapter yet; a Gemini model reaches the engine only
  through an OpenAI-compatible endpoint, so its efforts stay in that dialect.
- Claude 3.7/4.0 manual thinking uses a computed budget (Effort → token share);
  the exact provider minimum/maximum clipping is enforced in the planner.
- A reasoning-only model cannot be forced off by the API; the UI states the
  constraint and keeps the lowest implicit behavior instead of claiming Off.
- The old `Trace display` setting was removed completely (store, keys, CSS); it
  no longer suppressed timeline content.
