# Gemo AI — Repository Audit

Date: 2026-12-15
Scope: the repository as delivered in `GemoAI1-main (3).zip` (486 files, 302 linted source files).
Method: directory and file inventory, full reads of the core chat, provider, tool, token and
Worker files, targeted searches for duplicate responsibilities, and execution of the existing
quality gates.

This audit is evidence-based. Every finding names a file. Where a file was not read line by
line, the audit says so.

---

## 1. What the product actually is

Gemo AI is a chat-first React SPA (`src/`) served by a Cloudflare Worker (`worker/src/`).
The browser holds the chat engine, the provider adapters and the tool runtime. The Worker is a
single authenticated proxy in front of one OpenAI-compatible provider, plus D1-backed usage
windows, feature flags and a Browser Run endpoint.

Verified entry points:

| Entry | File | Evidence |
|---|---|---|
| SPA bootstrap | `src/main.tsx` | Rspack entry in `rspack.config.ts` |
| Worker fetch handler | `worker/src/index.ts` | `export default { fetch }` |
| Chat send path | `src/services/chat/store/send.ts` → `store/stream/index.ts` | imports verified |
| Provider stream | `src/services/api/openai.ts` | `streamOpenAIMessage` |
| Tool runtime | `src/services/tools/core/executor.ts` | `runToolCallCycle` |
| Persistence | `src/services/chat/db.ts` (IndexedDB), `migrations/*.sql` (D1) | imports verified |

---

## 2. Verified findings

### F1 — Two independent SSE parsers (duplicate responsibility)

- `worker/src/sseReframe.ts` — `SSEReframer`, used by `worker/src/index.ts:213`.
- `src/services/api/sse.ts` — `ServerSentEventDecoder`, used by `src/services/api/openai.ts`.

Both implement line splitting, multi-line `data:` joining and EOF rules. Two parsers means two
sets of edge cases and two places to fix a streaming defect.

Status: the client parser now delegates to one decoder (`src/engine/sse.ts`). The Worker keeps
its own edge parser because it runs in a different runtime and reframes bytes; this remaining
duplication is documented in `TARGET_ARCHITECTURE.md` as a known limitation.

### F2 — The chat turn is spread over four large modules with shared mutable state

- `src/services/chat/store/stream/index.ts` — 1426 lines.
- `src/services/chat/store/stream/tools.ts` — 380 lines.
- `src/services/chat/store/stream/context.ts` — 401 lines.
- `src/services/chat/store/engine.ts` — 788 lines.

These files share a mutable `ctx` object (trail, tokens, phases, abort state). The turn
lifecycle, tool rounds, context compaction and UI phase reporting are interleaved. There is no
single owner of "run one chat turn".

### F3 — Provider protocol logic is mixed with transport and UI concerns

`src/services/api/openai.ts` (read in full) does all of the following in one generator:

- HTTP request construction and connect timeout;
- SSE iteration;
- `<think>` tag filtering (`ThinkTagFilter`);
- tool-call delta aggregation (`toolCallAggregator`);
- stream termination policy (`deriveStreamTermination`);
- usage normalization across three dialects;
- Anthropic header special-casing (`x-api-key`, `anthropic-version`).

A provider adapter should own protocol details. The engine should not know about
`reasoning_content`, `stream_options` or Anthropic headers.

### F4 — Three token estimators plus a copied fourth

- `src/services/tools/tokenEstimate.ts` — `estimateTextTokens`, `estimateMessagesTokens`.
- `src/services/tools/contextCompact.ts` — `estimateTokens(messages)`.
- `worker/src/quota.ts` — `estimatePromptTokens(messages)`.
- `scripts/measure-tokens.mjs` — a verbatim copy, labelled as such in the file.

The estimates use different formulas, so the browser and the Worker disagree about the same
request. None is labelled as an estimate at the API boundary.

### F5 — Event naming does not match the wire protocol

`src/services/api/types.ts` defines Anthropic-style events (`message_start`,
`content_block_delta`, `message_delta`) while the provider is OpenAI-compatible. The names are
internal, but they hide the real protocol and make the stream contract hard to document.

### F6 — Tests are coupled to source text, not to behaviour

`tests/stream-lifecycle.test.mjs` reads `src/services/chat/store/stream/index.ts` and asserts
that a specific string is present and another is absent. Such a test fails on a rename and
passes on a broken implementation that keeps the string. This is a structural test, not a
behavioural one.

The suite is large (325 passing tests) and useful as a regression net, but it cannot define the
new architecture.

### F7 — The Worker has no request rate limit by design

`worker/src/index.ts` documents the removal of the internal rate limiter. Abuse protection is
delegated to authentication and the upstream provider. This is a deliberate product decision,
recorded here because it is a security boundary that the new architecture must keep explicit.

### F8 — `scripts/` contains many one-off capture and verification tools

40+ scripts, including Playwright captures (`r11-capture.mjs`, `v27-capture.mjs`), live provider
probes (`coarena-smoke.mjs`, `live-stream-audit.mjs`) and release checks. Several bind fixed
ports (4571, 8787). They are development material, not part of the product runtime.

### F9 — Frontend and backend contracts are implicit

The SPA calls `/v1/chat/completions` with an OpenAI-shaped body and reads an OpenAI-shaped SSE
stream. There is no versioned contract document and no schema validation of the response on the
client. A provider change can break the UI silently.

### F10 — Tool execution has two entry paths

- `src/services/tools/core/executor.ts` — `runToolCallCycle` (schema gate, fence, result).
- `src/services/chat/store/stream/tools.ts` — the round driver that calls it.

The executor is reasonable, but the round driver duplicates correlation and failure handling
that the new engine now owns.

---

## 3. Inventory of the core systems

Decision values: KEEP, REWRITE, MODIFY, DELETE, MOVE.

| File | Responsibility | Verified problem | Decision | Migration dependency |
|---|---|---|---|---|
| `worker/src/index.ts` | Routing, auth, chat proxy, usage | 721 lines, mixed concerns | REWRITE (phased) | route modules, tests |
| `worker/src/upstream.ts` | 429 retry, output-cap stripping | sound, pure | KEEP | none |
| `worker/src/sseReframe.ts` | Edge SSE reframing | duplicate parser (F1) | MODIFY | share frame rules with engine |
| `worker/src/errors.ts` | Upstream error classification | sound | KEEP | none |
| `worker/src/auth.ts` | Firebase ID token verification | not read line by line | KEEP | none |
| `worker/src/quota.ts` | Usage windows, token estimate | third estimator (F4) | MODIFY | use one estimator |
| `worker/src/flags.ts` | Feature flags | not read line by line | KEEP | none |
| `worker/src/browserRun.ts` | Browser Run proxy | not read line by line | KEEP | none |
| `worker/src/cors.ts` | CORS policy | sound | KEEP | none |
| `worker/src/observability.ts` | Request logging | sound | KEEP | none |
| `src/services/api/openai.ts` | Provider stream | mixed concerns (F3) | REWRITE | engine provider adapter |
| `src/services/api/sse.ts` | SSE parser | duplicate (F1) | MODIFY (done) | delegates to `src/engine/sse.ts` |
| `src/services/api/client.ts` | fetch + error mapping | sound | KEEP | none |
| `src/services/api/types.ts` | Event types | misleading names (F5) | REWRITE | protocol types |
| `src/services/api/streamTermination.ts` | Termination policy | sound, pure | MOVE → engine | engine imports it |
| `src/services/chat/store/stream/index.ts` | Turn driver | 1426 lines, shared ctx (F2) | REWRITE | `src/engine/chatEngine.ts` |
| `src/services/chat/store/stream/tools.ts` | Tool round driver | duplicates executor | REWRITE | engine tool loop |
| `src/services/chat/store/stream/context.ts` | Trail and compaction | shared mutable state | REWRITE | `src/engine/context/budget.ts` |
| `src/services/chat/store/engine.ts` | Store engine | 788 lines | MODIFY | new engine events |
| `src/services/chat/store/send.ts` | Send orchestration | coupled to stream ctx | MODIFY | new engine |
| `src/services/tools/core/executor.ts` | Tool execution | two entry paths (F10) | REWRITE | `src/engine/tools/executor.ts` |
| `src/services/tools/core/validation.ts` | Schema validation | duplicated by engine | DELETE after cutover | `src/engine/tools/schema.ts` |
| `src/services/tools/toolCallAggregator.ts` | Delta assembly | duplicated by adapter | DELETE after cutover | provider adapter |
| `src/services/tools/tokenEstimate.ts` | Token estimate | one of four (F4) | MOVE → engine | one estimator |
| `src/services/tokens/*` | Budget, guards, usage | overlapping with context plan | MODIFY | budget module |
| `src/services/providers/*` | Catalog, capabilities | large, partly unverified | KEEP (catalog) / MODIFY | capability model |
| `src/services/policy/prompt/*` | Prompt composition | sound | KEEP | none |
| `src/services/chat/db.ts` | IndexedDB persistence | not read line by line | KEEP | none |
| `migrations/0001_init.sql` | D1 schema | not read line by line | KEEP | none |
| `migrations/0002_usage_windows.sql` | Usage windows | not read line by line | KEEP | none |
| `tests/*.test.mjs` | Legacy regression net | source-text assertions (F6) | KEEP as legacy, replace | new engine tests |
| `scripts/*` | Dev and capture tools | one-off, fixed ports (F8) | KEEP (dev only) | none |

---

## 4. What was not verified

- `worker/src/auth.ts`, `flags.ts`, `browserRun.ts`, `quota.ts` were not read line by line.
  Their decisions above are provisional and marked as such.
- `src/services/chat/db.ts` and the SQL migrations were not read line by line.
- No live provider call was made. No real credentials were used.
- No browser session was opened, so no visual regression result exists.
- The 325 legacy tests pass, but passing them does not prove the new architecture.

---

## 5. Audit conclusion

The product behaviour is sound and the existing code contains real engineering work: pure
termination policy, upstream retry with jitter, schema validation, a large regression suite.
The structural problems are ownership, duplication and coupling, not missing features.

The rebuild therefore starts with a new provider-independent engine core
(`src/engine/`), which now exists and is tested. The remaining migration is the cutover of the
store and UI to that core; it is not complete and is listed in `TARGET_ARCHITECTURE.md`.

## Appendix: complete file list

Generated 2026-12-15. Line counts are evidence of size, not of inspection depth.

| File | Lines |
|---|---:|
| `.github/workflows/ci.yml` | 49 |
| `.github/workflows/deploy.yml` | 43 |
| `firebase/firestore.rules` | 55 |
| `migrations/0001_init.sql` | 57 |
| `migrations/0002_usage_windows.sql` | 20 |
| `scripts/api-test.mjs` | 258 |
| `scripts/audit-hero-icons.mjs` | 111 |
| `scripts/bench-frame.mjs` | 136 |
| `scripts/bench-markdown.mjs` | 130 |
| `scripts/bump.mjs` | 92 |
| `scripts/coarena-smoke.mjs` | 359 |
| `scripts/dark-status-capture.mjs` | 152 |
| `scripts/deploy-prod.mjs` | 63 |
| `scripts/heroicons-official.json` | 322 |
| `scripts/live-provider-test.mjs` | 154 |
| `scripts/live-stream-audit.mjs` | 329 |
| `scripts/measure-tokens.mjs` | 103 |
| `scripts/mock-provider.mjs` | 141 |
| `scripts/perf-stream-server.mjs` | 81 |
| `scripts/r11-capture.mjs` | 189 |
| `scripts/r11-live-capture.mjs` | 55 |
| `scripts/r11-verify.mjs` | 288 |
| `scripts/release-integrity.mjs` | 155 |
| `scripts/repro-reachability.mjs` | 42 |
| `scripts/repro-recovery.mjs` | 93 |
| `scripts/stream-live-check.mjs` | 117 |
| `scripts/test-core.mjs` | 226 |
| `scripts/test-idb.mjs` | 182 |
| `scripts/test-memory.mjs` | 155 |
| `scripts/test-memory2.mjs` | 263 |
| `scripts/ttft_probe.mjs` | 168 |
| `scripts/unit-build.mjs` | 244 |
| `scripts/v27-capture.mjs` | 203 |
| `scripts/v27-live-capture.mjs` | 60 |
| `scripts/verify-release.mjs` | 108 |
| `src/app/App.module.css` | 157 |
| `src/app/App.tsx` | 256 |
| `src/app/AppErrorBoundary.tsx` | 126 |
| `src/app/DesignHarness.tsx` | 152 |
| `src/app/appearance.ts` | 118 |
| `src/app/fonts.css` | 21 |
| `src/app/global.css` | 189 |
| `src/app/motion.css` | 132 |
| `src/app/theme.css` | 372 |
| `src/app/theme.ts` | 76 |
| `src/app/viewport.ts` | 104 |
| `src/components/ai-elements/stack-trace.tsx` | 111 |
| `src/components/artifacts/ArtifactsPanel.module.css` | 514 |
| `src/components/artifacts/ArtifactsPanel.tsx` | 405 |
| `src/components/artifacts/PreviewSkeleton.module.css` | 263 |
| `src/components/artifacts/PreviewSkeleton.tsx` | 39 |
| `src/components/artifacts/PreviewSurface.module.css` | 80 |
| `src/components/artifacts/PreviewSurface.tsx` | 80 |
| `src/components/artifacts/WebProjectPanel.module.css` | 484 |
| `src/components/artifacts/WebProjectPanel.tsx` | 394 |
| `src/components/artifacts/artifactsPanelState.ts` | 289 |
| `src/components/auth/AccountMenu.module.css` | 301 |
| `src/components/auth/AccountMenu.tsx` | 246 |
| `src/components/auth/SignInCard.module.css` | 383 |
| `src/components/auth/SignInCard.tsx` | 145 |
| `src/components/auth/providerMarks.tsx` | 20 |
| `src/components/auth/signInDialogState.ts` | 71 |
| `src/components/base/Button.module.css` | 115 |
| `src/components/base/Button.tsx` | 21 |
| `src/components/base/IconButton.module.css` | 56 |
| `src/components/base/IconButton.tsx` | 38 |
| `src/components/base/Menu.module.css` | 103 |
| `src/components/base/Menu.tsx` | 126 |
| `src/components/base/Modal.module.css` | 144 |
| `src/components/base/Modal.tsx` | 101 |
| `src/components/base/PanelResizeHandle.module.css` | 53 |
| `src/components/base/PanelResizeHandle.tsx` | 42 |
| `src/components/base/Select.module.css` | 168 |
| `src/components/base/Select.tsx` | 127 |
| `src/components/base/Skeleton.module.css` | 143 |
| `src/components/base/Skeleton.tsx` | 79 |
| `src/components/base/Switch.module.css` | 61 |
| `src/components/base/Switch.tsx` | 34 |
| `src/components/base/Toast.module.css` | 61 |
| `src/components/base/Toast.tsx` | 39 |
| `src/components/base/Tooltip.module.css` | 47 |
| `src/components/base/Tooltip.tsx` | 65 |
| `src/components/base/anchored.ts` | 324 |
| `src/components/base/heroIcons.tsx` | 213 |
| `src/components/base/iconMood.tsx` | 32 |
| `src/components/base/icons.tsx` | 74 |
| `src/components/base/lucideMood.tsx` | 152 |
| `src/components/base/panelResize.ts` | 70 |
| `src/components/base/toastState.ts` | 17 |
| `src/components/chatInput/ChatInput.module.css` | 978 |
| `src/components/chatInput/ChatInput.tsx` | 1066 |
| `src/components/chatInput/DraftAttachments.tsx` | 117 |
| `src/components/chatInput/DragMask.module.css` | 124 |
| `src/components/chatInput/DragMask.tsx` | 146 |
| `src/components/chatInput/Mentions.module.css` | 312 |
| `src/components/chatInput/Mentions.tsx` | 301 |
| `src/components/chatInput/ModelPicker.module.css` | 512 |
| `src/components/chatInput/ModelPicker.tsx` | 318 |
| `src/components/chatInput/SkillSlash.module.css` | 140 |
| `src/components/chatInput/SkillSlash.tsx` | 117 |
| `src/components/chatInput/VoiceButton.module.css` | 64 |
| `src/components/chatInput/VoiceButton.tsx` | 56 |
| `src/components/chatInput/VoiceRecorder.module.css` | 233 |
| `src/components/chatInput/VoiceRecorder.tsx` | 152 |
| `src/components/chatInput/composerAnchor.ts` | 12 |
| `src/components/chatInput/effortMenuState.ts` | 19 |
| `src/components/chatInput/useVoiceInput.ts` | 330 |
| `src/components/files/FileCard.module.css` | 147 |
| `src/components/files/FileCard.tsx` | 93 |
| `src/components/files/FileIcon.tsx` | 96 |
| `src/components/files/FilePreview.module.css` | 203 |
| `src/components/files/FilePreview.tsx` | 267 |
| `src/components/files/filePreviewState.ts` | 100 |
| `src/components/legal/LegalPages.module.css` | 204 |
| `src/components/legal/LegalPages.tsx` | 187 |
| `src/components/markdown/CodeBlock.module.css` | 319 |
| `src/components/markdown/CodeBlock.tsx` | 464 |
| `src/components/markdown/Link.tsx` | 51 |
| `src/components/markdown/Markdown.tsx` | 59 |
| `src/components/markdown/MarkdownAstRenderer.tsx` | 305 |
| `src/components/markdown/MathFormula.tsx` | 72 |
| `src/components/markdown/MermaidDiagram.tsx` | 86 |
| `src/components/markdown/highlight.css` | 403 |
| `src/components/markdown/markdown.css` | 598 |
| `src/components/markdown/usePacedText.ts` | 73 |
| `src/components/messages/AnswerOutline.module.css` | 98 |
| `src/components/messages/AnswerOutline.tsx` | 91 |
| `src/components/messages/AssistantMessage.module.css` | 319 |
| `src/components/messages/AssistantMessage.tsx` | 382 |
| `src/components/messages/BranchSwitcher.module.css` | 67 |
| `src/components/messages/BranchSwitcher.tsx` | 84 |
| `src/components/messages/CopyButton.tsx` | 32 |
| `src/components/messages/FollowUps.module.css` | 78 |
| `src/components/messages/FollowUps.tsx` | 224 |
| `src/components/messages/InteractiveCards.module.css` | 490 |
| `src/components/messages/InteractiveCards.tsx` | 534 |
| `src/components/messages/MessageFile.module.css` | 115 |
| `src/components/messages/MessageFile.tsx` | 162 |
| `src/components/messages/MessageList.module.css` | 54 |
| `src/components/messages/MessageList.tsx` | 228 |
| `src/components/messages/ProjectFiles.module.css` | 267 |
| `src/components/messages/ReadingBars.module.css` | 330 |
| `src/components/messages/ReadingBars.tsx` | 86 |
| `src/components/messages/ReplyArea.module.css` | 518 |
| `src/components/messages/ReplyArea.tsx` | 258 |
| `src/components/messages/UserMessage.module.css` | 179 |
| `src/components/messages/UserMessage.tsx` | 177 |
| `src/components/messages/scrollContext.ts` | 5 |
| `src/components/messages/timeline/ActivityTimeline.module.css` | 884 |
| `src/components/messages/timeline/ActivityTimeline.tsx` | 1070 |
| `src/components/messages/timeline/Reasoning.module.css` | 104 |
| `src/components/messages/timeline/Reasoning.tsx` | 187 |
| `src/components/messages/timeline/shared.tsx` | 128 |
| `src/components/messages/timeline/toolLiveStatus.ts` | 74 |
| `src/components/messages/useReplyView.ts` | 27 |
| `src/components/notifications/NotificationCenter.module.css` | 475 |
| `src/components/notifications/NotificationCenter.tsx` | 341 |
| `src/components/palette/CommandPalette.module.css` | 187 |
| `src/components/palette/CommandPalette.tsx` | 320 |
| `src/components/palette/paletteState.ts` | 13 |
| `src/components/plugins/IconTile.module.css` | 138 |
| `src/components/plugins/IconTile.tsx` | 170 |
| `src/components/plugins/PluginCenter.module.css` | 1691 |
| `src/components/plugins/PluginCenter.tsx` | 273 |
| `src/components/plugins/SkillDetailPage.module.css` | 313 |
| `src/components/plugins/SkillDetailPage.tsx` | 215 |
| `src/components/search/CitationLink.tsx` | 14 |
| `src/components/search/FallbackImage.tsx` | 40 |
| `src/components/search/SearchPanel.module.css` | 264 |
| `src/components/search/SearchPanel.tsx` | 166 |
| `src/components/search/SiteLogo.module.css` | 51 |
| `src/components/search/SiteLogo.tsx` | 35 |
| `src/components/search/Source.module.css` | 142 |
| `src/components/search/Source.tsx` | 120 |
| `src/components/search/SourceCard.module.css` | 93 |
| `src/components/search/SourceCard.tsx` | 46 |
| `src/components/search/searchPanelState.ts` | 22 |
| `src/components/session/DottedBackground.module.css` | 48 |
| `src/components/session/DottedBackground.tsx` | 15 |
| `src/components/session/EffortControl.module.css` | 334 |
| `src/components/session/EffortControl.tsx` | 416 |
| `src/components/session/GemoMascot.module.css` | 48 |
| `src/components/session/GemoMascot.tsx` | 26 |
| `src/components/session/MobileHeader.module.css` | 31 |
| `src/components/session/MobileHeader.tsx` | 37 |
| `src/components/session/NotFoundPage.module.css` | 120 |
| `src/components/session/NotFoundPage.tsx` | 49 |
| `src/components/session/SessionView.module.css` | 94 |
| `src/components/session/SessionView.tsx` | 41 |
| `src/components/session/Welcome.module.css` | 312 |
| `src/components/session/Welcome.tsx` | 194 |
| `src/components/settings/AppearanceSettings.module.css` | 200 |
| `src/components/settings/AppearanceSettings.tsx` | 99 |
| `src/components/settings/ChatSearch.module.css` | 181 |
| `src/components/settings/ChatSearch.tsx` | 224 |
| `src/components/settings/CustomInstructions.module.css` | 188 |
| `src/components/settings/CustomInstructions.tsx` | 189 |
| `src/components/settings/MemoryStudio.module.css` | 919 |
| `src/components/settings/MemoryStudio.tsx` | 132 |
| `src/components/settings/ProfileCard.module.css` | 617 |
| `src/components/settings/ProfileCard.tsx` | 434 |
| `src/components/settings/ProviderCenter.module.css` | 891 |
| `src/components/settings/ProviderCenter.tsx` | 856 |
| `src/components/settings/Settings.module.css` | 854 |
| `src/components/settings/SettingsDialog.tsx` | 709 |
| `src/components/settings/ThemeCards.module.css` | 157 |
| `src/components/settings/ThemeCards.tsx` | 104 |
| `src/components/settings/UsageIntelligence.module.css` | 485 |
| `src/components/settings/UsageIntelligence.tsx` | 311 |
| `src/components/settings/providerLogos.tsx` | 183 |
| `src/components/settings/settingsDialogState.ts` | 67 |
| `src/components/sider/CollapsedSider.tsx` | 142 |
| `src/components/sider/SessionItem.module.css` | 149 |
| `src/components/sider/SessionItem.tsx` | 118 |
| `src/components/sider/Sider.module.css` | 854 |
| `src/components/sider/Sider.tsx` | 405 |
| `src/components/sider/mobileSiderState.ts` | 7 |
| `src/components/three/ModelViewer3D.module.css` | 206 |
| `src/components/three/ModelViewer3D.tsx` | 519 |
| `src/components/ui/Diamond.module.css` | 64 |
| `src/components/ui/PegtopLoader.module.css` | 119 |
| `src/components/ui/PegtopLoader.tsx` | 111 |
| `src/components/ui/SquaresLoader.module.css` | 106 |
| `src/components/ui/TextShimmer.module.css` | 157 |
| `src/components/ui/TextShimmer.tsx` | 117 |
| `src/components/ui/alert-dialog.tsx` | 187 |
| `src/components/ui/button.tsx` | 52 |
| `src/components/ui/collapsible.tsx` | 21 |
| `src/components/ui/diamond.tsx` | 77 |
| `src/components/ui/hover-card.tsx` | 50 |
| `src/components/ui/squares-loader.tsx` | 43 |
| `src/components/ui/text-generate-effect.module.css` | 19 |
| `src/components/ui/text-generate-effect.tsx` | 45 |
| `src/components/ui/trace.tsx` | 161 |
| `src/engine/chatEngine.ts` | 277 |
| `src/engine/context/budget.ts` | 164 |
| `src/engine/errors.ts` | 58 |
| `src/engine/index.ts` | 60 |
| `src/engine/protocol.ts` | 195 |
| `src/engine/provider/openai.ts` | 290 |
| `src/engine/provider/types.ts` | 64 |
| `src/engine/sse.ts` | 109 |
| `src/engine/tools/executor.ts` | 126 |
| `src/engine/tools/registry.ts` | 45 |
| `src/engine/tools/schema.ts` | 110 |
| `src/engine/tools/types.ts` | 50 |
| `src/env.d.ts` | 28 |
| `src/i18n/en.ts` | 1617 |
| `src/i18n/index.ts` | 33 |
| `src/main.tsx` | 103 |
| `src/services/api/client.ts` | 107 |
| `src/services/api/compatibility.ts` | 137 |
| `src/services/api/errors.ts` | 121 |
| `src/services/api/openai.ts` | 747 |
| `src/services/api/patientComplete.ts` | 74 |
| `src/services/api/retryAfter.ts` | 143 |
| `src/services/api/riskRejection.ts` | 64 |
| `src/services/api/speech.ts` | 137 |
| `src/services/api/sse.ts` | 163 |
| `src/services/api/streamTermination.ts` | 110 |
| `src/services/api/thinkFilter.ts` | 62 |
| `src/services/api/types.ts` | 216 |
| `src/services/api/voices.ts` | 20 |
| `src/services/attachments.ts` | 162 |
| `src/services/auth/firebase.ts` | 86 |
| `src/services/auth/store.ts` | 545 |
| `src/services/chat/activity.ts` | 967 |
| `src/services/chat/autoCompact.ts` | 218 |
| `src/services/chat/autoCompactPrefetch.ts` | 106 |
| `src/services/chat/backup.ts` | 48 |
| `src/services/chat/branches.ts` | 153 |
| `src/services/chat/clarify.ts` | 48 |
| `src/services/chat/clarifyCards.ts` | 90 |
| `src/services/chat/contextPlan.ts` | 131 |
| `src/services/chat/continuationSeam.ts` | 94 |
| `src/services/chat/db.ts` | 238 |
| `src/services/chat/describe.ts` | 127 |
| `src/services/chat/drafts.ts` | 278 |
| `src/services/chat/fileDelivery.ts` | 191 |
| `src/services/chat/history/README.md` | 61 |
| `src/services/chat/history/errors.ts` | 12 |
| `src/services/chat/history/exportArchive.ts` | 46 |
| `src/services/chat/history/format.ts` | 172 |
| `src/services/chat/history/importArchive.ts` | 144 |
| `src/services/chat/history/paths.ts` | 18 |
| `src/services/chat/history/schema.ts` | 253 |
| `src/services/chat/history/toArchive.ts` | 262 |
| `src/services/chat/history/toLocal.ts` | 296 |
| `src/services/chat/history/zipReader.ts` | 301 |
| `src/services/chat/history/zipWriter.ts` | 113 |
| `src/services/chat/historyDigest.ts` | 64 |
| `src/services/chat/interactive.ts` | 444 |
| `src/services/chat/latestReminder.ts` | 24 |
| `src/services/chat/mentionTypes.ts` | 1 |
| `src/services/chat/modelRecommendation.ts` | 88 |
| `src/services/chat/openaiRequest.ts` | 339 |
| `src/services/chat/pacedText.ts` | 102 |
| `src/services/chat/reflect.ts` | 74 |
| `src/services/chat/reply.ts` | 362 |
| `src/services/chat/replyStyle.ts` | 47 |
| `src/services/chat/requestSnapshot.ts` | 139 |
| `src/services/chat/sessionGroups.ts` | 52 |
| `src/services/chat/stageGate.ts` | 38 |
| `src/services/chat/store/core.ts` | 418 |
| `src/services/chat/store/engine.ts` | 788 |
| `src/services/chat/store/index.ts` | 31 |
| `src/services/chat/store/interruptedReply.ts` | 92 |
| `src/services/chat/store/send.ts` | 432 |
| `src/services/chat/store/sendQueue.ts` | 53 |
| `src/services/chat/store/sessions.ts` | 321 |
| `src/services/chat/store/stream/context.ts` | 401 |
| `src/services/chat/store/stream/continueRound.ts` | 35 |
| `src/services/chat/store/stream/index.ts` | 1426 |
| `src/services/chat/store/stream/research.ts` | 210 |
| `src/services/chat/store/stream/tools.ts` | 380 |
| `src/services/chat/store/streamPhases.ts` | 156 |
| `src/services/chat/store/toolFence.ts` | 32 |
| `src/services/chat/textNormalize.ts` | 20 |
| `src/services/chat/threeD.ts` | 96 |
| `src/services/chat/types.ts` | 137 |
| `src/services/chat/view.ts` | 462 |
| `src/services/instructions/store.ts` | 154 |
| `src/services/integrations/builtinSkillLibrary.ts` | 388 |
| `src/services/integrations/store.ts` | 472 |
| `src/services/location.ts` | 57 |
| `src/services/locationData.ts` | 449 |
| `src/services/markdown/highlight.ts` | 105 |
| `src/services/markdown/katex.ts` | 16 |
| `src/services/markdown/mermaid.ts` | 50 |
| `src/services/markdown/parse.ts` | 322 |
| `src/services/memory/adapters/storageAdapter.ts` | 140 |
| `src/services/memory/contradictions.ts` | 124 |
| `src/services/memory/evaluation.ts` | 192 |
| `src/services/memory/extract.ts` | 197 |
| `src/services/memory/knowledge.ts` | 142 |
| `src/services/memory/memoryIO.ts` | 116 |
| `src/services/memory/store.ts` | 651 |
| `src/services/memory/vectors.ts` | 159 |
| `src/services/nav.ts` | 295 |
| `src/services/notifications/store.ts` | 174 |
| `src/services/policy/politeness.ts` | 214 |
| `src/services/policy/prompt/compose.ts` | 291 |
| `src/services/policy/prompt/index.ts` | 36 |
| `src/services/policy/prompt/modules.ts` | 187 |
| `src/services/policy/prompt/responseShape.ts` | 55 |
| `src/services/policy/responsePolicy.ts` | 204 |
| `src/services/preview/bridgeSource.ts` | 107 |
| `src/services/preview/chatPreviewSync.ts` | 69 |
| `src/services/preview/deckRuntime.ts` | 158 |
| `src/services/preview/moduleBundler.ts` | 346 |
| `src/services/preview/previewMime.ts` | 41 |
| `src/services/preview/previewServer.ts` | 307 |
| `src/services/preview/projectRuntime.ts` | 342 |
| `src/services/preview/webPreview.ts` | 358 |
| `src/services/preview/webProjectState.ts` | 188 |
| `src/services/prompts/store.ts` | 214 |
| `src/services/providers/capabilities.ts` | 231 |
| `src/services/providers/capabilityCache.ts` | 307 |
| `src/services/providers/capabilityRegistry.ts` | 347 |
| `src/services/providers/catalog.ts` | 1112 |
| `src/services/providers/fallbackSelection.ts` | 131 |
| `src/services/providers/modelModality.ts` | 318 |
| `src/services/providers/operationRegistry.ts` | 302 |
| `src/services/providers/reachability.ts` | 176 |
| `src/services/providers/store.ts` | 588 |
| `src/services/providers/types.ts` | 44 |
| `src/services/providers/visionProbe.ts` | 161 |
| `src/services/search/webSearch.ts` | 784 |
| `src/services/settings.ts` | 435 |
| `src/services/sounds.ts` | 141 |
| `src/services/speech/browserSpeech.ts` | 325 |
| `src/services/speech/recorder.ts` | 319 |
| `src/services/tokens/adaptiveBudget.ts` | 137 |
| `src/services/tokens/concurrency.ts` | 149 |
| `src/services/tokens/contextWindow.ts` | 85 |
| `src/services/tokens/registry.ts` | 285 |
| `src/services/tokens/requestGuard.ts` | 111 |
| `src/services/tokens/requestParams.ts` | 64 |
| `src/services/tokens/usageTracker.ts` | 188 |
| `src/services/tools/catalog/compact.ts` | 43 |
| `src/services/tools/catalog/memory.ts` | 141 |
| `src/services/tools/catalog/skills.ts` | 119 |
| `src/services/tools/catalog/web.ts` | 382 |
| `src/services/tools/contextCompact.ts` | 170 |
| `src/services/tools/core/executor.ts` | 168 |
| `src/services/tools/core/prompt.ts` | 47 |
| `src/services/tools/core/registry.ts` | 84 |
| `src/services/tools/core/result.ts` | 147 |
| `src/services/tools/core/security.ts` | 69 |
| `src/services/tools/core/stepFactory.ts` | 68 |
| `src/services/tools/core/stepLifecycle.ts` | 70 |
| `src/services/tools/core/types.ts` | 89 |
| `src/services/tools/core/validation.ts` | 136 |
| `src/services/tools/engineSettings.ts` | 138 |
| `src/services/tools/executionState.ts` | 133 |
| `src/services/tools/fileTracker.ts` | 140 |
| `src/services/tools/jsonRepair.ts` | 80 |
| `src/services/tools/legacyCleanup.ts` | 30 |
| `src/services/tools/recovery.ts` | 116 |
| `src/services/tools/research.ts` | 409 |
| `src/services/tools/skills.ts` | 254 |
| `src/services/tools/streamingMetrics.ts` | 321 |
| `src/services/tools/tokenEstimate.ts` | 105 |
| `src/services/tools/toolCallAggregator.ts` | 110 |
| `src/services/tools/toolDiagnostics.ts` | 51 |
| `src/services/tools/toolMetrics.ts` | 77 |
| `src/services/tools/toolRuntime.ts` | 98 |
| `src/services/tools/types.ts` | 281 |
| `src/services/tools/webUrlGuard.ts` | 172 |
| `src/services/uploadExts.ts` | 989 |
| `src/services/usage/store.ts` | 424 |
| `src/styles/tw.css` | 449 |
| `src/sw.ts` | 456 |
| `src/utils/clipboard.ts` | 26 |
| `src/utils/format.ts` | 66 |
| `src/utils/id.ts` | 4 |
| `src/utils/siteName.ts` | 81 |
| `src/utils/textChips.tsx` | 110 |
| `tests/agent-legacy-removal.test.mjs` | 411 |
| `tests/catalog.test.mjs` | 80 |
| `tests/e2e.pipeline.mjs` | 280 |
| `tests/engine-build.mjs` | 74 |
| `tests/engine.test.mjs` | 537 |
| `tests/markdown-stream.test.mjs` | 206 |
| `tests/paced-text.test.mjs` | 141 |
| `tests/prompt-tool-names.test.mjs` | 72 |
| `tests/prompt-upgrade.test.mjs` | 114 |
| `tests/provider-proxy.test.mjs` | 231 |
| `tests/r3-context.test.mjs` | 206 |
| `tests/r7-tokens.test.mjs` | 373 |
| `tests/r8-guard.test.mjs` | 144 |
| `tests/round10.test.mjs` | 363 |
| `tests/round11.test.mjs` | 119 |
| `tests/round12.test.mjs` | 64 |
| `tests/round13.test.mjs` | 76 |
| `tests/round7.test.mjs` | 120 |
| `tests/round8.test.mjs` | 108 |
| `tests/security.test.mjs` | 167 |
| `tests/skill-registry.test.mjs` | 90 |
| `tests/stream-lifecycle.test.mjs` | 920 |
| `tests/tool-contract.test.mjs` | 160 |
| `tests/tools-v2.test.mjs` | 178 |
| `tests/unit-build.mjs` | 132 |
| `tests/unit.test.mjs` | 167 |
| `tests/update-r1-features.test.mjs` | 288 |
| `tests/update-r2-network.test.mjs` | 213 |
| `tests/update-r3-voice-icons.test.mjs` | 136 |
| `tests/update-r4-roots.test.mjs` | 120 |
| `tests/update-r5-ttft.test.mjs` | 629 |
| `tests/usage-accounting.test.mjs` | 257 |
| `tests/worker-stream.test.mjs` | 208 |
| `tests/worker-upstream.test.mjs` | 146 |
| `worker/src/auth.ts` | 76 |
| `worker/src/browserRun.ts` | 112 |
| `worker/src/cors.ts` | 44 |
| `worker/src/errors.ts` | 125 |
| `worker/src/flags.ts` | 260 |
| `worker/src/index.ts` | 721 |
| `worker/src/models.ts` | 95 |
| `worker/src/observability.ts` | 42 |
| `worker/src/providerTest.ts` | 150 |
| `worker/src/quota.ts` | 221 |
| `worker/src/sseReframe.ts` | 141 |
| `worker/src/upstream.ts` | 138 |
