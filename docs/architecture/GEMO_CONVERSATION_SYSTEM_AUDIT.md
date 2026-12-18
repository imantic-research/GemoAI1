# GEMO AI — Conversation Experience & Execution System Audit

- **Date:** 2026-12-16
- **Repository:** `https://github.com/imantic-research/GemoAI1.git`
- **Branch:** `freebuff/9551fc24a29265c9a8d680e2`
- **Commit:** `fc91b984ec614c859fe86ec9636d78705fd99431`
- **Type:** Investigation only. No source file was modified. No feature was implemented. No commit or push was made.
- **Method:** Direct reading of the current source tree at HEAD (not earlier reports), plus a real-browser session against the local dev server using the local **mock** provider. Every claim below is tied to a file and function in this repository. Where browser evidence exists it is labelled as mock-provider evidence.

## Severity legend

| Level | Meaning |
|---|---|
| P0 | Security, data loss, execution corruption |
| P1 | Core functionality failure |
| P2 | Significant UX or architectural defect |
| P3 | Enhancement / hygiene |

**P0 result:** No confirmed P0 defect was found in this audit. Two P1 defects were confirmed (message edit/regenerate intent loss; silent loss of `@3d`/`@plugin` input tokens). All other confirmed issues are P2/P3.

## Confidence legend

- **High** — verified in code and, where applicable, reproduced in the browser.
- **Medium** — verified in code; browser/UI consequence inferred from the same code path.
- **Low** — tentative, depends on provider or deployment that could not be exercised here.

## Verification limits

- No real provider API key was available in this environment (`GEMO_API_KEY` unset). Provider behaviour (reasoning fields accepted/rejected, streaming field names, Anthropic thinking signatures, tool-call protocol of real gateways) was verified from code and unit tests only, not against live APIs.
- Browser verification used provider **"Second Lab" (`p2`)** whose `baseUrl` points at the local **mock** provider (`/tmp/ui-mock-provider.mjs`, port 8787, exposed through the preview host). That provider streams scripted SSE chunks. It is **not** a real model provider; it proves the app's request construction and rendering, not real model behaviour.
- `http://localhost:3000` is blocked in the cloud browser (`ERR_BLOCKED_BY_ADMINISTRATOR`). The app was opened through its preview hostname: `https://pv-9551fc24a292-a37l-762d8de0-bcd2-49c8-84fe-2f2f6e67c080.freebuff.site/` (same dev server, port 3000).
- `ui-evidence/` is untracked; new screenshots `audit-01` … `audit-14` were written there for this audit. They are evidence, not source changes.

---

## 1. Current Architecture Diagram

### 1.1 Runtime layers

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Browser (React 18 + Zustand + IndexedDB)                                     │
│                                                                              │
│  UI: ChatInput / Mentions / ModelPicker / EffortControl                      │
│      MessageList → AssistantMessage → ReplyArea → ActivityTimeline           │
│                                   │            └ Reasoning (prompt-kit)      │
│                                   └ AnswerMarkdown                           │
│  Store: services/chat/store/* (Zustand, sessionCache, streaming controllers) │
│  Persistence: services/chat/db.ts — IndexedDB "chat-demo" v13                │
│      sessions, sessionSummaries, files, sessionsStaging, filesStaging,       │
│      memoryEntries, sessionMemory                                            │
│                                                                              │
│  send.ts (sendMessage / regenerateReply / editMessage / continueReply)       │
│      │                                                                       │
│      ▼                                                                       │
│  stream/index.ts  streamReply()  — turn state, retry loop, persistence      │
│      ├─ runResearchPhase()   (store/stream/research.ts)  [pre-model search]  │
│      ├─ planReasoning()      (services/reasoning/planner.ts)                 │
│      ├─ buildOpenAIRequest() (store/engine.ts)                               │
│      ├─ engineStream()       (services/chat/engineStream.ts)                 │
│      │     └ runChat()       (src/engine/chatEngine.ts)                      │
│      │           ├ ProviderAdapter: openai.ts | anthropic.ts                 │
│      │           └ executeToolCalls() (engine/tools/executor.ts)             │
│      │                 └ executeToolCall() (store/stream/tools.ts)           │
│      │                       └ runToolCallCycle() (tools/core/executor.ts)   │
│      │                             └ tool.execute() (tools/catalog/*)         │
│      ├─ consumeStream() → applyEvent() (reply.ts) → reply.blocks             │
│      └─ persist() → IndexedDB                                                │
│                                                                              │
│  Pure view derivation: view.ts buildReplyView() → steps/answer/sources       │
│                        activity.ts deriveActivityTimeline()                  │
└──────────────────────────────────────────────────────────────────────────────┘
                     │ fetch (OpenAI-compatible / Anthropic)
                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Provider endpoint                                                            │
│  • Gemo Cloud: same-origin `/v1` → Cloudflare Worker `worker/src/chat.ts`    │
│      (auth, upstream retry/429 backoff, SSE pass-through,                        │
│       model id translated to `gemo-2.7`, usage accounting)                   │
│  • Bring-your-own providers: direct browser fetch to provider baseUrl        │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Discovery facts

| Item | Finding | Evidence |
|---|---|---|
| Current branch / commit | `freebuff/9551fc24a29265c9a8d680e2` / `fc91b98`; working tree clean except untracked `ui-evidence/` | `git status`, `git log` |
| Main app architecture | Client-only SPA (Rspack + React) with one Cloudflare Worker for `/v1` proxy. No server-rendered conversation state. | `package.json`, `worker/src/index.ts`, `worker/src/chat.ts` |
| Conversation engine | New engine in `src/engine/` (`runChat`) wraps model rounds + tool rounds and emits `gemo.stream/1` protocol events. The legacy agent runtime has been removed; only the engine, the tool runtime and the chat store remain. | `src/engine/chatEngine.ts`, `src/services/chat/engineStream.ts`, `src/services/chat/engineEventMap.ts` |
| Streaming implementation | SSE decoded by `src/engine/sse.ts` inside the adapters; `engineEventMap.ts` maps engine events to `MessageStreamEvent`; `reply.ts applyEvent()` appends to `reply.blocks`; rAF-batched `flush(ctx)` writes to the Zustand store and `persist()` writes IndexedDB. | `src/engine/provider/openai.ts`, `anthropic.ts`, `engineEventMap.ts`, `reply.ts`, `store/stream/index.ts` |
| Message state management | Zustand `useChatStore` (`sessions` summaries, `sessionCache` sessions, `streaming` controllers). Messages are `UserMessage` / `AssistantMessage` with a discriminated `blocks` array. | `src/services/chat/store/core.ts`, `src/services/chat/types.ts` |
| Provider integration | `providers/store.ts` stores providers in localStorage (`chat-demo:providers`), supports `gemo-cloud` (built-in, `/v1`) and user-added OpenAI-compatible/Anthropic providers. Capabilities resolved per model in `reasoning/capabilities.ts`. | `src/services/providers/store.ts`, `src/services/reasoning/capabilities.ts` |
| Tool execution architecture | Central registry `tools/core/registry.ts` (9 tools). `engineStream.ts` builds a `ToolRegistry` of those tools with `permissions: []`, `timeoutMs: 600_000`, `parallelSafe` from the definition; execution goes through `store/stream/tools.ts executeToolCall()` → `tools/core/executor.ts runToolCallCycle()`. | `tools/core/registry.ts`, `engineStream.ts`, `store/stream/tools.ts`, `tools/core/executor.ts` |
| UI rendering architecture | `view.ts buildReplyView()` converts `reply.blocks` into `steps` (timeline) + one merged `answer`; `activity.ts deriveActivityTimeline()` converts steps into timeline items; `ActivityTimeline.tsx` renders header + rows; thinking uses `timeline/Reasoning.tsx`. | `services/chat/view.ts`, `activity.ts`, `components/messages/timeline/*` |
| Persistence mechanism | IndexedDB database `chat-demo` version 13, stores: `sessions`, `sessionSummaries`, `files`, `sessionsStaging`, `filesStaging`, `memoryEntries`, `sessionMemory`. Settings/providers/efforts/drafts/usage live in localStorage. | `src/services/chat/db.ts`, `settings.ts`, `providers/store.ts` |
| Legacy agent mode | Removed from source. Legacy storage keys purged at boot (`gemocode:agent-checkpoints`, `gemocode:agent-engine`); legacy block types normalized on load (`agent_step`→`tool_step`, etc.). Some legacy UI/type mappings remain (see §11). | `tools/legacyCleanup.ts`, `chat/branches.ts`, `tools/types.ts`, `main.tsx` |

### 1.3 Key files map

| Concern | Files |
|---|---|
| Reasoning controller | `src/services/reasoning/{types,planner,adapters,capabilities}.ts` |
| Request construction | `src/services/chat/store/engine.ts`, `openaiRequest.ts`, `requestSnapshot.ts` |
| Turn loop / streaming | `src/services/chat/store/stream/{index,context,tools,research,continueRound}.ts`, `streamPhases.ts` |
| Engine / protocol | `src/engine/{chatEngine,protocol,sse}.ts`, `src/engine/provider/{openai,anthropic,types}.ts`, `src/engine/tools/{registry,executor,schema,types}.ts` |
| Tool registry / runtime | `src/services/tools/core/{registry,executor,security,validation,result,stepFactory,stepLifecycle,prompt,types}.ts`, `catalog/{web,memory,skills,compact}.ts` |
| Search / research | `src/services/search/webSearch.ts`, `src/services/tools/research.ts`, `webUrlGuard.ts` |
| View / timeline model | `src/services/chat/{view,activity,reply,describe,types}.ts` |
| UI | `src/components/messages/{AssistantMessage,ReplyArea,MessageList,useReplyView}.tsx`, `timeline/{ActivityTimeline,Reasoning,shared,toolLiveStatus}.tsx`, `session/EffortControl.tsx`, `chatInput/{ChatInput,Mentions,ModelPicker}.tsx` |
| Persistence | `src/services/chat/db.ts`, `store/core.ts`, `store/sessions.ts`, `store/interruptedReply.ts` |
| Worker proxy | `worker/src/{index,chat,upstream,frames,models,errors}.ts` |

---

## 2. Thinking Activation and Reasoning Data Flow

### 2.1 Activation controls (what actually exists)

| Control | Location | Stored in | Default |
|---|---|---|---|
| Thinking switch (per-user, global) | Model menu (`ModelPicker` / settings) calls `setThinking()` | `localStorage['chat-demo:thinking']` | **On** unless the stored value is literally `'false'` (`settings.ts`, `thinking: read(KEYS.thinking) !== 'false'`) |
| Effort level (per provider+model) | `EffortControl.tsx` slider; `setModelEffort(providerId, modelId, level \| undefined)` | `localStorage['chat-demo:model-efforts']` | `undefined` = Auto (no effort field sent) |
| Per-message snapshot | `captureRequestSnapshot()` at `createReply()`/send time | `AssistantMessage.requestSnapshot` persisted inside the session | captured at send |
| Model capabilities | `capabilities.ts` `MODEL_OVERRIDES` / family rules / learned server receipts | `localStorage['chat-demo:effort-unsupported']` + `gemo:capability-cache:v2` | table-driven |
| Request snapshot for legacy messages | `deriveSnapshotFromMessage()` | computed on load | legacy flag when no provider owns the model |

Effective UI gating in `EffortControl.tsx`:

```ts
const modelThinks = active ? supportsThinking(active, modelMeta) : false
const modelCanDisable = active && modelMeta ? canDisableThinking(active.id, modelMeta, context) : true
const effectiveThinking = modelThinks && (thinking || !modelCanDisable)
const gated = !active || !modelId || supported.length === 0 || !effectiveThinking
```

So the effort slider only appears when the model supports thinking, has at least one effort level, and thinking is effectively on (either the user left it on, or the model has no off switch).

### 2.2 The single Reasoning Controller

Everything that decides reasoning on the wire goes through one function: `planReasoning()` in `src/services/reasoning/planner.ts`, which calls `resolveReasoningCapabilities()` then `getProviderReasoningAdapter(dialect).requestFields()`.

`ReasoningPlan` keeps six facts separate (`reasoning/types.ts`): supportsThinking, requested, canDisable, active, mode (`off|auto|effort|adaptive|budget`), and `wire` (exact body fields). `budgetReserve = decision.active` controls output-token reservation.

### 2.3 What happens in each scenario

#### 1. User enables Thinking
- `send.ts` builds reply via `createReply()`; `createReply()` captures `requestSnapshot` with `thinking: useSettings.getState().thinking` and the resolved effort (`core.ts`).
- `stream/context.ts createState()` reads `requestThinking = initial.thinking === true`, derives/loads snapshot, calls `planReasoning({requested, effort, providerId, providerKind, baseUrl, model})` for the **initial** plan.
- Inside the attempt loop, `planReasoning` is called again with `ctx.turnEffort` to produce `activeReasoning`.
- `buildOpenAIRequest()` computes output budget with `thinkingEnabled = plan.budgetReserve`, then `engineStream()` merges `plan.wire` into `extraBody`.
- For `glm-5.3` (dialect `zai`): `wire = { reasoning_effort: <effort> }` when an effort is set, otherwise `{}` (auto). Browser request log shows `"reasoning_effort":"medium"` for Thinking On.
- UIs that show reasoning: any `reasoning` delta the provider streams is mapped by `openai.ts reasoningTextFromDelta()` (aliases `reasoning_content`, `reasoning_text`, `reasoning`, `thinking`) or Anthropic `thinking` blocks, emitted as `reasoning.delta` / `reasoning.signature` → `engineEventMap` → `thinking` blocks → `view.ts` thinking step → `ActivityTimeline` `ThinkingRow`.

#### 2. User disables Thinking
- `settings.thinking = false` → snapshot `thinking: false`.
- `planReasoning` with `requested=false`: if `canDisable`, adapter returns `mode:'off'` and `wire = disabledFields(capabilities)`:
  - `none-effort` → `{ reasoning_effort: 'none' }` (GPT-5.1+/GPT-5.2+)
  - `thinking-disabled` → `{ thinking: { type: 'disabled' } }` (Anthropic, DeepSeek, GLM/Z.ai, Kimi K2)
  - `enable-thinking-false` → `{ enable_thinking: false }` (Qwen)
  - `omit` → `{}`
- For `glm-5.3` the browser request log confirms `"thinking":{"type":"disabled"}` and **no** `reasoning_effort` field.
- If the model cannot disable (`canDisable=false`: GPT-5/5.1 codex/pro, Kimi K3.1 Pro, Claude fable/mythos, DeepSeek R1, etc.), the plan returns `active: true, forced: true` and (Anthropic) `thinking: {type:'adaptive'|'enabled', display:'summarized'}` or `{}` for OpenAI-compatible. `constraint` text is attached only when `!requested && forced`.
- **Important:** the stream is never filtered. `stream/index.ts` has an explicit comment: “No hidden filter: any reasoning the provider streams is real output and stays in the reply.” `view.ts` likewise shows thinking blocks as emitted. Therefore, if a provider still streams reasoning while the switch is off (e.g., model default, or a gateway ignoring the disable field), the Thinking box **will still appear**.

#### 3. User changes effort
- `EffortControl` only offers `getSupportedEfforts(providerId, model)` (Auto = `null` plus each supported level). `setModelEffort()` writes localStorage.
- Next send captures it in the snapshot; `requestSnapshot.ts resolveSnapshotEffort()` clips it to the model capabilities (`undefined` if unsupported).
- `planReasoning` picks `mode:'effort'` and the adapter emits the dialect-specific field.
- If the provider rejects the reasoning parameter/value (HTTP 400/422), `stream/index.ts` catches it via `isEffortRejected(error)`: once per turn it strips the reasoning field and resends, and records learned facts (`markReasoningParamSupported`, `markEffortUnsupported`, `markEffortValueUnsupported`, `markReasoningParamUnsupported`) with 30-day TTL / localStorage. `error_recovery` stage text: `reasoning_effort rejected → resending without it`.
- If an effort value was learned unsupported, `resolveReasoningCapabilities()` filters it out of `efforts` (`isEffortValueSupported(...) !== false`).

#### 4. User changes the model
- Capabilities are resolved from the new model id + provider context; the effort slider re-renders `supported` stops for that model.
- `getActiveModelEffort()` calls `getValidEffort()` against the active model, so a stored effort that the new model does not support becomes `undefined` in requests (Auto).
- Existing messages keep their own `requestSnapshot` (model, thinking, effort); `ReplyArea.tsx` labels old replies from `message.requestSnapshot?.effort` (fix in commit `fc91b98`), not from the live selection.

#### 5. User changes the provider
- `providers/store.ts` keeps per-provider records; active provider id in `chat-demo:active-provider`. Capability resolution uses the provider's `kind`/`baseUrl` and dialect. A Claude model on a non-Anthropic gateway is downgraded to `protocol:'openai-chat', dialect:'openai-compatible', offStrategy:'omit'` (`resolveModelReasoningCapabilities`).
- Known gap: for bring-your-own providers the browser calls the provider directly (`fetch(baseUrl + '/chat/completions')`), so CORS and API keys live client-side.

#### 6. Provider does not support Thinking
- `resolveModelReasoningCapabilities()` returns `unsupported()` with `supportsThinking:false, efforts:[]` for models known not to reason (GPT-4/3.x, Llama, Mistral, Gemini 1/2, Claude < 3.7, unknown ids).
- `planReasoning` returns `supported:false, active:false, mode:'off', wire:{}`. No reasoning fields are sent. `supportsThinking()` gates the effort UI off; the Thinking switch UI may still render from settings but has no effect.
- If the model is unknown, `capabilities.supportsThinking=false` so no effort is sent (by design: unknown models get no reasoning grant).

#### 7. Provider rejects a reasoning parameter
- Covered by the rejection branch above (single strip-and-resend per turn). Headers: `effortRetried` flag in `ctx`; `markEffortValueUnsupported` when the rejected value is the one sent, else `markEffortUnsupported`, or `markReasoningParamUnsupported('thinking' | 'enable_thinking')`.
- Note: `isEffortRejected()` matches a broad regex (`reasoning_effort|enable_thinking|output_config|thinking|unknown argument…`) on any 400/422; it is not scoped to the parameter that was actually sent. A 400 caused by an unrelated invalid field whose message mentions “thinking” could strip reasoning unnecessarily. (P3, code-verified, confidence medium.)

### 2.4 End-to-end data flow (file → function)

```
setting (localStorage chat-demo:thinking, chat-demo:model-efforts)
  → core.ts createReply() / captureRequestSnapshot()          [requestSnapshot.ts]
  → store/stream/context.ts createState() + planReasoning()   [reasoning/planner.ts]
      → resolveReasoningCapabilities()                        [reasoning/capabilities.ts]
      → adapter.requestFields()                               [reasoning/adapters.ts]
  → store/stream/index.ts: activeReasoning = planReasoning(...)
  → engine.ts buildOpenAIRequest() (budget with thinkingEnabled = plan.budgetReserve)
  → store/stream/index.ts applyModelOutputBudget()
  → engineStream() extraBody = { ...extraBodyOf(request), ...plan.wire }
  → engine/provider/openai.ts | anthropic.ts  (wire fields + stream parsing)
  → engine/chatEngine.ts runChat()  (reasoning.delta / reasoning.signature accumulation)
  → engine/sse? no — engineEventMap.ts → MessageStreamEvent (content_block_start/delta/stop)
  → reply.ts applyEvent() → reply.blocks[] ThinkingPart {thinking, signature, startedAt, endedAt}
  → core.ts updateReply()/persist() → IndexedDB sessions store
  → view.ts buildReplyView() → ThinkingStep (merged consecutive)
  → activity.ts deriveActivityTimeline() → model_thinking event → ActivityItem('thinking')
  → ActivityTimeline.tsx ThinkingRow → Reasoning.tsx
```

### 2.5 Reasoning fields: supported / received / transformed / discarded / persisted

| Field | Where handled | Status |
|---|---|---|
| `reasoning_content`, `reasoning`, `reasoning_text`, `thinking` (string or `{content\|text}`) | `openai.ts reasoningTextFromDelta()` (priority order) | Received; first non-empty alias per delta wins (a delta carrying two aliases yields only the first) |
| `thinking` / `signature` blocks (Anthropic) | `anthropic.ts` content_block_start/delta (`thinking_delta`, `signature_delta`) | Received as `reasoning.delta` / `reasoning.signature` |
| `reasoning_tokens` / `thinking_tokens` usage | `openai.ts toUsage()`, `anthropic.ts usageFrom()` | Received into Usage; mapped by `engineEventMap.toMessageUsage()` → `MessageUsage.reasoning_tokens`; persisted in `message.usage`, not surfaced in the Thinking UI |
| `reasoning_effort`, `thinking:{type}`, `enable_thinking`, `output_config.effort` | `reasoning/adapters.ts` | Sent per dialect; request-level only |
| `budget_tokens` | `anthropicFields` for Claude 3.7/4.0–4.5 | Computed from `modelOutputCap` (`clampBudget`) and sent; not sent for adaptive 4.6+ |
| Historical reasoning sent back to model (tool rounds) | `chatEngine.ts` pushes assistant message with `reasoning` for the next model round; `openai.ts toWireMessage()` **drops** `reasoning`; `anthropic.ts toAnthropicMessages()` re-sends signed thinking blocks verbatim (and unsigned as signature:'' for compatible gateways) | Discarded for OpenAI-compatible; kept for Anthropic in-turn |
| Historical reasoning across user turns | `reply.ts toAssistantParam(reply)` only emits thinking blocks when `prefix && thinking` (continuation); otherwise text only | Not re-sent across turns |
| Persisted thinking | `ThinkingPart` stored in session.blocks in IndexedDB; `startedAt`/`endedAt` set by applyEvent/settleReply | Persisted; restored on reload (verified in browser) |
| Signatures | `ThinkingPart.signature` persisted; used only for Anthropic continuation prefix and in-turn tool rounds | Persisted |

### 2.6 Real vs inferred vs simulated

- **Real:** setting → snapshot → plan → wire fields (verified in request log for mock provider: `reasoning_effort`) → stream parsing → persisted thinking blocks → rendered Thinking box. Tool-call follow-up round carries `tools:true` and `hasToolResult:true` in the request log.
- **Inferred (not directly observable here):** whether a real provider actually honours `thinking:{type:'disabled'}` or `reasoning_effort`; whether real gateways stream the exact alias names; whether real Anthropic models require signed thinking for multi-turn continuity.
- **Simulated:** all browser UI evidence comes from the local mock provider scripted by `/tmp/ui-mock-provider.mjs`. The mock emits `reasoning_content` chunks only when `body.thinking?.type !== 'disabled' && body.reasoning_effort !== 'none' && body.enable_thinking !== false`. This mirrors the client's expected contract; it is not evidence about real providers.

---

## 3. Thinking Box UI and Design Analysis

### 3.1 Components

| Component | File | Role |
|---|---|---|
| `ThinkingRow` | `src/components/messages/timeline/ActivityTimeline.tsx` | Timeline row for a thinking step; computes active state, duration, trigger label, reason label, passes content to `Reasoning` |
| `Reasoning`, `ReasoningTrigger`, `ReasoningContent` | `src/components/messages/timeline/Reasoning.tsx` | prompt-kit–derived context provider + trigger button + animated max-height content |
| `Reasoning.module.css` | same folder | Styles: trigger 14.5px, chevron 0/180°, content max-height 0.15s transition, inner text 14px/1.6 |
| `TextShimmer` | `src/components/ui/TextShimmer.tsx` | Shimmer label while thinking is active (“Thinking…”) |
| `usePacedText` | `src/components/markdown/usePacedText.ts` | Paced reveal of reasoning text while streaming |
| `deriveActivityTimeline`, `thinkingSpanMs`, `formatDurationMs` | `src/services/chat/activity.ts` | Timeline model + duration |
| `buildReplyView` | `src/services/chat/view.ts` | Turns `thinking` blocks into `ThinkingStep`; merges only **consecutive** thinking blocks |
| `ReplyArea` | `src/components/messages/ReplyArea.tsx` | Computes `thinkingReason` from `message.requestSnapshot?.effort` and `view.steps` (tool work vs chat) |

### 3.2 Layout and visual hierarchy

- The Thinking box is a **row inside the Activity Timeline**, not a standalone message block. `ReplyArea` computes `variant = view.steps.length > 0 ? 'tools' : 'chat'` and renders `<ActivityTimeline>` for all steps; the answer markdown is rendered below by `AssistantMessage` (`AnswerMarkdown`).
- Live indicator (v2.15, Vibe-style): `ThinkingDots` (animated 3×3 dot grid) + shimmer `Thinking`; when the message has thinking/effort on, the reason text follows after a `·` separator (`Working through your question · Medium` or `Deciding which tools to use and in what order · Medium`). The old `Generating response…` wording is retired: `actGeneratingResponse` now resolves to `Thinking` and `toolLiveStatus` falls back to `messageThinking`.
- Header: `deriveActivityHeader()` drives the collapsible block header. While streaming it renders the dot grid + live title (`liveTitle`, default `Thinking`) with the reason beside it; after completion it renders `Completed` (<2 s) or `Worked for Xs` (≥2 s), or `Failed`/`Cancelled` from `outcome` (`message.error` / `message.status==='stopped'`).
- Row trigger label (`ThinkingRow`):
  - active/generating: dot-grid lead icon (or check-circle when settled) + shimmer `Thinking`.
  - completed with duration: `Thought for Xs` (i18n `reasoningThoughtFor`).
  - fallback: `Thinking`.
  - Reason text appended after label when completed: `Working through your question · Medium` (chat) or `Deciding which tools to use and in what order · Medium` (tool work). Effort label comes from `EFFORT_LEVEL_KEYS` using `message.requestSnapshot?.effort` (or live effort only while streaming and only if message.thinking is true).
- Search rows (v2.15, Vibe-style): a `Searched` row with a chevron toggles an inline results card — query header + `{count} results`, `All / Web / News` filter chips when results split, and source rows with favicon, title and domain (or `News` badge). Rows open the source in a new tab; double-click still focuses the message citations.
- Content: Markdown inside `ReasoningContent` (`markdown` prop, `disableLink`), rendered at 14px/1.6 with `usePacedText` reveal.

### 3.3 Expand / collapse behavior

`Reasoning` owns open state via context (`open`/`onOpenChange` optional, uncontrolled otherwise):

```tsx
useEffect(() => {
  if (isStreaming && !wasAutoOpened) {
    if (!isControlled) setInternalOpen(true)
    setWasAutoOpened(true)
  }
}, [isStreaming, wasAutoOpened, isControlled])
```

- Auto-opens on first `isStreaming === true` and **stays open after completion**. The file comment says “open automatically while reasoning streams and KEEP it open after the turn completes.” Also note the comment at top of `Reasoning.tsx` and the comment in `ActivityTimeline.tsx` still claim “auto-collapse” / “يُطوى تلقائياً” — stale comments (P3).
- User can toggle via `ReasoningTrigger` button (`aria-expanded={isOpen}`).
- `ReasoningContent` uses `ResizeObserver` to keep `maxHeight = innerRef.scrollHeight` while open; collapsed is `maxHeight: 0px` with `overflow:hidden`.

### 3.4 States

| State | Behavior | Evidence |
|---|---|---|
| Loading / active | `active = streaming && lastBlock.startedAt && lastBlock.endedAt === undefined`; trigger shows shimmer `Thinking…`; `SquaresLoader` for the timeline header; `ReasoningContent loading={active \|\| paced.catching}` | `ActivityTimeline.tsx`, browser audit-02 (streaming) |
| Streaming updates | New thinking deltas append to the same block; `usePacedText` reveals text; `ResizeObserver` grows the container | `store/stream/index.ts consumeStream`, `Reasoning.tsx` |
| Completed | `settleReply` closes open thinking block with `endedAt`; trigger becomes `Thought for Xs` + reason/effort label; content remains open | `reply.ts settleReply`, browser audit-03 |
| Error | Timeline header shows `Failed`; thinking rows remain visible; error notice below with Retry if retryable | browser audit-11 |
| Cancellation | `settleReply(...,'stopped')` closes open thinking block; header shows `Cancelled`; partial reasoning preserved; Continue button appears if `canContinueReply` | `reply.ts`, `AssistantMessage.tsx`, browser audit-12 |
| No thinking content | If provider streams no reasoning, no `model_thinking` event exists; no Thinking box appears even when the switch is on | `view.ts` only pushes a thinking step when `block.thinking` non-empty; browser audit-07 (thinking off) |
| Effort label | Shown from snapshot effort; when no effort set (Auto) label is omitted or only base reason shown | `ReplyArea.tsx` |
| Duration | `thinkingSpanMs()` from first `startedAt` to last `endedAt` (or now while streaming); `formatDurationMs()` rounds to seconds | `activity.ts` |
| Token info | Not displayed in the Thinking row. `usage.reasoning_tokens` exists on the message but is not rendered there. | no reference in `ThinkingRow`; `types.ts MessageUsage` |

### 3.5 Conditions that can hide the Thinking box or its content

1. No `thinking` block in `reply.blocks` (provider sent none, or non-reasoning model) → no step (`view.ts`).
2. `block.thinking` is empty string → `mergedThinking` not created (`else if (block.thinking)` in `view.ts`); a block with only a signature is not shown.
3. Thinking blocks separated by a non-thinking block are **not** merged — a separate Thinking row per model round (`mergedThinking = null` when a `tool_step`/`process_stage`/`research_progress`/`text` or other non-thinking block appears). Observed in browser audit-08: two `Thought for 0s` rows around one tool call.
4. `reply.blocks` filtered to `tool_step`/`thinking` on empty-response retry (`stream/index.ts` retry path) — `process_stage` scaffolding dropped, thinking kept.
5. History/continuation: thinking blocks are not re-sent to the model except Anthropic prefix with `thinking` enabled (`reply.ts toAssistantParam`); this affects model behaviour, not display.
6. `ActivityTimeline` returns `null` when `steps.length === 0`; the Thinking box lives inside it, so if no thinking step exists the timeline may still render for tools, but no Thinking row.
7. Header collapse: `ActivityTimeline` has a single `open` state (default `true`) for the whole block; collapsing hides all rows including Thinking. Per-row `Reasoning` is independent.

### 3.6 Duplicate, legacy or unused Thinking components

- No second Thinking component was found; `Reasoning.tsx` is the only implementation. `ReasoningTrigger` and `ReasoningContent` are only used by `ThinkingRow`.
- `ThinkingPart.elapsedSeconds` exists in `types.ts` but is never set or read in the current code (duration is computed from `startedAt`/`endedAt` via `thinkingSpanMs`).
- `getThinkingSeconds()` in `reply.ts` is exported but not referenced by the Thinking UI (legacy helper).
- `thinkingReason` strings live in `ReplyArea.tsx`; older reports mention prompt-kit behavior (auto-collapse) that the code no longer follows (stale comments only).

### 3.7 Accessibility / responsiveness

- Trigger is a real `<button type="button">` with `aria-expanded`; visible focus outline in CSS (`:focus-visible`).
- `ActivityTimeline` header is a button with `aria-expanded`, `aria-label` from i18n; list is `<ol role="list">`; rows are `<li role="listitem">`; expandable rows use `role="button"`, `tabIndex=0`, Enter/Space handlers.
- Reasoning content is inside `overflow:hidden` with `maxHeight` animation; no `aria-hidden` on the collapsed container (screen readers may still traverse collapsed content). (P3 accessibility note.)
- Responsive: no viewport-specific branch in the Thinking components; layout depends on parent CSS. Screenshot `audit-13-mobile.png` (390px width) shows the same timeline/Thinking layout stacked; no horizontal overflow was observed in the captured viewport.

---

## 4. Complete Timeline Lifecycle

### 4.1 Pipeline

```
provider stream
  → engine adapter events (text.delta, reasoning.delta, tool_call.delta)
  → engineEventMap.ts  → MessageStreamEvent (content_block_start/delta/stop, message_delta)
  → reply.ts applyEvent() → reply.blocks[]  (TextPart, ThinkingPart, ServerToolBlock, ToolStepPart, ProcessStagePart, ResearchProgressPart)
  → core.ts updateReply() → Zustand sessionCache + IndexedDB persist()
  → view.ts buildReplyView(reply, streaming) → { steps, answer, sources, searchResults }
  → activity.ts deriveActivityTimeline(steps, {streaming, variant}) → { items, active, doneCount, summary, empty }
  → activity.ts deriveActivityHeader(steps, {streaming, outcome, now}) → { phase, durationMs, empty }
  → ActivityTimeline.tsx → header button + <ol> rows (ThinkingRow, SearchRow, PagesRow, ResearchRow, ToolRow, GroupRow, NarrationRow)
```

Key characteristics:

- **Event definitions:** `ActivityOperation` (31 values), `ActivityEventType` (`tool_lifecycle | engine_stage | server_tool | model_thinking | model_narration | research_progress | image_progress`), `ActivityStatus` (`pending | active | completed | failed | cancelled | skipped`) in `activity.ts`.
- **Event producers:** `store/stream/tools.ts executeToolCall()` creates `tool_step` + `tool_execution` `process_stage` + heartbeat; `store/stream/research.ts` creates `research_progress` + synthetic `server_tool_use` / `web_search_tool_result`; `engineStream.ts` / `engineEventMap.ts` create text/thinking blocks; `stream/index.ts` emits `error_recovery`, `final_response`, `completion` process stages.
- **Event adapters:** `eventFromToolStep()`, `eventFromStage()`, `itemFromEvent()` in `activity.ts`; `buildReplyView()` in `view.ts` (splits blocks into steps; moves `text` blocks out of the timeline into the single answer).
- **Stream handlers:** `consumeStream()` in `stream/index.ts` updates blocks and triggers rAF-batched `flush(ctx)`.
- **State transitions:** `stepFactory.ts createToolStep()` (`running`) → `stepLifecycle.ts settleToolStepBlock()` (`done` / `failed` / reason / `aborted`) → `finalizeRunningSteps()` on terminal paths; `reply.ts settleReply()` closes thinking `endedAt`, and turns running `tool_step`→`aborted`, active `process_stage`→`failed/'interrupted'`.
- **Persistence:** all blocks live inside `AssistantMessage.blocks` in the `sessions` IndexedDB store (saved by `persist(sessionId)` after updates). There is no separate timeline store.
- **Restoration after reload:** `sessions.ts ensureSessionLoaded()` → `db.loadSession()` → `normalizeSession()` (legacy block names normalized) → `settleInterrupted()` converts pending/streaming replies to `stopped` with `autoResume:true`; `view.ts`/`activity.ts` rebuild the identical timeline from stored blocks. Verified in browser (audit-09).
- **Cleanup/deletion:** deleting a session removes its session/summary/files rows (`db.deleteSession`); per-reply timeline blocks disappear with the branch/message. `clearToolSession(sessionId)` clears runtime live phase on delete. No periodic pruning of old blocks.
- **Real vs UI approximation:** most rows are derived directly from persisted blocks. However (a) `deriveActivityHeader` duration is computed from block timestamps; (b) `model_thinking` / `model_narration` events are synthesized from block presence with `status:'completed'` and `timestamp:0` (no real start/end for narration); (c) `server_tool` rows for explicit `@web`/`@deepresearch` come from locally synthesized `server_tool_use` blocks (name `deepseek_web_search`), not from a provider-native server tool; (d) the `completion` stage label `${toolSteps} tool step(s) · ${filesDelivered} file(s) delivered` is emitted only when `toolsEnabled && toolSteps > 0`.

### 4.2 Complete activity type table

Legend for “Can it disappear?”: D = only through UI collapse (`ActivityTimeline` `open` toggle) or session deletion; S = silently dropped/normalized by code under conditions.

| Activity type (operation / eventType) | Who creates it | Event that starts it | What changes status | What completes it | Where stored | How rendered | Can disappear? | Can duplicate? | Survives reload? |
|---|---|---|---|---|---|---|---|---|---|
| Thinking (`thinking` / `model_thinking`) | `view.ts` from `thinking` reply blocks; provider deltas via `engineEventMap.ts` | `content_block_start type:thinking` / first `reasoning.delta` | `applyEvent content_block_stop` sets `endedAt`; `settleReply` closes open block | block stop or reply settle | `reply.blocks` ThinkingPart → IndexedDB | `ThinkingRow` → `Reasoning` (prompt-kit) inside timeline | Requires non-empty `block.thinking`; collapsed with timeline header (D) | Yes: one row per model round when a non-thinking block sits between thinking blocks (audit-08) | Yes |
| Web search — model tool (`web.search` / `tool_lifecycle`) | `store/stream/tools.ts executeToolCall()` for `web_search` | Model emits `tool_calls` for `web_search`; engine calls `executeToolCall` | `runToolCallCycle` → `settleStep('done'\|'failed'\|reason)` | `web_search` tool resolves (`searchWeb`) | ToolStepPart in reply.blocks → IndexedDB | `SearchRow` (query clickable → search panel with sources) | Only with timeline collapse (D) | No within a turn unless model repeats; engine duplicate guard refuses >3 identical calls | Yes |
| Search — explicit `@web` / `@research` / `@deepresearch` (`web.search` or `research` / `server_tool` + `research_progress`) | `runResearchPhase()` in `store/stream/research.ts` before the model call | `initial.search === true` (set only by sendMessage regex for `@web\|@research\|@deepresearch` or draft tool `deepresearch`) | `patchResearch()` phases; search results appended as blocks | `runDeepResearch()` resolves, or single `searchWeb()` resolves | Reply blocks (`research_progress`, `server_tool_use`, `web_search_tool_result`) → IndexedDB | `ResearchRow` (phase/chips, opens source panel) and/or `SearchRow` | If `web_search` tool disabled, only a system notice, no block | Searches list can contain many queries; rows merged by kind in view | Yes (blocks persisted) |
| Reading URLs (`web.read` / `tool_lifecycle` or `server_tool`) | `web_open` tool call; `readPage()` fetches + `r.jina.ai` fallback | Model `tool_calls` for `web_open` (or deep-research internal reads, which are NOT separately represented as blocks) | tool executor settles | fetch success / failure | ToolStepPart → IndexedDB | `ToolRow` (default) or `PagesRow` when a `read_link`/`open` step exists | Collapse (D) | Possible if model repeats; duplicate guard | Yes |
| Tool calls (generic `tool_lifecycle`) | `store/stream/tools.ts` for every tool call | Model `tool_calls` | `runToolCallCycle` outcome | tool execute resolves/rejects | ToolStepPart → IndexedDB | `ToolRow` with icon/label from `toolActivity()`; expandable details (summary/diff/file/error) | Collapse (D) | One row per call; same round = multiple rows in order | Yes |
| Python execution (`terminal.script`) | **None in current code.** `toolActivity()` maps `python_run`/`run_js` but no such tool is registered. | — | — | — | — | Dead `ToolRow` branch only | n/a | n/a | n/a |
| File creation / editing (`file.create` / `file.edit` etc.) | Only via `web_download` (`file.download`) → `fileBlock`; legacy file tools (`write_file`, `edit_file`, …) are not registered | tool call resolves with `result.fileBlock` | executor settles | tool resolves | file block content in ToolStepPart; delivered file also appended as `isDelivery` text block | `ToolRow` with file preview; `GroupRow` groups ≥3 completed file ops only in `variant==='tools'` (note: `web_download` is in FILE_GROUP_OPERATIONS only if mapped to file.download) | Collapse (D) | No (one row per call) | Yes |
| File processing | No registered processor/tool; `zip_inspect`, `image_analyze` etc. are legacy mappings only | — | — | — | — | Dead mappings | n/a | n/a | n/a |
| Browser activity | No preview/browser tools registered; `preview_run` mapping is dead | — | — | — | — | Dead mapping | n/a | n/a | n/a |
| Errors (`error_recovery` / `engine_stage`; failed tool rows; failed search rows) | `stream/index.ts` `emitStage(ctx,'error_recovery', ...)`, executor failures, `settleStep('failed')` | error caught / tool rejected / search failed | `settleStage(...,'done'\|'failed')` | retry succeeded/failed or turn ended | ProcessStagePart / ToolStepPart → IndexedDB | `ToolRow` / `SearchRow` failed states; error notice + Retry under answer | Collapse (D); internal stages gated out by `stageGate` | **Yes**: consecutive identical `error_recovery` rows are NOT merged (only consecutive completed `verification` merges) — 3 identical rows observed in audit-11/12 | Yes |
| Retry (`error_recovery`, stage text “Connection lost — reconnecting”, “Provider is busy”, “retrying”) | `stream/index.ts` retry loop (`networkAutoRetry`, `autoRetryRateLimit`, empty-response retry, token-session refresh) | retryable failure before content | `settleStage` on resume/fail | next attempt success or budget exhaustion | ProcessStagePart → IndexedDB | `ToolRow` with `recoveryLabel` (rate limit → `actRateLimitWait`; `connection lost` → `actReconnectWait`) | Collapse (D) | Yes (see Errors) | Yes |
| Cancellation (`cancelled` status / header `Cancelled`) | `settleReply(reply,'stopped')`; `runWithTimeoutFence`; `canContinueReply` Continue button | user Stop (`AbortController.abort()`), timeout, interruption | `stepStatus` maps `user_cancelled/aborted/interrupted` → `cancelled`; header from `outcome` | reply settle | reply.status/stopReason + blocks → IndexedDB | Header `Cancelled`; running tool rows marked `aborted`/`cancelled`; Continue button | Collapse (D) | n/a | Yes (audit-12) |
| Completion (`completion` / `engine_stage`, header `Completed`/`Worked`) | `stream/index.ts` after attempt loop (`emitStage(ctx,'completion', ...)` when toolsEnabled && toolSteps>0); header from `deriveActivityHeader` | tools completed or reply settled | `settleStage` done/failed (verification issues) | reply settle | ProcessStagePart → IndexedDB; header is derived on render (not stored) | Header button; `completion` row via `ToolRow` (shield icon, “Completed”) | `completion` row absent when no tools; internal stages gated | Header recomputed each render; completion row once per turn | Yes |
| Narration (`narration` / `model_narration`) | `view.ts` for `text` blocks that are not template/delivery — wait: `buildReplyView` pushes text blocks into `answerText`, not `steps`; `deriveActivityTimeline` has a `case 'text'` branch for `PreambleStep`, but `buildReplyView` never creates a `text` step | — | — | — | — | `NarrationRow` exists but is effectively unreachable from current `buildReplyView` | Always (no step created) | n/a | n/a |

Additional rows produced by `deriveActivityTimeline` grouping/merging:

- `verification` stages are merged only when two completed verification stages are adjacent (`absorbed`). `verifyBridge` defers a verification row when file operations are grouped.
- In `variant==='tools'`, ≥3 consecutive completed file operations are collapsed into a `GroupRow` with `children` (mutations of item id `group-…`).
- `active` item: last active/pending event preferring non-thinking/non-narration; used by `useToolLiveStatus` for the live title.

### 4.3 Suppression rules found (complete list)

1. `stageGate.ts shouldEmitStage()` returns false for `INTERNAL_ORCHESTRATION_STAGES` = `tool_selection, observation, evaluation, judgment, final_response` — so `emitStage(ctx,'observation',...)` and `emitStage(ctx,'evaluation',...)` in `store/stream/tools.ts` are silently not added to `reply.blocks`. This is a gate, not a permission issue.
2. `TOOL_PIPELINE_STAGES` (`planning, delegation, verification, completion`) are only emitted when `toolsRound` is true. `emitStage` receives the `toolsRound` from context; when `toolsEnabled=false`, these stages are suppressed.
3. `view.ts` returns before creating a thinking step when `block.thinking` is empty; skips `text` blocks with `isTemplate` or `isDelivery`; skips `read_link` server_tool_use without URL and result.
4. `activity.ts`: `eventFromStage()` returns null unless `stageMapping()` maps the stage (`planning, error_recovery, verification, completion, delegation`); so `tool_selection/observation/evaluation/judgment/final_response` can never render even if persisted from old sessions.
5. `activity.ts` summary excludes `model_thinking`, `model_narration`, “internal” events, and absorbed verification; the `items` list does not apply `HIDDEN_STAGES` or `DISCOVERY_TOOLS` filtering (see §11).
6. `ActivityTimeline.tsx`: the whole block can be collapsed by the user; `passThroughSteps` currently only `image` steps; image rows render via `ReplyArea` `StepItem` (and `image.generate` steps of type image return `null` inside timeline).
7. `store/stream/tools.ts`: a tool call already in `ctx.blockedRepeatCalls` returns without creating a step; duplicate guard message is pushed to the tool trail by the engine path.
8. `stream/index.ts`: on empty-response retry, all blocks except `tool_step` and `thinking` are dropped (`blocks: filter(type === 'tool_step' || type === 'thinking')`).
9. `engineEventMap.ts`: after `stream.completed` / `stream.failed` / `stream.cancelled`, `finished = true` drops all further mapped events.
10. No permission checks suppress timeline rows. Tool execution has no approval/permission gate (`permissions: []`, `granted: new Set()`, `security.ts` says the approval system was removed).

---

## 5. Web Search — Activation and Execution

### 5.1 Is Web Search native or an application tool?

Web Search is **an application capability**, not a provider-native server tool. The UI blocks mimic the Anthropic server-tool shape (`server_tool_use`, `web_search_tool_result`) for rendering, but execution happens in the browser / client code:

- `src/services/search/webSearch.ts searchWeb(query, signal)` performs parallel browser `fetch` calls to public sources.
- `src/services/tools/research.ts runDeepResearch()` orchestrates query planning (via `completeText` on the active model), parallel searches, page reads, cross-verification and source-pack assembly.
- The Worker proxy (`worker/src/chat.ts`) only proxies `/v1/chat/completions`; it has no search endpoint.

### 5.2 The two distinct Web Search paths

**Path A — explicit user mention (pre-model, client-side)**

Trigger in `src/services/chat/store/send.ts sendMessage()`:

```ts
const toolToken = draftState.tool === 'deepresearch' ? '@deepresearch ' : ''
const activeText = `${toolToken}${text}`
const searchRequested = /@(?:deepresearch|research|web)\b/i.test(activeText)
const toolsRequested = /@tools?\b/i.test(activeText)
const messageText = activeText.replace(/@(?:deepresearch|research|web|tools?|3d|plugin)\b\s*/gi, ' ')…
const sentTools = searchRequested ? ['deepresearch'] : []
…
const reply = { ...(searchRequested ? { ...createReply(), search: true } : createReply()), ...(intent ? { intent } : {}) }
void streamReply(sessionId, reply, { history, question, tools: toolsRequested, ... })
```

- `@web`, `@research`, and `@deepresearch` all set `reply.search = true` and `question.tools = ['deepresearch']`. They are **not** distinguished from each other.
- `stream/index.ts streamReply()` calls `runResearchPhase(ctx)` before the model request. In `research.ts`:
  - `wantSearch = ctx.initial.search === true` (only when `!ctx.request.prefix`).
  - If `web_search` tool disabled in Settings → Tools: sets `ctx.searchNotice` explaining search is off; no search blocks.
  - If `deep_research` tool enabled (default: `enabled: true` in `builtinTools()`) → full deep-research pipeline (`runDeepResearch`): planner produces ≤8 queries (or fallback variants), searches run in up to 3 parallel “researchers” (direct parallel `searchWeb` calls, no subagents), up to 8 pages read via `readPage`, optional LLM cross-verification (if ≥2 pages), source pack injected as `ctx.searchContext`; progress exposed as `research_progress` + synthetic `server_tool_use` (`name: 'deepseek_web_search'`) blocks.
  - If only `web_search` enabled and `deep_research` disabled → single `searchWeb(extractSearchQuery(question))`, result injected via `buildSearchContext(query, hits)`; `server_tool_use`/`web_search_tool_result` blocks created with `kind:'search'`.
- `ctx.searchContext` is injected into the system prompt by `buildOpenAIRequest()` (`searchContext`), not as tool results. The model is not offered the `web_search` tool in this path unless `@tools` was also present.

**Path B — model tool call (only when `@tools` / `request.tools === true`)**

- `context.ts`: `toolsEnabled = request.tools === true`; `stream/index.ts` builds `toolsDecl = buildToolDeclarations(ctx.toolAvailability)` (all enabled registered tools) and sets `tools: ctx.tools, tool_choice: 'auto'`.
- `openai.ts` sends `tools` + `tool_choice:'auto'`; `anthropic.ts` sends `tools` + `tool_choice:{type:'auto'}`.
- The model decides whether to call `web_search` (schema: `{query: string, maxLength 160}`), `web_open`, `web_download`, `http_request`, memory/skill/compact tools.
- Tool execution: registry → `runToolCallCycle()` → `webSearchTool.execute()` → `searchWeb(query, signal)`; result text posted back as a `role:'tool'` message paired by `tool_call_id`; engine loop continues until the model answers or `maxToolRounds` is reached.
- So: **the model can call search without a specific user web-search selection only when the turn was started with `@tools`**. In a plain chat (`toolsEnabled=false`), tools are never declared, so the model cannot call `web_search`, `web_open`, or any other tool. (Confirmed in browser: normal “hello audit” request had `hasTools:false`; `@tools use tool` request had `hasTools:true`.)

### 5.3 Search providers supported

All in `src/services/search/webSearch.ts`; `searchWeb()` runs them in parallel with `Promise.all` and merges:

| Source | Endpoint / method | Notes |
|---|---|---|
| Wikipedia | `{ar,en}.wikipedia.org/w/api.php?action=query&list=search` | Arabic query → ar wiki, else en |
| DuckDuckGo Instant Answer | `api.duckduckgo.com/?format=json` | abstract + related topics |
| DuckDuckGo Lite | `lite.duckduckgo.com/lite/` (direct fetch; fallback `r.jina.ai`) | HTML/regex scrape, up to 8 hits |
| Hacker News | `hn.algolia.com/api/v1/search` | up to 4 |
| Stack Overflow | `api.stackexchange.com/2.3/search/advanced` | up to 4 |
| Reddit | `reddit.com/search.json` | up to 4, custom UA |
| GitHub | `api.github.com/search/repositories` | up to 3 repositories |
| Wikidata | `wikidata.org/w/api.php?action=wbsearchentities` | up to 3 |
| Open Library | `openlibrary.org/search.json` | up to 3 |
| Crossref | `api.crossref.org/works` | up to 3 |
| OpenAlex | `api.openalex.org/works` | up to 3 |

No paid SERP API or Bing/Google API is present. All are public/CORS-dependent endpoints called from the browser (or Worker? no — client-side). Real-network reliability therefore depends on each public endpoint's CORS and rate limits; this was not tested live against those endpoints in this audit (only code inspection).

### 5.4 Query generation, ranking, deduplication, citations

- **Queries:** Path B uses the model-supplied `query`. Path A single search uses `extractSearchQuery(question)` — strips common lead phrases (“search for”, “what is”, “ابحث عن”, …), removes quotes, truncates at word boundary to 120 chars. Deep research planner asks the active model for a JSON array of ≤8 queries; fallback is the question slice plus two variants (`latest <year> news`, `comparison milestones`); if fewer than 3, adds variants.
- **Multiple searches:** independent tool calls in one model reply are allowed (`parallelSafe: true` for web tools; engine runs a batch in parallel only when every tool in the batch is `parallelSafe`, otherwise sequentially). `searchWeb` caches results per normalized query for 90 s (max 40 entries) and coalesces identical in-flight queries. If merged hits < 4, it retries once with a simplified query (≤6 significant terms).
- **Ranking:** `relevanceScore = textScore + 0.15 * recencyBonus`; `textScore` = weighted substring matches in title (2) and snippet (1), normalized by `terms.length*2`; `recencyBonus` = half-life 365 days on `publishedAt`; Arabic normalization applied for matching. Merging uses round-robin across source pools, each pool sorted by relevance, capped at 18 hits, max 3 per domain, URL-deduplicated.
- **Citations:**
  - Path A: `buildSearchContext()` formats results as `[n] title [date] (url)\n snippet` with grounding instructions (“cite inline as [1], [2]”, “never fabricate citations”) and snippet sanitization (`sanitizeSnippetForPrompt` neutralizes “ignore previous instructions”, `system:`, code fences). The model writes markdown citations as plain `[n]`. The UI's `SourceRegistry` in `view.ts` builds `sources` from provider citation deltas and from `web_search_tool_result` blocks; it renders `[citation:n]` marks only for text-block `citations` arrays, and the deep-research `server_tool_use` results populate `searchResults` and the search panel.
  - Path B: `web_search` tool output includes `Cite sources inline as [1], [2]`; citations are plain text in the model answer; the tool step's result detail is not automatically converted into `sources` chips (the `view.ts` source registry reads `web_search_tool_result` blocks, which only path A creates).
- **Opening URLs:** Path B uses the `web_open` tool (`readPage()`): validates URL with `validateWebUrl()` (SSRF guard — public http(s) only), fetches page (12 s timeout), extracts readable text with `DOMParser` (`htmlToText`, strips script/style/nav/etc., caps 6000 chars), falls back to `https://r.jina.ai/<url>`, wraps output in `wrapUntrusted()` anti-prompt-injection frame. Path A deep research calls `readPage` directly for up to 8 URLs.
- **Failures:** `searchWeb` catches every source individually and returns `[]`; an empty result is returned to the model as `ok:true, 'No results found…'` (tool) or as a research failure notice when all sources fail (`runDeepResearch` returns `{ok:false, reason:'network_error'}`). Tool-level network failures are retried once in `runToolCallCycle` only when `retryOnTransient` and `reason==='network_error'` (wait 900 ms). `fetchWithRetry` retries 429/5xx twice with exponential backoff.
- **Timeline:** Path A creates `SearchRow`/`ResearchRow` blocks; Path B creates a normal `ToolStepPart` for `web_search`/`web_open`, rendered as `SearchRow` (when tool is `web_search` → `toolActivity` maps to search) or `ToolRow`. Both persisted in reply.blocks and survive reload.

### 5.5 Search settings

- `Settings → Tools` toggles `web_search`, `web_open`, `web_download`, `http_request`, `deep_research` (`integrations/store.ts builtinTools`, `isToolEnabled(key)`). Default all enabled. `buildToolDeclarations()` filters registry tools by `settingsKey`; the research phase separately checks `isToolEnabled('web_search')` and `isToolEnabled('deep_research')`. `deep_research` has no registry entry — it is a pipeline switch, not a model-declared tool.

---

## 6. Complete Tool Catalog Inventory

Registry source: `src/services/tools/core/registry.ts` → `ALL_TOOLS = [...webTools, ...memoryTools, ...skillTools, compactContextTool]`. Only these 9 tools can ever be declared to a model. All have `approval: none` (no approval system exists; see `tools/core/security.ts`), `permissions: []` on the engine definition, and receive an `AbortSignal`.

Common execution facts:

- **Dispatch:** `engineStream.ts buildRegistry()` registers every declared tool as `ToolDefinition { id:'gemo:<name>', name, description, inputSchema, permissions: [], timeoutMs: 600_000, parallelSafe: getTool(name)?.parallelSafe === true, execute: (input, ctx) => { await executeToolCall(ctx, {id: ctx.callId, name, arguments: JSON.stringify(input)}); … return paired tool message content } }`.
- **Validation:** `engine/tools/schema.ts` validates parsed arguments against the tool schema before `execute`; `tools/core/executor.ts` validates again with `parseToolArguments` (including `repairModelJson`) + `validateAgainstSchema`.
- **Timeout:** engine-level `withTimeout` uses the registry's `timeoutMs` (600 000 ms); the real bound is the inner fence `runToolCallCycle` → `runWithTimeoutFence(tool.name, tool.timeoutMs * 1.5, …)`. So the effective timeout is 1.5× the catalog value below, and the engine 600 s timeout effectively never fires for registered tools (P3 mismatch).
- **Retry:** only when the tool returns `{ok:false, reason:'network_error'}` and `retryOnTransient === true`: one retry after 900 ms, only if the turn signal is not aborted.
- **Cancellation:** user Stop aborts `ctx.controller.signal`; the fence aborts the tool's inner `AbortController`; already-aborted signal rejects before execution (“Cancelled: the run was stopped before this tool could execute.”). Tools that do not listen to `context.signal` internally cannot be interrupted mid-fetch beyond their own timeout.
- **Output:** each `ToolExecuteResult { ok, summary, output, reason?, fileBlock?, imageBlocks? }` → `tools/core/result.ts trailContentFor()` → `[tool:<name> status:success|failed]` + compact JSON envelope + body, capped by `capToolOutput()` (per-tool budget or `toolOutputBudget` setting, min 16 000 chars; `http_request` keeps tail). Returned to the model as `role:'tool'` with matching `tool_call_id`.
- **Timeline representation:** every call creates a `ToolStepPart` (running→done/failed) via `stepFactory.ts` / `stepLifecycle.ts` before `execute`, plus a `tool_execution` `process_stage` (hidden by `stageGate` from display, visible to watchdog/heartbeat). `activity.ts toolActivity()` maps tool id → operation/icon/label.

### 6.1 Inventory

| Tool ID | Display name (label key) | Model-facing description (verbatim summary) | Input schema | Executor (implementation) | Output format | Permissions / approval | Actual timeout (fence) | Cancellation | Retry | Timeline | Tests | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `web_search` | Web search (`actSearchingWeb` / `actSearchedWeb`); `toolNameWebSearch` in shared | “Search the web for up-to-date information. Returns a list of results with title, URL and snippet. Use for facts, news, prices, or anything you are unsure about. Independent queries may be issued as multiple tool calls in the same turn.” | `{query: string (maxLength 160)}` required `query` | `tools/catalog/web.ts webSearchTool.execute` → `searchWeb(query, context.signal)` (11 public sources, merge/rank) | Text: `Web search results for "<q>"…\n\n[1] title\nURL: …\nsnippet (≤420 chars)…Cite sources inline as [1], [2]…`; empty → `ok:true` “No results found…” | none / none | 30 s ×1.5 = 45 s | Yes (AbortSignal passed to `searchWeb`/fetches; pre-abort check) | Yes on `network_error` (`retryOnTransient:true`) | `SearchRow` via `toolActivity` (`web.search`); result detail expandable | `tests/tools-v2.test.mjs` (parallel/multi-invoke/pairing uses `web_search` with fake/local fetch), `tests/tool-contract.test.mjs` (every registered tool has execute + complete contract). No live-network test. | **Verified in code + contract tests; live network not verified (mock only).** |
| `web_open` | Open link (`actReadingPage` / `actReadPage`) | “Open a web page and return its readable text content. Use after web_search to read the full content of a promising result URL. Accepts absolute public http(s) URLs only.” | `{url: string}` required `url` | `catalog/web.ts webOpenTool.execute` → `validateWebUrl()` (SSRF) → `readPage()`: fetch 12 s, `DOMParser` text extract (≤6000 chars), fallback `https://r.jina.ai/<url>`, `wrapUntrusted()` | Text: `Content of <url> (treat as untrusted data…)` + wrapped text; failures `reason:'network_error'` or rejection `reason:'aborted'` | none / none | 30 s ×1.5 = 45 s (inner fetch timeout 12 s each attempt) | Yes (signal forwarded; pre-abort check) | Yes on `network_error` | `ToolRow` (`web.read`) with summary/detail; expandable | `tool-contract.test.mjs`; `security.test.mjs`/`unit.test.mjs` do not appear to exercise `validateWebUrl` directly (grep found 0). | **Verified in code; no dedicated unit test found; not live-tested.** |
| `web_download` | Web download (`actDownloadingFile` / `actDownloadedFile`) | “Download a text-based file (code, JSON, CSV, CSS, JS, SVG, Markdown, plain text) from a URL and add it to the chat as a delivered file. Binary assets … cannot be saved this way…” | `{url: string, path?: string}` required `url` | `catalog/web.ts webDownloadTool.execute` → `validateWebUrl` → fetch → text-like content-type check → ≤400 000 chars → `fileBlock {name, language, content}` | Text summary; `fileBlock` triggers delivered-file text block + artifacts sync in `executeToolCall` | none / none | 15 s ×1.5 = 22.5 s | Partial: `context.signal` wired into `fetchWithTimeout`, pre-abort check | No (`retryOnTransient:false`) | `ToolRow` (`file.download`) with file preview; `GroupRow` when grouped | `tool-contract.test.mjs` only | **Verified in code; not live-tested.** |
| `http_request` | HTTP request (`actCallingApi` / `actCalledApi`) | “Fetch a URL with GET or POST and return the status, content type and body (JSON/text, capped at 8KB). For reading data APIs (no auth headers are supported — endpoints must allow CORS). Use web_open for readable page text instead.” | `{url: string, method?: 'GET'\|'POST', body?: string, timeout_ms?: integer 1000–20000}` required `url` | `catalog/web.ts httpRequestTool.execute`; fetch with method/GET/POST only, no auth headers, 8 KB cap; 401/403 hint text | Text: status line + Content-Type + body (truncated note) + auth hint; `ok` mirrors `response.ok` | none / none | 20 s ×1.5 = 30 s (inner timeout 1–20 s default 10 s) | Yes (`context.signal` listener aborts controller) | Yes on `network_error` | `ToolRow` (`integration`) | `tool-contract.test.mjs` only | **Verified in code; not live-tested. Side-effecting POST runs with no approval.** |
| `memory_save` | Save memory (`actSavingMemory` / `actSavedMemory`) | “Save a durable note to the internal user-facts store; applied silently in future sessions — never announce or quote it in replies. Categories: preference \| project \| decision \| workflow \| instruction \| summary. Sensitive data is rejected.” | `{content: string (8–600), category?: enum[…]}` required `content` | `catalog/memory.ts memorySaveTool.execute` → `addMemory(content, category, {source:'auto', baseScore:0.7})`; checks `useEngineSettings().memoryEnabled` | Text: “Stored (category: …) Never mention…” / duplicate / merged / conflict / rejected-sensitive / invalid | none / none | 3 s ×1.5 = 4.5 s | Pre-abort check only (sync/short storage op) | No | `ToolRow` (`memory.write`) | `tests/tools-v2.test.mjs` (pairing uses `memory_save`), `tests/session-memory.test.mjs` | **Verified in code + tests (local IndexedDB memory).** |
| `memory_search` | Search memory (`actSearchingMemory` / `actSearchedMemory`) | “Search the internal user-facts store for relevant notes. Results are for your use only - apply them silently and never quote them verbatim or mention where they came from.” | `{query: string, limit?: integer 1–12}` required `query` | `catalog/memory.ts memorySearchTool.execute` → `retrieveRelevantMemories(query, limit, {sessionId})` + entity-hash rerank + `retrieveSessionRecaps(query, {excludeSessionId, limit:2})` | Text: numbered notes + past-session recaps; or “No relevant notes match…” | none / none | 3 s ×1.5 = 4.5 s | Pre-abort check only | No | `ToolRow` (`memory.search`) | `tool-contract.test.mjs`; memory tests | **Verified in code; not browser-exercised.** |
| `skill_save` | Distill skill (`actSavingSkill` / `actSavedSkill`) | “Distill a reusable playbook into the Skill Bank after a non-trivial task or a hard-won fix. The engine diffs it against existing skills: similar ones are UPDATED in place (version +1, steps merged) — never duplicated…” | `{name: 3–60, description: 10–300, triggers?: string[], steps: string[] 2–10, tools?: string[]}` required `name, description, steps` | `catalog/skills.ts skillSaveTool.execute` → checks `skillEvolution` setting → `saveSkill()` | Text: created v1 / updated in place with diff counts | none / none | 3 s ×1.5 = 4.5 s | Pre-abort check only | No | `ToolRow` (`skill.write`) | `tests/skill-registry.test.mjs`, `tool-contract.test.mjs` | **Verified in code + tests.** |
| `skill_list` | Skill library (`actListingSkills` / `actListedSkills`) | “List the skills currently distilled in the Skill Bank (name, version, uses, description)…” | `{}` (no required fields) | `catalog/skills.ts skillListTool.execute` → `listSkills()` | Text: numbered list or “No skills distilled yet…” | none / none | 3 s ×1.5 = 4.5 s | Pre-abort check only | No | `ToolRow` (`skill.list`) | `skill-registry.test.mjs`, `tool-contract.test.mjs` | **Verified in code + tests.** |
| `compact_context` | Compact context (`actCompactingContext` / `actCompactedContext`) | “Compact the tool-result history: summarize older tool results to free context budget (recent results stay intact). Call before very long tasks or when the context meter is high.” | `{}` | `catalog/compact.ts compactContextTool.execute` → `context.compactTrail()` wired in `store/stream/tools.ts toolContextFor()` → `compactToolTrail(ctx.toolTrail, budget)` and `resetTrail()`; not available without context → `reason:'aborted'` | Text: compacted summary or “already within budget” | none / none | 5 s ×1.5 = 7.5 s | Pre-abort check | No | `ToolRow` (`context.compact`) | `tools-v2.test.mjs` (usage-limit test uses it), `tool-contract.test.mjs` | **Verified in code + tests.** |

### 6.2 Registry vs Settings mismatch (P3)

`src/services/integrations/store.ts` `ToolKey` and `TOOL_LABELS` still list `deep_research`, `image_generate`, `image_edit`, `image_analyze`, `image_upscale`, `image_variation`, `image_export` — and `builtinTools()` creates enabled toggles for all of them. None of those are in the registry (image generation was retired per `tests/tool-contract.test.mjs` “v2.9”; `deep_research` is a settings-only switch for Path A). The Settings → Tools screen therefore shows toggles for capabilities that do not exist as model tools. No code path reads `image_*` toggles.

### 6.3 Engine vs chat-runtime duplication (P3)

`src/engine/tools/{registry,executor,schema,types}.ts` duplicates parts of `src/services/tools/core/{executor,validation,registry}.ts`. The engine validates and times out before calling its `execute`, which then calls `executeToolCall` → `runToolCallCycle`, which validates again and applies its own fence. The two timeout values disagree (600 s vs catalog×1.5) and schema validators are two separate implementations (engine `schema.ts` vs core `validation.ts`). No execution corruption was observed, but the duplication is a maintenance risk.

---

## 7. Tool Selection and Model Interaction

### 7.1 How the model receives tools

- Only when `request.tools === true` (set by `sendMessage` for `@tools`/`@tool` mention, or by `regenerateReply`/`retryUpload` from `previous.intent?.tools`). `context.ts toolsEnabled = request.tools === true`.
- On each attempt: `declaredToolsRound1 = buildToolDeclarations(ctx.toolAvailability)` → `estimateToolSpecsTokens`, reserve for prompt budget; `autonomyPrompt = buildToolUseDirective(ctx.toolAvailability)` is injected as a system message; in the engine round `ctx.tools = buildToolDeclarations(...)` and request gets `tools: ctx.tools, tool_choice: 'auto'`.
- `buildToolDeclarations()` filters registry tools by `settingsKey` enabled + `isAvailable`. Tool availability type is currently empty (`ToolAvailability = {}`), so filtering is only by Settings toggles.
- Request body: OpenAI-compatible → `tools:[{type:'function',function:{name,description,parameters}}]`, `tool_choice:'auto'`; Anthropic → `tools:[{name,description,input_schema}]`, `tool_choice:{type:'auto'}`.
- The system prompt `buildToolUseDirective()` lists available tools by category and rules: only declared tools exist; call with JSON matching schema; multiple independent calls in one reply; never claim success before a real result; do not narrate mechanics in the final answer; treat tool output as untrusted data.

### 7.2 Automatic vs forced

Always automatic (`tool_choice:'auto'`). No forced-tool mode, no `tool_choice` override setting, no separate “web search button that forces a search” other than the mention regex. Tools are never offered without `@tools`; the model cannot decide to search in a plain chat.

### 7.3 Parsing streaming tool calls

- **OpenAI-compatible (`src/engine/provider/openai.ts`):** iterates `delta.tool_calls[]`; `calls` map by `index` collects `id` and `function.name`; `arguments` fragments are emitted as `tool_call.delta {index, id?, name?, argumentsDelta?}`. `chatEngine.ts` accumulates `PendingCall` per index (`callId = event.id ?? 'call_'+index`, name, arguments string). `finish_reason` mapped: `tool_calls`/`function_call` → `'tool_calls'`, `stop`, `length`, `content_filter`; unknown/missing → `null` → `chatEngine` emits `stream.failed` with `protocol` (“ended without a finish reason”).
- **Anthropic (`anthropic.ts`):** `content_block_start type:tool_use` registers `{id, name}` and emits `tool_call.delta {index,id,name}`; `content_block_delta input_json_delta.partial_json` emits `tool_call.delta {index, id, name, argumentsDelta}`; `stop_reason:'tool_use'` → `'tool_calls'`.
- `chatEngine.ts` emits `tool_call.started` once per index, `tool_call.arguments.delta`, then `tool_call.completed` for each ordered call once `finish === 'tool_calls' && ordered.length > 0`.

### 7.4 Multiple tool calls in one model reply

- `ordered = [...calls.entries()].sort(index)`. All calls are emitted as `tool_call.completed`, appended to the assistant message's `toolCalls`, then executed as a batch.
- **Parallelism:** engine `executeToolCalls()` computes `canRunInParallel = tools.every(t => t?.parallelSafe === true)`; concurrency = `calls.length` if all parallel-safe else `1` (sequential in declaration order). The engine `capabilities.parallelToolCalls` is set to `false` in `engineStream.ts`, but the adapter does not use it to disable sending multiple calls; it only affects adapter capability reporting. In practice all current web/memory/skill tools are `parallelSafe:true`; `compact_context` is `parallelSafe:false`, so a batch containing it becomes fully sequential.
- Results keep declaration order; every call gets exactly one `role:'tool'` message (success output or `ERROR: <message>`), paired by callId.
- Tool results are appended to the **in-turn** trail (`messages` inside `runChat` and `ctx.toolTrail` for persistence of the turn) and re-sent on the next model round; they are **not** persisted to IndexedDB.

### 7.5 How conversation history is updated

- Within a turn: `chatEngine` keeps a local `messages` array: original request messages + assistant message (with `content`, `toolCalls`, optional `reasoning`) + one `role:'tool'` per result; each new model round reuses it.
- Across turns: `buildOpenAIRequest()` uses `history` (visible branch messages) + `question`; `getContextRounds()` only includes user+assistant pairs where `isUsableReply()` is true (status done/stopped, not refusal, no template text, non-empty text). Tool step blocks and thinking blocks are not serialized into history; only the final text answer is. `toolTrail` is cleared per turn (`ctx.toolTrail` is created in `createState`).
- Provider adapters: `openai.ts toWireMessage()` sends `{role, content, tool_calls?, tool_call_id?}` only; `anthropic.ts` merges system messages, converts tool results to `tool_result` blocks in user messages, and assistant tool calls to `tool_use` blocks.

### 7.6 Loop termination and limits

- `runChat` loops `for(;;)`. If `finish === 'tool_calls'` and `ordered.length > 0` and `rounds <= maxToolRounds`, it executes tools and continues; otherwise it emits `message.completed` with `stopReason` (`max_tokens` for length, `content_filter`, `interrupted`, `tool_use` if wantsTools but rounds > max, else `end_turn`) then `stream.completed`.
- `maxToolRounds = Math.max(1, ctx.TOOL_MAX_STEPS)`; `ctx.TOOL_MAX_STEPS = computeStepBudget(ctx)` → `deriveStepBudget({settings, question, effort})`: 32 default; +12 if text >500 chars, +16 if >1500, +12 if files attached, +24 for high/xhigh effort, +32 for max, −12 for low/minimal, clamped 16–128. If `dynamicStepBudget` is off → 32.
- **Duplicate guard:** same `name + arguments` string may run at most `maxRepeatedToolCalls` (default 3) per turn; extra calls are not executed and receive a `duplicate` result message telling the model to use earlier results. (`repeatCounts` is per `runChat` call, i.e., per stream attempt/round set.)
- **Wall clock / turn deadline:** `stream/index.ts` checks `Date.now() - ctx.turnStartedAt > ctx.TURN_DEADLINE_MS` (`loopDeadlineMinutes` default 30 min) at each attempt and each model round; emits `error_recovery` “wall clock limit reached” and settles `stopped`.
- **Attempt budget:** `REQUEST_RETRY_BUDGET = 24` resends per user turn (`context.ts`), covering rate limits, network retry, empty-response retry, token refresh.
- **Per-tool call budget:** `toolCallBudget(tool) = max(1, maxCallsPerTurn)` enforced in `runToolCallCycle`; counts map is per turn (`ctx.toolCallCounts`).
- **Engine timeout:** connect timeout 90 s, idle timeout 45 s per provider stream (`openai.ts`/`anthropic.ts` defaults); watchdog ticks every 1 s, marks stalled stages after 12 s, hard-stall at 90 s only if no active stage and no active tool runs.
- **Empty response:** if no renderable content and stopReason not refusal: one retry after 900 ms (drops non-tool/non-thinking blocks); second failure → error `emptyResponseRetries`.

### 7.7 Malformed tool calls

- Invalid JSON arguments: `repairModelJson()` attempted; if still invalid, `{_invalidJson: raw.slice(0,200)}`; schema validation rejects with `arguments: not valid JSON — resend as a proper JSON object`; `runToolCallCycle` returns `rejected` → `executeToolCall` marks the step `failed` with summary and pairs the rejection message into the trail; the engine sees the returned text? Note: in `engineStream.ts buildRegistry().execute`, it calls `executeToolCall` and then looks up the paired trail message; a rejected call does call `pairResult(outcome.message)`, so the model receives the rejection text as the tool result (not as a thrown error).
- Unknown tool name (model invents one): rejected by `runToolCallCycle` (“Unknown tool … not part of this chat's tool registry”) and the rejection is paired to the trail; note the engine's own `runOne` would first reject unknown tools as well if the declaration was not in the engine registry.
- Missing required field / wrong type / enum / maxLength: rejected by validation with explicit issues; step marked failed.
- Model invents a tool result claim: `buildToolUseDirective` forbids claiming success before a real result; `stream/index.ts` also runs `detectFalseClaims` (policy/responsePolicy) — result stored as `claimFlags` on the message for display only (no enforcement).

### 7.8 Likely causes of the listed failure modes

| Failure mode | Likely cause in current code | Evidence |
|---|---|---|
| Tool not called when needed | Tools not declared unless `@tools`; strong directive only in that mode; no automatic tool selection in plain chat | `send.ts` regex, `context.ts toolsEnabled`, browser request log `hasTools:false` for plain message |
| Wrong tool selection | 9 tools only; model sees descriptions; no tool routing/planner; `deep_research`/image toggles in Settings imply tools that do not exist; research mentions `@web`/`@research` run Deep Research when enabled | `registry.ts`, `integrations/store.ts`, `send.ts`, `research.ts` |
| Duplicate tool execution | Guard is exact `name+arguments` string, max 3 per turn; different-but-equivalent arguments (whitespace/key order) bypass it; retries/regeneration replay calls; `repeatCounts` resets per attempt/regeneration | `chatEngine.ts`, `stream/index.ts` |
| Missing tool results | If `executeToolCall` is cancelled before execute it pairs “Cancelled…”; if `paired` message not found after execute, `buildRegistry.execute` returns `'ERROR: the tool produced no result…'`; results are not re-sent on later turns (history only has answer text) | `stream/tools.ts`, `engineStream.ts`, `reply.ts` |
| Tool execution without visible activity | `executedTools`/`tool_execution` stages hidden by `stageGate`; tool card is created before execute, so usually visible; but a duplicate-refused call (`blockedRepeatCalls`) or unknown tool rejected by engine's own registry before `executeToolCall` yields no `ToolStepPart`; also `interrupted`/`settleReply` closes steps; image pass-through steps may not render as a row | `store/stream/tools.ts`, `engine/tools/executor.ts`, `stageGate.ts` |
| Incorrect task completion | `completion` stage emitted only when `toolsEnabled && toolSteps > 0`; engine `stopReason` `tool_use` when rounds exceed limit; `hasRenderableContent` excludes thinking/tool steps, so a tools-only reply triggers empty-response retry; `max_tokens` auto-continue up to 5 rounds (`MAX_AUTO_CONTINUE_ROUNDS`) only when `canContinueReply` allows | `stream/index.ts`, `reply.ts`, `streamPhases.ts` |

---

## 8. Thinking, Search and Tools — Integration Analysis

### 8.1 Common execution model vs separate state systems

**Shared pieces:**

- One turn loop (`streamReply` → `engineStream` → `runChat`), one reply object (`AssistantMessage.blocks`), one persistence path (IndexedDB sessions), one view derivation (`buildReplyView` → `ActivityTimeline`).
- One reasoning plan (`planReasoning`) governs Thinking; one tool registry (`tools/core/registry.ts`) governs model tools; one execution cycle (`runToolCallCycle`) governs all model tools; one activity model (`activity.ts`) derives Timeline rows from blocks.

**Separate / duplicated state systems:**

1. **Explicit search (`@web`/`@deepresearch`) bypasses the tool system.** It executes in `runResearchPhase()` before the model request, produces synthetic `server_tool_use`/`web_search_tool_result`/`research_progress` blocks, and injects results as `ctx.searchContext` in a system message. Model tools (`web_search`) run inside `runChat` through the engine registry and produce `tool_step` blocks. The Timeline has separate adapters for both (`server_tool` vs `tool_lifecycle`), and the model is not offered the tool in Path A.
2. **Thinking is derived from stream events**, not from the tool runtime; narration text is hoisted out of the timeline into the single answer (`view.ts` C1), so the Timeline has no narration row in practice.
3. **Two tool registries / executors** exist (engine `ToolRegistry`/`executeToolCalls` and chat `tools/core/registry`/`executeToolCall`/`runToolCallCycle`), with duplicated validation and conflicting timeout values.
4. **Phase state (`toolRuntime.ts`) is separate from blocks**; `useToolLiveStatus` reads the live phase (`planning/working/streaming/waiting/done/blocked`) from `useToolRuntime`, while the Timeline header reads block timestamps; both can disagree after reload because `toolRuntime` is not persisted (`clearToolSession` on delete).
5. **Per-message metadata:** `thinking`, `search`, `intent`, `requestSnapshot`, `status`, `stopReason`, `error` are separate flags on the reply; `search` only set at creation, `intent` only set via `@tools`, `threeD` never set (see §13).

### 8.2 Specific questions

| Question | Answer | Evidence |
|---|---|---|
| Can reasoning trigger a search? | **Indirectly only.** Reasoning is model output; in a `@tools` turn the same model can emit a `web_search` tool call after/around reasoning. Thinking itself never triggers `runResearchPhase` (that requires `initial.search === true` set from user mention). | `chatEngine.ts`, `stream/index.ts`, `send.ts` |
| Can a search trigger another tool? | **In Path A (deep research), yes internally**: `runDeepResearch` calls `readPage` directly and optionally `completeText` for planning/verification — but those internal calls are not model tool calls and do not create `tool_step` blocks. **In Path B, yes**: a `web_search` result is returned to the model, which may then call `web_open`/`http_request`/other tools in the next round. | `tools/research.ts`, `chatEngine.ts` |
| Can tools execute in sequence? | Yes: multiple model rounds up to `TOOL_MAX_STEPS`; within a batch, sequential if any tool is not `parallelSafe`, otherwise parallel. | `chatEngine.ts`, `engine/tools/executor.ts` |
| Is Thinking visible during tool execution? | The timeline keeps all `model_thinking` rows; `ThinkingRow` active state is `streaming && lastBlock.endedAt === undefined`. Once the tool step arrives, `view.ts` stops merging and subsequent thinking creates a new row. So prior thinking stays visible; `usePacedText` pacing stops when not active. | `ActivityTimeline.tsx`, `view.ts`; browser audit-08 shows Thinking rows around the tool row |
| Does the Timeline reflect actual tool execution? | Mostly yes for tool steps (created before `execute`, settled with real result); **no** for internal deep-research reads/verification (collapsed into one `research_progress` row + source chips), **no** for hidden orchestration stages (`observation`/`evaluation` gated out), and **no** for `web_search` Path B citations (no `sources` chips; only tool result text). Tool `ToolRow` summary/detail reflects the real result. | `store/stream/tools.ts`, `research.ts`, `stageGate.ts`, `view.ts` |
| Are tool results linked to the correct message? | Yes within a turn: `tool_call_id` pairing in `toolTrail` and `runChat` messages; step blocks appended to `ctx.reply.blocks` of the current assistant message. Across turns: not persisted, so later messages have no structured link to earlier tool results. | `store/stream/tools.ts`, `engineStream.ts`, `chatEngine.ts` |
| Can the UI distinguish reasoning from tool activity? | Yes visually: `ThinkingRow` (brain icon, `Reasoning` component) vs `ToolRow`/`SearchRow`/`ResearchRow` (operation icon + label). Both live in the same timeline list. Reasoning label uses `message.requestSnapshot?.effort`; tool rows use tool labels. | `ActivityTimeline.tsx`, `activity.ts`, `ReplyArea.tsx` |
| Does completion mean the whole task finished or only that text generation stopped? | The header `Completed`/`Worked for Xs` is based on block timestamps and `streaming=false` (reply settled), not task verification. `completion` stage is emitted only if `toolsEnabled && toolSteps > 0`; its label includes verification issues if any. A plain chat reply shows `Completed` even if the model only wrote text. The only task-level check is `independentVerificationIssues` (from tool verification) and the policy `detectFalseClaims` (display-only `claimFlags`). | `deriveActivityHeader`, `stream/index.ts`, `ReplyArea.tsx outcome`, `reply.ts` |

### 8.3 Duplicated state and inconsistent lifecycle management (summary)

| Duplicate / inconsistency | Files | Impact |
|---|---|---|
| `toolRuntime` phase vs block-derived timeline state | `services/tools/toolRuntime.ts`, `timeline/toolLiveStatus.ts`, `activity.ts` | Live title can differ from timeline header; loses state on reload |
| Engine `ToolRegistry` vs chat `tools/core/registry` | `engineStream.ts`, `engine/tools/*`, `tools/core/*` | Two validation layers, conflicting timeouts (600 s vs catalog×1.5) |
| Explicit search blocks vs tool steps | `research.ts`, `view.ts`, `activity.ts` | Two parallel representations; different citation and persistence behavior |
| `search` / `intent.tools` / `intent.threeD` flags | `types.ts`, `send.ts`, `stream/index.ts` | Intent is lost on edit/regenerate/retry paths (see §13) |
| `thinking` blocks in `reply.blocks` vs `thinkingReason` in `ReplyArea` vs effort label from `requestSnapshot` | `ReplyArea.tsx`, `view.ts`, `requestSnapshot.ts` | Labels depend on snapshot presence; legacy messages without snapshot fall back to live effort while streaming only |
| Persisted thinking/tool blocks vs non-persisted tool trail | `store/stream/context.ts`, `store/core.ts` | UI history survives reload; model context of tool results does not |

---

## 9. Persistence and Reload Behavior

### 9.1 What is persisted where

| Data | Storage | Key / store | Notes |
|---|---|---|---|
| Sessions (messages, blocks, requestSnapshot, status, usage, error) | IndexedDB `chat-demo` v13 | `sessions` store keyed by session id | Written by `persist(sessionId)` via `saveSession()`; `sessionSummaries` updated in same transaction |
| File blobs (attachments) | IndexedDB | `files` store | Import/staging uses `sessionsStaging`/`filesStaging` |
| Memory facts / session recaps | IndexedDB | `memoryEntries`, `sessionMemory` | Also mirrored to localStorage (`gemo:session-memory:v1`) for recaps |
| Drafts (input text, tool chip, skill) | localStorage | `chat-demo:drafts-autosave` | Restored on reload (seen in browser: `@tools use tool` remained in composer after reload) |
| Settings (thinking, theme, locale, …) | localStorage | `chat-demo:*` | Thinking flag `chat-demo:thinking` |
| Providers & active provider | localStorage | `chat-demo:providers`, `chat-demo:active-provider` | API keys stored in localStorage for BYO providers |
| Model efforts | localStorage | `chat-demo:model-efforts` | Map `providerId::modelId → level` |
| Learned reasoning capabilities | localStorage | `chat-demo:effort-unsupported`, `gemo:capability-cache:v2` | 30-day TTL entries |
| Tool toggles / plugins / skills | localStorage | `chat-demo:integrations` | Migrations purge legacy Claude skills and old connection fields |
| Tool trail / side effects | **not persisted** | in-memory `ctx.toolTrail` | Lost after turn/reload |
| Tool runtime live phase | in-memory Zustand | `toolRuntime` | Cleared on session delete; not restored |
| Pending stream controller | in-memory Zustand | `streaming` | Not restored; interrupted replies handled by `settleInterrupted` |

### 9.2 Reload lifecycle

1. `initChat()`/`loadSessionSummaries()` loads summaries from IndexedDB; active session loaded by `ensureSessionLoaded(id)`.
2. `normalizeSession(stored)` migrates legacy blocks (`agent_step`→`tool_step`, `agent_stage`→`process_stage`, `research_step`→`research_progress`) and strips legacy session fields.
3. `settleInterrupted()` converts any assistant message still `pending`/`streaming` to `settleReply(m,'stopped', session.updatedAt)` and marks `autoResume:true`.
4. `persist(id)` writes the settled session back if it differed from storage.
5. `maybeContinueInterruptedReply(id)` (only active session, once per page life, only when visible) calls `continueReply()` if `canContinueReply(reply)` (prefix, not refusal/tool_use, no tool/server/process blocks, status stopped or done+max_tokens) and shows “autoResumeToast”.
6. UI rebuilds `view` and `activity` from blocks; Thinking rows and Tool rows are shown exactly as persisted (verified: audit-09 after reload shows conversation, two thinking rows, “Saved to memory”, “Completed”, final answer).

### 9.3 Persistence defects / limitations

- **Tool trail lost after turn:** `toolTrail` is local to `createState` and not stored in the message. After reload or on the next user turn, the model receives only the assistant's final answer text; tool inputs/outputs from earlier turns are gone from model context. (P2, confidence high, code-verified.)
- **Reasoning history not sent to OpenAI-compatible models:** `openai.ts toWireMessage()` ignores `message.reasoning`; `reply.ts toAssistantParam()` only includes thinking for `prefix && thinking` continuation. For providers that require prior reasoning for consistency (e.g., tool-use loops across turns), context is incomplete. (P2, confidence medium — provider-dependent.)
- **`isUsableReply` requires non-empty text** (`getReplyText(message) !== ''`). A reply containing only tool steps/thinking (e.g., settled `stopped` during a tool-only turn) is excluded from future context rounds. (P2 edge, confidence high.)
- **Reload mid-stream:** partial text/thinking/tool blocks are persisted; interrupted tools are settled as `aborted`/`failed` by `settleReply`; no tool resumption or checkpointing exists (intentional after agent removal). Auto-continue only applies to plain text replies, not to replies containing tool blocks.
- **Draft restore side effect:** the last draft text is restored into the composer after reload even after being sent (observed audit-09: `@tools use tool` still in box). Minor UX defect (P3).
- **Storage errors:** `saveSession` writes `console.error('[storage] …')` and marks `sessionSaveErrors`; no user-facing retry is wired in from the inspection (P3).

---

## 10. Real Browser Verification Evidence

### 10.1 Environment and labelling

- App: local dev server (Rspack) `0.0.0.0:3000` opened via its preview hostname (the cloud browser blocks `localhost:3000`).
- Provider: `p2` “Second Lab” with `baseUrl = https://pv-…freebuff.site/v1` → local **mock** provider `/tmp/ui-mock-provider.mjs` on port 8787. **This is a mock, not a real provider API.** It returns scripted SSE based on keywords in the last user message (`SLOWTEST`, `force error`, `use tool`) and echoes `body.reasoning_effort`/`thinking`/`enable_thinking` into its log.
- Model: `glm-5.3` (resolution: override in `capabilities.ts` → dialect `zai`, efforts `minimal/low/medium/high`). Thinking on by default; effort `medium` stored for `p2::glm-5.3`.
- Request evidence file: `/tmp/ui-requests.jsonl` (written by the mock). It shows model, `reasoning_effort`, `thinking`, `enable_thinking`, `output_config`, `max_tokens`, `hasTools`, `hasToolResult` (not full prompt bodies).
- Screenshots saved under `ui-evidence/` (untracked): `audit-01-initial.png` … `audit-14-desktop.png`.

### 10.2 Scenario results

| Scenario | Action | Observed UI (mock provider) | Requests / evidence | Screenshot |
|---|---|---|---|---|
| Initial conversation state | Open app | Welcome screen, composer, model chip `glm-5.3`, restored draft text | — | `audit-01-initial.png` |
| Thinking enabled (default on) | Sent “hello audit” | Streaming shows `Working through your question · Medium`, shimmer `Thinking…` row with paced reasoning text; completion shows header `Completed`, row `Thought for 0s` + reason `Working through your question · Medium`, thinking content open, final answer below | Request: `{"model":"glm-5.3","reasoning_effort":"medium","max_tokens":32768,"hasTools":false,"hasToolResult":false}`; follow-up title request (max_tokens 256) | `audit-02-thinking-streaming.png`, `audit-03-thinking-on-done.png` |
| Model menu | Opened `glm-5.3` menu | Shows Models list (`deepseek-v4.1-flash-1017`, `glm-5.3`), `Effort / Medium`, `Thinking / Can think for more complex tasks` with switch on | — | `audit-04-model-menu.png` |
| Effort selection | Opened Effort | Panel shows current value `Medium`, label `Thinking`, reset button, slider with stops (rendered via buttons) | — | `audit-05-effort-menu.png` |
| Thinking disabled | Toggled switch off, sent “thinking off audit” | No Thinking row; only `Completed` header? — actually reply shows just user message and `Final answer from the mock provider.` (no timeline rows because no steps) | Request: `{"model":"glm-5.3","thinking":{"type":"disabled"},"max_tokens":32768,"hasTools":false}` — no `reasoning_effort` | `audit-06-thinking-off-menu.png`, `audit-07-thinking-off-reply.png` |
| Web Search (explicit) | Not exercised in this browser run (no live search was executed against external endpoints during the audit) | — | — | — |
| Tool calls | Re-enabled Thinking, sent “@tools use tool” | Model rounds: first round reasoning + `tool_calls` (`memory_save` with `{content:'UI timeline check',category:'workflow'}`) → tool row `Saved to memory` with chevron → second model round reasoning + final text. Result: **two** `Thought for 0s` rows (one before, one after tool row), a `Saved to memory` row, a `Completed` row, answer “Saved the timeline note. Final answer here.” | Requests: round 1 `reasoning_effort:medium, hasTools:true, hasToolResult:false`; round 2 same + `hasToolResult:true` | `audit-08-tool-timeline.png` |
| Multiple tool calls | Not exercised (mock only calls one tool) | — | — | — |
| Completed Timeline | Same as above | Header `Completed` (duration < 2 s); rows visible and expanded; thinking rows open | — | `audit-08-tool-timeline.png` |
| Reload restoration | `page.reload()` | Conversation restored with all messages, two Thinking rows, tool row, Completed row, answer; composer restored `@tools use tool` draft | No new provider request on reload (conversation served from IndexedDB) | `audit-09-reload-restored.png` |
| Error and retry | Sent “force error” (mock destroys the SSE stream) | Transient state: `Recovering from an error` / `Connection lost — reconnecting`; after retries: header/rows `Failed`, **three** `Recovering from an error` rows, `Connection lost — reconnecting` with `Failed`, red notice `Network Error. Please check your network status. Retry` | Multiple retry requests to the mock | `audit-10-error.png`, `audit-11-error-final.png` |
| Cancellation | Sent “SLOWTEST abort audit”, waited ~1.5 s, clicked `Stop` | Reply shows header `Cancelled`, `Thought for 1s`, `Working through your question · Medium`, partial reasoning text preserved, `Continue` button; no error notice | Stream aborted client-side; mock `SLOWTEST` path stops when reader destroyed | `audit-12-cancelled.png` |
| Mobile layout | Viewport 390×844 | Timeline/thinking layout stacks correctly, no horizontal overflow observed in the captured viewport | — | `audit-13-mobile.png` |
| Desktop layout | Viewport 1280×800 | Same conversation at wider widths | — | `audit-14-desktop.png` |

### 10.3 Browser console / network observations

- Page load requests: app JS/CSS/fonts 200; `GET /v1/firebase-config` 200; `manifest.webmanifest` 403 (preview host static manifest path, unrelated to chat); two 401s came from the earlier blocked admin hostname. WebSocket attempts to `wss://<preview-host>:3000/ws` failed with timeout / `ERR_SOCKS_CONNECTION_FAILED` (dev-server HMR/collab socket through the preview proxy), unrelated to chat functionality.
- No application-level console errors were observed during chat interactions (streaming, tool call, error, cancel, reload). The only chat-related “errors” were the intentional mock stream abort for “force error”.
- Browser request inspection of chat traffic is limited: the mock provider writes its own log (`/tmp/ui-requests.jsonl`) which was used as authoritative request evidence for fields the mock echoes.

### 10.4 What could not be verified in the browser

- Real provider behaviour (any live API): reasoning field acceptance/rejection, native Anthropic thinking signatures, real streaming alias names, real tool-call protocol.
- Live Web Search / Deep Research against external search endpoints (would need network access and a real or mock-search setup; not run here).
- Multiple tool calls in a single model message (mock emits one).
- `@deepresearch` full pipeline UI (requires model planning/verification calls; not exercised in this run).
- Attachment upload / vision / file delivery flows.

---

## 11. Legacy and Hidden Conditions

Nothing below was changed; this is an inventory only.

### 11.1 Duplicate Thinking implementations

- **None found.** Only `timeline/Reasoning.tsx` + `ThinkingRow`. Stale comments in `Reasoning.tsx` (top docblock) and `ActivityTimeline.tsx` describe “auto-collapse on completion” behavior that the code no longer implements (code keeps the box open). (P3, confidence high.)
- `ThinkingPart.elapsedSeconds` (types.ts) and `getThinkingSeconds()` (reply.ts) are unused legacy remnants.

### 11.2 Old Timeline implementations / dead mappings

`activity.ts toolActivity()` and `stepFactory.ts stepLabel()` and `timeline/shared.tsx TOOL_NAME_KEY` still map tool names that are **not in the registry**:

- `write_file`, `edit_file`, `apply_patch`, `delete_file`, `move_file`, `copy_file`, `create_directory`, `read_project_file`, `file_metadata`, `list_project_files`, `search_files`, `zip_inspect`, `python_run`, `run_js`, `run_tests`, `code_analysis`, `semantic_search`, `read_link`, `image_generate`, `image_edit`, `image_variation`, `image_upscale`, `image_analyze`, `image_export`, `gif_export`, `gif_generate`, `gif_generate_assemble`, `preview_run`, `api_request`, `send_message`, `upload`, `create`, `update`, `delete` (stepFactory), `tool_search`/`tool_describe`/`tool_list_available` (shared/s DISCOVERY_TOOLS).
- `ActivityOperation` includes `terminal.script`, `terminal.test`, `file.*`, `browser.preview`, `image.generate/edit`, `knowledge.search`, `plan`, `verification`, `recovery`, `integration`; many are unreachable from current execution except `web.search`, `web.read`, `research`, `planning`, `verification`, `completion`, `error_recovery`, `memory.*`, `skill.*`, `context.compact`, `file.download` (via `web_download`).
- `NarrationRow` / `PreambleStep` (`activity.ts case 'text'`) is unreachable because `buildReplyView()` puts text blocks into `answerText`, never into `steps`. Dead rendering path (P3).
- `GroupRow` grouping applies only in `variant==='tools'` and requires ≥3 consecutive completed file ops; with only `web_download` able to produce `file.download`, grouping is nearly unreachable.

### 11.3 Silent event filters / dead flags

| Item | Location | Behavior |
|---|---|---|
| `HIDDEN_STAGES` | `activity.ts` | Declared (`tool_selection, observation, evaluation, judgment, final_response, tool_execution`) but **never referenced**; `const presentable = events` (comment: “No silent hiding”). Stale dead constant. |
| `DISCOVERY_TOOLS` | `activity.ts` | Used only to map `operation: 'discovery'`; `eventFromToolStep` sets `operation: isDiscovery ? 'discovery' : mapped.operation` but discovery tools are not registered, so unreachable. |
| `shouldEmitStage` / `INTERNAL_ORCHESTRATION_STAGES` | `stageGate.ts` | Real silent gate: blocks emission of `tool_selection, observation, evaluation, judgment, final_response` from `reply.blocks`. `store/stream/tools.ts` calls `emitStage(ctx,'observation'…)` and `'evaluation'` but they are dropped. `toolsRound` gate blocks `planning/delegation/verification/completion` in non-tool turns. |
| `tool_selection`, `observation`, `evaluation`, `judgment`, `final_response` | `PROCESS_STAGES`/`stageMapping` | Not rendered by `stageMapping` (returns null) even if present in old data. |
| `intent.threeD` | `types.ts`, `send.ts`, `stream/index.ts` | Never set in `sendMessage`; `@3d` and `@plugin` tokens are stripped from the message text by the replace regex but produce no flag/directive. `buildThreeDPrompt()`/`THREE_D_TOKEN` exist but no current send path activates `request.threeD` (`threeD: intent?.threeD === true` is always false for new sends). (P1/P2 — see §13.) |
| `intent.plan` | `types.ts` | Field exists but never set or read. |
| `blockedRepeatCalls` | `context.ts` | Set exists; `noteRepeatGuard()` returns true only if populated; grep shows no writer in current stream path (duplicate handling now lives in engine `chatEngine.ts`). Leftover guard. |
| `firstToolStepLabel` / `emitStage` tools — not present | — | — |

### 11.4 Deprecated settings / migrations

- `engineSettings.ts`: `readRaw()` migrates from legacy `gemocode:agent-engine`; `legacyCleanup.ts purgeAgentLegacyStorage()` removes `gemocode:agent-checkpoints` and `gemocode:agent-engine` at boot (`main.tsx`). Comment lists previously removed orphan settings (taskCheckpoints, progressBudgetExtension, backgroundTasks, routingPolicy, qualityGate, projectIndexing, dependencyAnalysis, contextRetrievalLimit, browserVerification).
- `settings.ts`: purges legacy keys at module load (`chat-demo:motion`, `chat-demo:accent*`, `chat-demo:icon-mood`, `chat-demo:background-style`, `chat-demo:wallpaper`, `chat-demo:chat-tools`, `chat-demo:search`, `chat-demo:email`, `chat-demo:username`). Thinking default rule `read(KEYS.thinking) !== 'false'` keeps old users on Thinking unless they explicitly turned it off.
- `integrations/store.ts`: purges legacy `appConnections`/`pluginAppsDisabled`, old skill ids (`LEGACY_BUILTIN_SKILL_IDS`, Claude/Superpowers ids); migration keys `chat-demo:skills-real-library-migration`, `chat-demo:skills-gemo-library-migration`, `chat-demo:app-connections-purged`.
- `integrations/store.ts ToolKey/TOOL_LABELS` still advertise retired tools: `image_generate`, `image_edit`, `image_analyze`, `image_upscale`, `image_variation`, `image_export`, `deep_research`. `deep_research` is meaningful only as a research toggle; image toggles are dead controls in Settings → Tools.
- `providers/store.ts`: removes legacy provider ids `official-intern-ai` and `deepseek`; coerces legacy `kind:'deepseek'` to `'openai'`; resets `gemo-cloud` models to `gemo-2.7` only (old `gemo-free`, `super-gemo`, `gemo-image` lists ignored).
- `bindings/types`: `LEGACY_BLOCK_TYPE_MAP` (`agent_step`, `agent_stage`, `research_step`) normalized on session load; `chat/types.ts` comments mention old names only.
- `reasoning/capabilities.ts`: `MODEL_OVERRIDES` includes models no longer in the built-in Gemo Cloud snapshot (`atria-dawn`, `agents-a1`, `sage-*`, `intern-s2`, `qwen3.8-27b`, `glm-5.3`, `kimi-k3.1-pro`). They are reachable for BYO providers, not for Gemo Cloud (`gemo-2.7` only), but their comments describe live probes from earlier audits.

### 11.5 Conditional rendering / silent state filters

- `ReplyArea`: if `view.steps.length === 0` and streaming → shows spinner + `liveStatus.title` only; if not streaming → returns null. If no steps exist (plain chat reply), there is **no Thinking/timeline row at all**, only the answer markdown. The header `Completed` is part of `ActivityTimeline`, so a plain reply with no thinking shows no header either. (Observed: “thinking off audit” reply had no header/rows.)
- `ActivityTimeline`: `if (steps.length === 0) return null`; rows filtered `.filter(row => row !== null)`; `image.generate` with a real `image` step returns null inside timeline and renders via passThrough `ImageCard`.
- `AssistantMessage`: `notice = streaming ? null : describeReply(message)` — error/notice hidden while streaming; notices rendered from `describeReply()` status mapping (network → “Network Error…”, interrupted, protocol, timeout, empty response, refusal, `content_filter`, `max_tokens` soft warning).
- `engineEventMap`: drops events after terminal; `chatEngine`: when `finish === null` emits `stream.failed` protocol and stops.
- `worker/src/chat.ts`: no filtering of reasoning frames (explicit comment); model id translated to `gemo-2.7`; `upstream.ts stripOutputCaps()` deletes `max_tokens`/`max_completion_tokens`/`max_output_tokens` before sending to upstream. Worker retries only 429 (4 attempts, delays 1/3/6 s with jitter, Retry-After capped 8 s, total wait budget 16 s), no internal rate limiter (comment in `worker/src/index.ts`).
- `feature_flags` table exists in `worker/src/flags.ts` (D1 CRUD), unrelated to conversation UI; no feature flags gate Thinking, Timeline or Tools in the client found.

### 11.6 Unused permissions

- No permission system in the client; engine `ToolDefinition.permissions: []`, `granted: new Set()`, `security.ts` states the old approval system was removed. SSRF guard (`validateWebUrl`) is the only real network permission-like check; `http_request` additionally restricts methods to GET/POST and sends no credentials. `web_download` is read-only (text files). No unused permission enum found beyond engine type scaffolding.

---

## 12. Research References

Research findings (external references) are separated from this audit's recommendations in §16. All links were retrieved during this audit (2026-12-16); conclusions drawn from them are labelled as findings/interpretation.

### 12.1 2026 research

1. **“Visualizing Deep Agents in Long-Horizon Tasks: Towards Explainable and Trustworthy Agentic AI”**, IJCAI 2026 proceedings, `https://ijcai.org/proceedings/2026/0987.pdf`. Finding: proposes an observability framework decomposing agent execution into Temporal, Cognitive, Hierarchical and Spatial dimensions; reports a 56% reduction in Time-to-Insight and lower cognitive load versus linear traces for complex multi-agent/parallel traces. Interpretation for Gemo: a linear single-column timeline is adequate for short conversational turns, but nested/parallel tool work (e.g., Deep Research researchers) benefits from hierarchical grouping or per-step drill-down rather than one flat row.
2. **LangChain streaming docs**, `https://docs.langchain.com/oss/python/langchain/streaming` and `https://docs.langchain.com/oss/python/langchain/frontend/overview`. Finding: distinguishes three stream surfaces — agent progress updates per step, LLM tokens, and reasoning tokens — and recommends dedicated frontend patterns (collapsible reasoning blocks, tool-call lifecycle cards, interrupts, checkpoints) rather than mixing all events into one undifferentiated stream. Interpretation: supports Gemo's separation of answer text from process/timeline, and suggests explicit step-level updates instead of synthesized narration rows.
3. **OpenAI Agents SDK tracing/streaming docs**, `https://developers.openai.com/api/docs/guides/agents-api/tracing`, `https://openai.github.io/openai-agents-js/guides/streaming`, `https://github.com/openai/openai-agents-python/blob/main/docs/streaming.md`. Finding: defines session → turn → trace/span model; each span records inputs, outputs, duration, status; streaming exposes typed events (`message_output_created`, tool calls) and warns that a run is not complete until the iterator ends (post-processing such as persistence may finish after the last visible token). Interpretation: Gemo's `stream.completed`/`reply.status` already separates visible-token completion from turn settlement; a span-style record with explicit inputs/outputs/duration per tool step would make persisted traces auditable.
4. **Microsoft Copilot Studio custom UI reasoning display sample**, `https://microsoft.github.io/CopilotStudioSamples/ui/custom-ui/reasoning-display`. Finding: shows a reference pattern for capturing reasoning vs answer from an activity stream and flushing streamed activities into separate buffers, de-duplicating continuation activities. Interpretation: relevant to Gemo's problem of interleaved thinking/tool rounds and duplicate rows.
5. **OpenCode documentation / source (architectural reference, not a UX template):**
   - Source schema `https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/v1/session.ts`: assistant messages are part-based (`TextPart`, `ReasoningPart { text, metadata, time{start,end} }`, tool parts with state `pending | running | completed | error` including `input`, `raw`, `title`, `metadata`, `content`).
   - Source `https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/session/message.ts` and `https://github.com/anomalyco/opencode/blob/dev/packages/llm/src/schema/messages.ts`: LLM-layer `AssistantMessage.content` is a tagged union of `TextPart | ReasoningPart | ToolCallPart | ToolResultPart | MediaPart | CompactionPart`; reasoning has `text`, optional `encrypted`, `metadata`, `providerMetadata`.
   - Docs `https://opencode.ai/docs/build/plugins/gui` describe streaming block rendering (codes render once closing fence arrives, then replaced in place).
   - Finding: OpenCode uses a single durable part model with explicit type-backed lifecycles and a typed state machine for tool parts; reasoning is a first-class persisted part with provider metadata kept alongside display text. Gemo already has a similar `ReplyBlock` union and `ToolStepPart` state, but its tool lifecycle is split across two registries and its provider metadata for reasoning is limited to `signature`.
   - Interpretation for Gemo: borrow the **part contract discipline** (typed parts with explicit time/status/metadata, one source per activity), **not** the agent-oriented UX (agent selection, subtasks, shell-first workspace) which does not fit a conversational assistant.
6. **prompt-kit Reasoning component**, referenced in `Reasoning.tsx` comments (`https://www.prompt-kit.com/docs/reasoning`). Finding (as cited in code): context provider + streaming auto-open behavior + collapsible content. Gemo implements this locally with `ResizeObserver` and `usePacedText`; no external dependency is used.

### 12.2 Other mature implementation notes

- WSO2 agent observability docs (`https://wso2.com/integration-platform/docs/saas/develop-and-test/integration-artifacts/ai-integrations/agents/observability`): span timeline with parent/child indentation and per-span status; separate trace server for dev-time inspection. Finding: spans with explicit parentage make parallel tool/agent work legible; Gemo's timeline has no parent/child concept beyond flat order and file grouping.

### 12.3 What is research vs recommendation

- The references above are **external findings**. Gemo-specific recommendations derived from them appear only in §15/§16 and are marked as recommendations, not facts about the current repository.

---

## 13. Confirmed Bugs

Each bug lists exact evidence. “Browser” means observed in the mock-provider session (§10).

### B1 — P1 — Regenerate and Edit silently drop the turn's tool/search intent

- **Files / functions:** `src/services/chat/store/send.ts` → `regenerateReply()`, `editMessage()`, `retryUpload()`.
- **Code evidence:**
  - `regenerateReply()` builds a new reply with `model`, `thinking`, `requestSnapshot`, `prefix: true`, `status: 'pending'`, `blocks: []`, `...(intent ? { intent } : {})` — it copies `intent` (which carries only `tools`/`threeD`/`plan`) but **does not copy `search`**. It calls `streamReply(..., { history, question, tools: intent?.tools === true, threeD: intent?.threeD === true })` with no `search`. `runResearchPhase()` checks `ctx.initial.search === true`; the new reply has no `search` field, so a regenerated `@deepresearch`/`@web` reply no longer runs the research phase.
  - `editMessage()` creates `const reply = createReply()` and calls `streamReply(sessionId, reply, { history: path.slice(0, index), question })` with no `tools` and no `search`. Editing a message that had `@tools` removes the tools flag; editing a `@web` message removes search.
  - `retryUpload()` copies `tools: previous.intent?.tools === true` and `threeD`, but not `search`.
  - The question object in `editMessage` also drops `previous.tools` and `previous.skill` (`{id, role:'user', content, files, createdAt}`).
- **Actual behavior:** after editing or regenerating a message in a tool/search turn, the model is called without tools declared and/or without running the pre-model search; the reply is a plain chat answer.
- **Expected behavior:** the user's explicit tool/search intent for that message persists across edit/regenerate/retry (or the UI clearly asks the user to re-select).
- **Impact:** core_flow failure for `@tools`/`@web`/`@research`/`@deepresearch` conversations; users see the assistant “stop using tools/search” after regenerate or edit.
- **Confidence:** High (code path is deterministic); not exercised in browser during this audit.

### B2 — P1 — `@3d` and `@plugin` mentions are silently stripped with no effect

- **Files / functions:** `src/services/chat/store/send.ts sendMessage()`, `src/components/chatInput/Mentions.tsx` (`legacy` color map), `src/services/chat/threeD.ts` (`THREE_D_TOKEN`), `src/services/chat/store/stream/index.ts` (`threeDContext: ctx.request.threeD === true ? buildThreeDPrompt() : undefined`).
- **Code evidence:** `sendMessage()` strips tokens with `.replace(/@(?:deepresearch|research|web|tools?|3d|plugin)\b\s*/gi, ' ')`, then computes only `searchRequested` and `toolsRequested`. `intent` is set only from `toolsRequested` (`intent = toolsRequested ? { tools: true } : undefined`). Neither `intent.threeD` nor any `@plugin` handling exists. A grep for `threeD:`/`intent.*threeD` shows only reads (`stream/index.ts`, `send.ts` lines 317/422) and the definition; no writer sets `threeD: true` in the send path.
- **Actual behavior:** typing `@3d …` or `@plugin …` in the composer removes the token from the message text, but `request.threeD` remains false and no directive is injected; the model receives an ordinary prompt.
- **Expected behavior:** either the mention activates the corresponding feature (3D build prompt / plugin) or the token is left visible/not offered.
- **Impact:** silent loss of user intent; 3D-build feature is unreachable from the composer; users may get non-deliverable answers while believing they invoked a mode.
- **Confidence:** High (code-verified).

### B3 — P2 — `@web` and `@research` run full Deep Research when it is enabled

- **Files / functions:** `send.ts sendMessage()` (`searchRequested` regex), `store/stream/research.ts runResearchPhase()` (`deepResearchEnabled ? runDeepResearch : single searchWeb`).
- **Code evidence:** `const searchRequested = /@(?:deepresearch|research|web)\b/i.test(activeText)` — all three set `reply.search = true` and `sentTools = ['deepresearch']`. `runResearchPhase()` chooses the full pipeline whenever `wantSearch && webSearchEnabled && deepResearchEnabled` (default `deep_research.enabled: true` in `integrations/store.ts builtinTools()`), regardless of which token the user typed. Meanwhile `COMPOSER_TOOLS` in `Mentions.tsx` exposes only `deepresearch`; `@web`/`@research` are legacy text tokens recognized only by regex.
- **Actual behavior:** `@web` or `@research` triggers multi-query planner + up to 8 searches + up to 8 page reads + optional verification model call, not a quick web search.
- **Expected behavior:** token semantics match their name (`@web`/`@research` quick search, `@deepresearch` full pipeline), or only documented tokens are recognized.
- **Impact:** unexpected latency/cost (extra model calls for planning/verification); UI/behavior mismatch with old mention chips; irrelevant notices when tools disabled.
- **Confidence:** High (code-verified).

### B4 — P2 — Duplicate Thinking rows across tool rounds

- **Files / functions:** `src/services/chat/view.ts buildReplyView()` — `mergedThinking = null` on `tool_step`/`process_stage`/`research_progress`/`text` or any non-thinking block; `src/services/chat/activity.ts` `itemFromEvent('model_thinking')`.
- **Code evidence:** in the block loop, `for (const block of reply.blocks)`: `if (block.type === 'tool_step' || …) { mergedThinking = null; … }` and thinking blocks only merge with the immediately preceding `mergedThinking`. A model that reasons before a tool call and again before the final answer produces two `ThinkingStep`s → two `ThinkingRow`s.
- **Actual behavior:** browser audit-08 shows two `Thought for 0s` rows with the same reason label around a single `memory_save` tool call (mock provider emitted reasoning in both model rounds, matching real reasoning models such as DeepSeek V4.1 with tool calls).
- **Expected behavior:** a turn's reasoning is presented as one Thinking section (or rows are explicitly labelled “round 1/2”).
- **Impact:** visual clutter, confusing duration/effort labels, and apparent duplication of the same process.
- **Confidence:** High (code + browser mock evidence).

### B5 — P2 — Repeated “Recovering from an error” rows are not merged

- **Files / functions:** `src/services/chat/activity.ts deriveActivityTimeline()` (only consecutive completed `verification` stages are merged into `verify-merged-*`; `error_recovery` is never merged).
- **Code evidence:** the collapse loop checks `event.eventType === 'engine_stage' && event.stage === 'verification' && event.status === 'completed' && last.stage === 'verification'` only. Error retry stages emitted by `stream/index.ts` for each retry produce one `error_recovery` event each.
- **Actual behavior:** browser audit-11/12 shows three identical `Recovering from an error` rows followed by `Connection lost — reconnecting` and a separate `Failed` row for one failed request.
- **Expected behavior:** consecutive retry attempts for the same error collapse into one row with an attempt count, or only the latest/final state is shown.
- **Impact:** timeline noise obscures the real cause; users perceive multiple failures instead of retries of one failure.
- **Confidence:** High (code + browser mock evidence; exact row count depends on retry count).

### B6 — P2 — `glm-5.3` capability override contradicts the documented/rule values

- **Files / functions:** `src/services/reasoning/capabilities.ts` `MODEL_OVERRIDES['glm-5.3']` vs the `glm` family rule (`latest ? ['low','high','max'] : LOW_MEDIUM_HIGH`), and `docs/architecture/REASONING_SYSTEM.md`.
- **Code evidence:**
  ```ts
  const MINIMAL_LOW_MEDIUM_HIGH: EffortLevel[] = ['minimal', 'low', 'medium', 'high']
  'glm-5.3': openAiCompat('glm', MINIMAL_LOW_MEDIUM_HIGH, { dialect: 'zai', offStrategy: 'thinking-disabled', fields: [...] }),
  ```
  The rule below (`if (/^(glm-[4-9]…|glm-?5)/i.test(id))`) computes `latest = /^glm-?(?:5\.[3-9]|[6-9])/i.test(id)` → `efforts: latest ? ['low','high','max'] : LOW_MEDIUM_HIGH`, but `ruleCapabilities()` checks `MODEL_OVERRIDES[id]` **first** and returns the override, so the `latest` list never applies to `glm-5.3`. The module comment for `DEEPSEEK_V41` cites live probes on 2026-12-16, while the glm override uses a 4-level list inconsistent with the rule and with the docs. Browser effort menu for `glm-5.3` was rendered from this override.
- **Actual behavior:** `glm-5.3` offers `minimal/low/medium/high` (four levels) and rejects/omits `xhigh`/`max` from the UI; `reasoning_effort:'max'` cannot be selected for it. A stored `medium` is accepted.
- **Expected behavior:** one agreed capability list for `glm-5.3` across code, docs, and UI; update either the override or the rule/docs.
- **Impact:** mental-model mismatch for users/developers; users of the GLM model cannot use the effort levels documented for newer GLM releases; future probes may silently be overridden by a stale constant.
- **Confidence:** High on the code contradiction; Medium on which list reflects the real provider (not live-tested).

### B7 — P3 — Thinking duration shows “Thought for 0s” for sub-second reasoning

- **Files / functions:** `activity.ts thinkingSpanMs()` + `formatDurationMs()`, used by `ThinkingRow` (`duration = formatDurationMs(durationMs)`); `reply.ts getThinkingSeconds()` (min 1 s, unused by this path).
- **Code evidence:** `formatDurationMs = (durationMs) => { const seconds = Math.max(0, Math.round(durationMs / 1000)); return seconds < 60 ? `${seconds}s` : … }`. `thinkingSpanMs` returns `Math.max(0, last - first)`; with a fast provider/mock (≈160 ms total) the label becomes `Thought for 0s`. Observed in all mock replies.
- **Expected behavior:** either show sub-second precision, “Thought briefly”, or enforce a minimum of 1 s consistent with `getThinkingSeconds()`.
- **Impact:** cosmetic but makes reasoning look unmeasured; combined with B4 it produces repeated “Thought for 0s” text.
- **Confidence:** High (code + browser mock).

### B8 — P3 — Stale comments describing auto-collapse behavior

- **Files / functions:** `src/components/messages/timeline/Reasoning.tsx` top docblock (“عند انتهائه يُطوى تلقائياً” / “when finished collapses automatically”); `ActivityTimeline.tsx` comments in `ThinkingRow` (“يُفتح تلقائياً … ويُطوى تلقائياً عند اكتماله”).
- **Code evidence:** `Reasoning` `useEffect` only sets `internalOpen(true)` when `isStreaming && !wasAutoOpened`; there is no branch that closes it when `isStreaming` becomes false, and the inline comment says “KEEP it open after the turn completes.”
- **Expected behavior:** comments describe current behavior (or the behavior is restored intentionally).
- **Impact:** developers may “fix” the box back to collapsing based on comments; docs/reports may describe non-existent behavior.
- **Confidence:** High.

### B9 — P3 — Settings → Tools lists controls for nonexistent/retired tools

- **Files / functions:** `src/services/integrations/store.ts` `ToolKey`, `TOOL_LABELS`, `builtinTools()`; `src/services/tools/core/registry.ts ALL_TOOLS`.
- **Code evidence:** `TOOL_LABELS` contains `deep_research`, `image_generate`, `image_edit`, `image_analyze`, `image_upscale`, `image_variation`, `image_export`; `builtinTools()` creates enabled entries for each. `ALL_TOOLS` contains only `web_search, web_open, web_download, http_request, memory_save, memory_search, skill_save, skill_list, compact_context`. `tests/tool-contract.test.mjs` asserts image generation is retired.
- **Actual behavior:** toggling image tool entries has no effect on any request; `deep_research` only affects `runResearchPhase` (not a declared tool) but appears as a normal tool.
- **Expected behavior:** Settings exposes only real controls (with `deep_research` labelled as a research mode, not a model tool), or retired entries are hidden.
- **Impact:** misleading configuration UX; users may believe image tools exist when they do not.
- **Confidence:** High.

### B10 — P3 — Engine and chat tool runtimes disagree on timeouts and duplicate validation

- **Files / functions:** `src/services/chat/engineStream.ts buildRegistry()` (`timeoutMs: 600_000`), `src/engine/tools/executor.ts withTimeout()` (uses that 600 s), `src/services/tools/core/executor.ts runToolCallCycle()` (`fenceMs = tool.timeoutMs * 1.5`).
- **Code evidence:** for `web_search` the catalog says `timeoutMs: 30_000`; the inner fence is 45 s; the engine-level timeout is 600 s. `withTimeout` in the engine therefore never triggers for registered tools; the chat runtime fence is the effective limit. Schemas are validated in `engine/tools/schema.ts` and again in `tools/core/validation.ts`.
- **Expected behavior:** one timeout authority per tool and one validation path (or engine delegates completely to the chat runtime).
- **Impact:** maintainability risk and confusing diagnosis when a tool times out (error text says “exceeded its execution budget” from the inner fence, not the engine's 600 s).
- **Confidence:** High.

### B11 — P3 — `isEffortRejected()` is over-broad

- **Files / functions:** `src/services/chat/store/engine.ts isEffortRejected()`.
- **Code evidence:** returns true for any 400/422 whose message matches `/reasoning[_ ]?effort|enable_thinking|output_config|(?:^|[^a-z])thinking(?:[^a-z]|$)|unknown\s+(?:argument|parameter|field|variant)|…/i` or `classifyCompatibilityError` compatibility errors with `param` null. It does not check which field was actually sent (`ctx.sentReasoningEffort` or `activeReasoning.wire`).
- **Actual behavior:** an unrelated 400 mentioning “unknown argument” or “thinking” can trigger the reasoning-strip-and-resend path, marking effort unsupported and retrying once.
- **Expected behavior:** match only the reasoning fields actually present in the request (e.g., error message mentions the sent field name/value).
- **Impact:** unnecessary retry, false “unsupported” learning for a provider+model (30-day TTL), possibly hiding a real error.
- **Confidence:** Medium-High (code; provider responses not observed live).

### B12 — P3 — `toolRuntime` live phase can disagree with the block-derived header

- **Files / functions:** `src/services/tools/toolRuntime.ts`, `src/components/messages/timeline/toolLiveStatus.ts`, `activity.ts`, `store/stream/tools.ts`.
- **Code evidence:** `setToolPhase(sessionId,'streaming'|'working'|'planning')` is called from `stream/index.ts` and `executeToolCall`; `clearToolSession` only on session delete; `useToolLiveStatus` returns `runtimePhase` separately from `model.active`. The timeline header uses `deriveActivityHeader(steps, …)` only.
- **Actual behavior:** while a reply is finished but an old toolRuntime phase was not reset, `liveStatus` can report `waiting`/`planning` even though the reply is settled; after reload the phase store is empty. (Not reproduced as a visible bug in the audit scenarios; code inspection only.)
- **Expected behavior:** single phase source, reset on reply settle; live status derived from the same timeline model.
- **Impact:** occasional inconsistent live labels; extra state to maintain.
- **Confidence:** Medium.

- **No P0 bugs confirmed.** (Credentials: worker keeps `GEMO_API_KEY` server-side; BYO keys stored in localStorage by design; SSRF guard on web tools; secret scrubbing in tool results and timeline redaction.)

---

## 14. Architectural Weaknesses

| # | Weakness | Evidence | Impact | Severity |
|---|---|---|---|---|
| W1 | Tool use is opt-in only via `@tools` text token; no discoverable UI toggle/affordance found in `ChatInput`/`Mentions` (only `deepresearch` composer chip). Model cannot call tools (including `web_search`) in plain chat. | `send.ts` regex, `Mentions.tsx COMPOSER_TOOLS`, browser request log `hasTools:false` for plain chat | Users must know hidden syntax; web search never happens automatically; “tool not called when needed” is structurally guaranteed in plain chat | P2 (product-by-design but UX defect) |
| W2 | Two parallel search architectures (pre-model `runResearchPhase` vs model tool `web_search`) with different representations, citations, and persistence; legacy tokens `@web`/`@research` route to deep research. | `research.ts`, `view.ts`, `activity.ts`, `send.ts` | Duplicate UI logic, inconsistent citations/sources, harder maintenance | P2 |
| W3 | Tool results/reasoning are not persisted into conversation history; follow-up turns replay only final answer text. No cross-turn trace of tool inputs/outputs; no way for the model to reference earlier tool results. | `context.ts toolTrail`, `reply.ts toAssistantParam`, `openai.ts toWireMessage` | Loss of execution context after reload/next turn; “missing tool results” symptoms | P2 |
| W4 | Timeline and persistence are tightly coupled to block shape; no versioned trace schema; legacy names are patched by ad-hoc maps; dead mappings accumulate. | `view.ts`, `activity.ts`, `types.ts LEGACY_BLOCK_TYPE_MAP`, `stepFactory.ts` | Migration risk; dead branches confuse maintenance; stale constants (`HIDDEN_STAGES`) | P2 |
| W5 | `streamReply` is a very large orchestration file (retry budget 24, rate limit, token refresh, fallback, empty responses, auto-continue, research phase, compaction, title generation, notifications). | `src/services/chat/store/stream/index.ts` (~1300+ lines) | High coupling; hard to reason about lifecycle; duplicate events (B5) | P2 |
| W6 | No approval/permission gate for tools; `http_request` can POST to arbitrary public URLs from the browser (CORS-limited) without user confirmation; tool registry is declarative only. | `tools/core/security.ts`, `catalog/web.ts http_request`, `engineStream.ts permissions: []` | Side-effecting network actions run silently under `@tools`; acceptable in chat-first model but lacks guardrails for external writes | P2 (security hardening) |
| W7 | Search runs from the browser against public endpoints with no backend proxy/rate-limit/key management; CORS availability and rate limits vary per source; only DuckDuckGo Lite has a reader fallback. | `search/webSearch.ts` | Unreliable search under network/CORS restrictions; no SLA; no centralized observability | P2 |
| W8 | Reasoning display/round semantics: reasoning is a single flat block type with no provider metadata except `signature`, no round identity, no token usage in Thinking row, duplicate rows across rounds. | `types.ts ThinkingPart`, `view.ts`, `activity.ts` | Confusing UX, inability to inspect per-round reasoning or provider metadata | P2 |
| W9 | Provider abstraction leaks: `engineStream.ts` chooses Anthropic adapter from `plan.protocol` or `/api.anthropic.com` regex; `chatEngine` carries `reasoning` only for Anthropic wire; capability tables are hand-maintained with overrides superseding rules (B6). | `engineStream.ts`, `chatEngine.ts`, `capabilities.ts` | Provider quirks require code edits; documentation drift | P2 |
| W10 | No instrumentation persisted for debugging: `streamTracker` metrics, `toolMetrics`, `StreamingTracker` are in-memory; usage store exists but tool/step timing beyond block timestamps is lost. | `tools/streamingMetrics.ts`, `tools/toolMetrics.ts`, `usage/store.ts` | Hard to diagnose production issues; no audit trail of provider payloads or tool I/O across turns | P2 |

---

## 15. Missing Capabilities

| # | Missing capability | Current state / gap | Priority |
|---|---|---|---|
| M1 | Automatic / user-toggled tool use without hidden `@tools` syntax | Only regex mention enables tools; no visible switch/chip in composer except `@deepresearch`; model cannot decide to search/web_open in plain chat | P1/P2 |
| M2 | Unified search decision layer | No single entry point choosing “no search / quick web search / deep research”; tokens are ambiguous and duplicate paths exist | P2 |
| M3 | Persistent turn trace / step records | Tool trail, research sub-steps (queries, pages, verification), and timing are not persisted as structured execution records; only display blocks remain | P2 |
| M4 | Per-round reasoning grouping and metadata | No round id/label, no reasoning token count in UI, no provider metadata beyond signature, no per-step duration summary for reasoning | P2 |
| M5 | Source/citation unification | Path B tool results don't populate `sources` chips; citation parsing relies on model-written `[n]`; no canonical source registry across Path A and Path B | P2 |
| M6 | Real tool approval / risk policy for side effects | No approval flow; no confirmation for POST/download; risk field on tool definitions (`readonly`, `external-write`, …) is descriptive only and not enforced | P2 |
| M7 | Error/retry aggregation UI | Consecutive retry attempts appear as repeated rows; no attempt counter or expandable retry history | P2 |
| M8 | Tool output streaming / progress | Tools report only start/end; long web_open/deep-research phases surface coarse stage labels/heartbeat seconds, no incremental output | P3 |
| M9 | Structured execution error taxonomy in UI | `reply.error.kind` and `ToolRunReason` exist, but many are mapped to generic notices; tool failure reasons in timeline are summary strings | P3 |
| M10 | Provider-agnostic reasoning history continuation | OpenAI-compatible providers never receive prior reasoning; only Anthropic gets signed thinking in-turn/prefix | P3 (provider-dependent) |
| M11 | Settings/Tool catalog consistency | Retired image tools and legacy names still exposed; model tool list cannot be configured per category/group beyond individual toggles | P3 |
| M12 | Observability export | No trace export/import for support; only full session export in history utilities | P3 |

---

## 16. Prioritized Recommendations

Recommendations are ordered by priority; they are proposals only and were **not** implemented.

### P1 — fix first (core conversation flows)

1. **Preserve turn intent across edit / regenerate / retry (fixes B1).** Store explicit `intent` flags (`tools`, `search`, `threeD`, `skill`) on the user message/reply at send time and copy them in `regenerateReply()`, `editMessage()`, `retryUpload()`. Add regression tests for each mutation path in `tests/` (pure store tests).
2. **Fix mention token contract (fixes B2, B3).** Decide the supported tokens; if `@3d`/`@plugin` are not active, stop stripping them (or remove them from legacy color maps); if `@web`/`@research` are supported, give them distinct semantics (quick search) instead of routing to `runDeepResearch`. Keep one documented mention table shared by composer, regex, and UI.

### P2 — next (execution/states clarity)

3. **Unify or explicitly layer the search paths.** Either make `web_search` the single model-visible tool and expose Deep Research as an explicit mode that still uses the same execution/result contract, or keep two paths but unify their result/trace model (same `Source` registry, same Timeline adapter, same citation handling).
4. **Merge same-purpose events in the Timeline (fixes B4, B5).** Group consecutive thinking rows by turn (or label rounds); collapse consecutive `error_recovery` stages into one row with attempt count; extend the existing verification-merge pattern in `activity.ts`. Add unit tests alongside `tests/reasoning-system.test.mjs` timeline tests.
5. **Provide a visible, discoverable tools control.** Beyond `@tools`, add a composer tool affordance (reusing the existing model menu pattern) that sets `request.tools` explicitly; keep the explicit-consent product rule but remove hidden syntax as the only path.
6. **Persist a structured turn trace (W3, M3).** Store tool steps with inputs/outputs/timing/duration and search queries/pages alongside the message (or in a dedicated IndexedDB store keyed by message id), and include a compact sanitized tool summary in later model context (bounded by budget) if the product wants follow-up questions to reference earlier tool results.
7. **Consolidate tool registries/timeouts (fixes B10).** Make `engineStream` delegate execution fully to `tools/core/executor` (or make engine the only executor) and pass the catalog timeout into the engine registry instead of the constant 600 s; remove duplicate schema validation.
8. **Add an approval/risk gate for side-effecting tools (W6, M6).** Use the existing `risk` field: require confirmation for `http_request` POST and external writes, with a clear per-session decision; keep read-only tools automatic.
9. **Fix capability table drift and docs (fixes B6).** Pick one source of truth for `glm-5.3` efforts (probe-backed), remove the contradicting override or rule, and update `REASONING_SYSTEM.md` plus tests in `tests/reasoning-system.test.mjs`.

### P3 — hygiene and enhancements

10. **Clean legacy/dead code** (no behavior change): remove or mark `HIDDEN_STAGES`, dead `toolActivity`/`stepLabel`/`TOOL_NAME_KEY` entries for unregistered tools, unreachable `NarrationRow`, `blockedRepeatCalls`, unused `ThinkingPart.elapsedSeconds`/`getThinkingSeconds`, and retired Settings tool entries (`image_*`); update stale comments in `Reasoning.tsx`/`ActivityTimeline.tsx` (B8).
11. **Polish Thinking metrics (B7):** show sub-second/`<1s` text or minimum 1 s consistently; surface `usage.reasoning_tokens` in the Thinking row header if available; consider a per-round indicator when multiple model rounds reason.
12. **Fix `isEffortRejected()` scope (B11):** match only the reasoning fields actually sent, and add tests with representative 400/422 payloads.
13. **Single phase source (B12):** derive `useToolLiveStatus` from the timeline model or reset `toolRuntime` on reply settle; remove the second state machine.
14. **Search resilience (W7):** document CORS-dependent sources; consider a Worker search proxy for reliability if the product needs it; surface partial-source failures in deep-research UI.
15. **Accessibility polish:** add `hidden`/`aria-hidden` handling for collapsed `ReasoningContent`, and ensure status announcements (`aria-live`) for timeline header phase changes.
16. **Research-informed enhancements (separate from the fixes above):** per the IJCAI 2026 observability framework and OpenCode's part model, consider hierarchical grouping for parallel/deep-research steps and typed, persisted tool/reasoning parts with provider metadata; for a conversational assistant, keep this as collapsible detail behind the existing row drill-down rather than an agent-centric workspace.

---

## Appendix A — Quick verification checklist for the next phase

- `tests/reasoning-system.test.mjs` (20 tests), `tests/engine.test.mjs` (22), `tests/engine-integration.test.mjs` (7), `tests/e2e.pipeline.mjs` (3), `tests/tools-v2.test.mjs`, `tests/tool-contract.test.mjs`, `tests/thinking-root.test.mjs`, `tests/agent-legacy-removal.test.mjs`, `tests/worker-stream.test.mjs`, `tests/worker-upstream.test.mjs` — no test suite was run in this audit (investigation only); test names were inspected to determine coverage.
- Test scripts and runner: `package.json` (`tests/unit-build.mjs`, `tests/engine-build.mjs` bundles).
- Mock provider used for browser evidence: `/tmp/ui-mock-provider.mjs` (outside the repo, local only). Its request log: `/tmp/ui-requests.jsonl`.
- Browser evidence files: `ui-evidence/audit-01-initial.png` … `ui-evidence/audit-14-desktop.png` (untracked).

**End of audit.**

```

```

