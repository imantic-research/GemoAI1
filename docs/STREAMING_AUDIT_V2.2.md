# Streaming Audit — v2.2 Precision Pass (2026-12-12)

Full audit of HEAD `076ec74` (branch `main`, clean tree). Every finding below was verified by
reading the current code — not from previous reports. Severity: **P0** = user-visible defect,
**P1** = performance/architecture risk, **P2** = hygiene.

## A. Text generation effect (the core request)

| # | Finding | Location | Evidence | Severity |
|---|---------|----------|----------|----------|
| A1 | Per-word "birth" animation (`blur(3px)` + `translateY(3px)` + opacity, 0.28s) wraps **every word** of a streaming reply in its own animated span. Hundreds of concurrent `filter: blur()` animations on long replies = expensive paint/composite path; also visually "heavy" (the blur the user asked to reduce). | `src/components/ui/text-generate-effect.tsx` + `text-generate-effect.module.css`; wired into streaming text by `src/components/markdown/MarkdownAstRenderer.tsx` `TextContent` (lines 188–214) via `generateWordClass` | code | **P0/P1** |
| A2 | Three overlapping text-animation systems coexist: (1) `TextGenerateEffect` word-birth, (2) `TextShimmer` (ShiningText background-clip sweep), (3) `.text-shine` / `.text-sweep` classes in `motion.css` — the latter two classes have **zero TSX usages** (dead CSS, rg-verified). | `src/app/motion.css` lines 37–107; `src/components/ui/TextShimmer.tsx` | rg: no `.text-shine`/`.text-sweep` usage outside motion.css | **P1** |
| A3 | Reference target (OpenCode `anomalyco/opencode` @ dev, Dec 2026): the latest text-generation effect is **not** per-word birth. It is (a) a **paced text reveal machine** (`packages/session-ui/src/message/paced-text-machine.ts`: deltas ≤ 512 chars show instantly; larger backlogs reveal in ≤ 256-char slices every 24 ms snapped at word boundaries — a jank guard, not artificial slowness) and (b) a **TextShimmer** typography component (`packages/ui/src/typography/text-shimmer/`): per-char two-layer sweep, compositor-only transforms, 45 ms char stagger, 1200 ms sweep, 220 ms cross-fade settle, reduced-motion aware. No blur anywhere. | upstream repo (fetched raw sources) | — | decision |

**Decision (user order: «غيّره من الجذور بأحدث واحد موجود في OpenCode»):** rebuild from the roots on the
OpenCode model — paced reveal for streaming text + rebuilt TextShimmer for live labels; delete the
word-birth system and the dead CSS classes.

## B. Thinking system

| # | Finding | Location | Evidence | Severity |
|---|---------|----------|----------|----------|
| B1 | `useSmoothStream` is a no-op pass-through kept "for interface compatibility" — a vestigial old system still wired into 3 components. It reports `catching: false` always, so the `streaming \|\| catching` guards around it are dead weight. | `src/components/messages/useSmoothStream.ts`; used in `AssistantMessage.tsx`, `ActivityTimeline.tsx` (ThinkingRow, NarrationRow) | code | **P1** |
| B2 | Timeline rows re-play a staggered entrance (`tl-row-in`, nth-child delays up to 0.11s) **every time the timeline is re-opened**, reading as "steps re-running". OpenCode has no per-row replay animation. | `ActivityTimeline.module.css` lines 939–958 | CSS | **P0** |
| B3 | Thinking transitions themselves (connecting→thinking→writing→tool→completed/interrupted) are driven by real stream events (`applyEvent` block timestamps), one duration source (`thinkingSpanMs`), consecutive thinking blocks merged into one step (`view.ts` `mergedThinking`). No fabricated timers found — **verified correct**. | `services/chat/view.ts`, `services/chat/activity.ts`, `services/chat/reply.ts` | code | OK |
| B4 | Thinking trigger label switches abruptly from shimmer ("Thinking") to "Thought for Xs" — no settle transition. With the rebuilt TextShimmer (`active` → 220 ms cross-fade) this becomes smooth. | `ActivityTimeline.tsx` ThinkingRow | code | P2 |

## C. Streaming performance

| # | Finding | Location | Evidence | Severity |
|---|---------|----------|----------|----------|
| C1 | Markdown re-render throttle is purely time-based (adaptive, max 180 ms). A single huge backlog (post-tool continuation, resume after refresh) renders **all at once** → one long parse + layout spike. | `src/components/markdown/useThrottleMarkdownRender.ts` | code | **P1** |
| C2 | During streaming, `TextContent` builds new span trees per word; at stream end the same text re-renders as plain text nodes — a subtle layout reflow can occur at completion (inline-block + space-node vs plain text). Removing per-word spans makes streaming and final layout byte-identical. | `MarkdownAstRenderer.tsx` | code | P2 |
| C3 | Store flush path (rAF + 200 ms fallback + watchdog flush) is sound; message list is windowed (60+40) and memoized. No unnecessary full-list re-renders found. | `store/stream/index.ts` lines 302–311, `MessageList.tsx` | code | OK |

## D. Composer duplication (user report)

| # | Finding | Location | Evidence | Severity |
|---|---------|----------|----------|----------|
| D1 | "Generating response…" appears **twice on screen** during streaming: once in the composer (`liveRow`, TextShimmer) and once in the reply area (timeline header / ThinkingRow "Generating response…"). User order: remove it from the send box. **Resolved in v2.15:** the composer row is gone and the reply-area label is now the Vibe-style animated dot grid + `Thinking` (`ThinkingDots`). | `src/components/messages/ReplyArea.tsx`, `src/components/messages/timeline/ActivityTimeline.tsx`, `src/components/ui/ThinkingDots.tsx` | code | **P0** |

## E. Blur / motion excess

| # | Finding | Location | Severity |
|---|---------|----------|----------|
| E1 | `motion-pop` entrance uses `filter: blur(4px)` on every menu/popover — unnecessary paint cost; OpenCode pops are opacity+transform only. | `motion.css` | P1 |
| E2 | Modal content entrance animates `blur(6px)→0`. | `Modal.module.css` lines 54–81 | P1 |
| E3 | Artifacts reveal blur 2.5–3px (WebProjectPanel, PreviewSurface) — reduced, not removed (one-time reveal, design identity kept). | artifacts CSS | P2 |
| E4 | Word-level blur (A1) removed entirely with the word-birth system. | — | **P0** |

## F. RTL

| # | Finding | Location | Severity |
|---|---------|----------|----------|
| F1 | Per-word `inline-block` spans isolate each word as its own bidi unit — Arabic punctuation (؟ ، :) attached to a word can flip to the wrong side, and `white-space` handling of the outside-space trick is fragile. Fixed from the roots by removing per-word spans. | `MarkdownAstRenderer.tsx` | **P0** |
| F2 | User message bubble has no `dir="auto"` — pure-Arabic user messages lay out LTR (wrong alignment + punctuation ordering). | `UserMessage.tsx` line 124–156 | **P0** |
| F3 | `.text-sweep` hard-codes L→R direction — dead code, deleted with A2. | `motion.css` | P2 |

## G. Dead / conflicting files (verified: no static or dynamic imports)

| File | Status | Action |
|---|---|---|
| `src/components/messages/useSmoothStream.ts` | no-op vestige, 3 importers | **delete**, replaced by `usePacedText` |
| `src/components/markdown/useThrottleMarkdownRender.ts` | replaced by paced machine | **delete** |
| `src/components/ui/loader.tsx` + `Loader.module.css` | zero importers (PegtopLoader and SquaresLoader are separate files, both used) | **delete** |
| `src/components/ui/trace.tsx` | zero importers | **delete** |
| `motion.css` `.text-shine` / `.text-sweep` blocks | zero usages | **delete** blocks |
| `ui/alert-dialog`, `ui/button`, `ui/hover-card`, `ui/collapsible` | used (Sider, ProfileCard, MemoryStudio, Source, trace) | keep |

## Execution order (user-mandated phases)

1. Audit (this document)
2. Thinking state fixes (timeline stagger removal, label settle)
3. Streaming / React rendering (paced text machine, per-word span removal)
4. Animation & blur (new TextShimmer, motion-pop/modal blur reduction)
5. Conflict & dead-file removal
6. Final tests: type / lint / unit / build / live custom-provider streaming / browser captures
