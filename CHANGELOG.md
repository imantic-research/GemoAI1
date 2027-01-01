# Changelog

## 3.10.0 — Ask UI safety net, effort redesign, ChatGPT-style memory, prompt seeds removed

_2027-01-02_

Ordered by the project owner after a live failure («اسئلة في عوض يطلع واجه ask
ui لا بل طلع في شات هيك أكبر مشكلة … صلحها من policy prompt … و زيل انميشين
ثلج و تصميمها كامل … مثل الموجودة في ChatGPT … دقق في مقاسات الهاتف»).

### The ask UI (the big one)
- **The prompt contract is absolute now**: ONE `gemo-interactive` card is the
  ONLY question surface. Asking in prose is named as a format violation, with
  a WRONG (prose numbered questions) / RIGHT (the fence) contrast — negative
  few-shot examples raise format compliance. ASK_POLICY, INTERACTIVE_CARDS and
  DO_NOT_LIST all carry the rule.
- **A deterministic safety net**: when a model still asks in prose, the
  trailing question block of a settled reply is converted into the same docked
  question card (`proseAskOf`): 2–4 question groups at the end of a short
  reply with an explicit ask signal, sub-options folded into their question,
  and a short closing line allowed. Riddles, interview question lists, single
  questions, fenced replies and substantive answers are left alone (pinned by
  tests, including the owner's exact transcript). The questions leave the
  displayed reply text (same contract as the fence); the stored text keeps
  them so the model still sees its questions and the user's answers.

### Effort — redesigned, snow removed
- The composer snow overlay, the slider frost sheen and the snow-dust flakes
  are deleted from the roots. The effort panel is now **level rows** in the
  model-panel language: Auto plus the levels the model actually supports, each
  with a one-line hint and a check that draws in on selection; arrow keys move
  the selection, Escape closes, RTL and phone widths hold. The standalone
  reset button stays retired — the Auto row is the reset.

### Memory — the ChatGPT-style page
- Settings → Memory is the quiet list of **what Gemo knows about you**: every
  live memory as a paragraph with its date, pinned memories first and marked,
  a delete button per memory and a two-step Clear all. The stats, activity
  log, search, chips and export/import are retired from the page (the store
  and the extractor are untouched).

### Prompts — the built-ins are gone from the system
- The twelve built-in prompt seeds are removed from the store; a fresh
  install seeds nothing and a stored copy from the old generation is purged
  once on read. The section shows only the user's prompts with create / edit
  / delete / Use in chat.

### Prompt quality (research applied)
- REASONING_DISCIPLINE gains the plan-verify rule: verify each step's actual
  result before building on it; when a step fails, say so and switch approach.

Tests: tests/v3-10-ask-ui.test.mjs (8); the memory, prompt, effort and snow
contracts updated deliberately; full CI gate green (806).


## 3.9.0 — Guest device credential, engine human-wait protocol, rolling compaction, server feature flags, Memory bank, Prompt library, Integrations controls, the dissolving image edge

_2027-01-02_

Ordered by the project owner («طبّق كل الإصلاحات بأعلى دقة بقمة أحدث وأفضل
معمارية حديثة … مايسكّر أو يخرب أو يتصنّع شي، كل شي من الجذور … وما في تقليص
أو عمل يحدّ من قوة أو مهارات») after the v3.8.1 review list, plus the second
reference frame for the image highlight («لا أقصد هذه … أقصد اللي في صورة
هذه»). Every item below replaced a defect that was traced end-to-end first.

### Guest identity (Worker) — no account, no bypass
- Guest identity was derived from `IP + User-Agent`, so one changed header
  minted a new identity and a new daily token budget. It is now a **signed
  device credential**: the device asks once (`POST /v1/guest-credential`),
  receives an HMAC-signed token (`gguest1.<payload>.<signature>`, carrying
  only issue/expiry times and a random id — no device data) and presents it as
  `X-Gemo-Device` on every Gemo Cloud request. Verification is a pure HMAC
  check; no D1 read on the hot path.
- Issuance is rate-limited per network (a one-minute burst and a rolling-day
  ceiling); a device without a valid credential falls back to a **per-network
  identity** — the User-Agent no longer takes part, so the old bypass is closed.
- The signing key is `GUEST_CREDENTIAL_SECRET` when set, otherwise an
  HKDF sub-key of `GEMO_API_KEY`. Firebase deployments are untouched (the
  header is ignored there; `requireAuth` still verifies the ID token).
- The app requests the credential in the background after boot (never blocks
  the first paint, reuses a stored one offline, renews after 60 days) and syncs
  its identity once per boot through `POST /v1/me` (the route had no caller).

### Engine — the human wait is a protocol, not a padded timeout
- The approval wait used to be padded into the tool timeout as a fixed
  five-minute budget: a later decision still executed the tool after the turn
  had moved on, and a slow decision timed the tool out. `ToolContext` now
  carries `waitForHuman`: the engine **pauses the execution fence** while a
  person decides and resumes it afterwards with the remaining budget. The wait
  itself is bounded (`HUMAN_WAIT_BUDGET_MS`, ten minutes); when it expires the
  approval request is withdrawn and the model is told the truth: the action was
  **not** executed.
- An execution that outlives its fence is cancelled (`controller.abort`),
  never left running behind the turn.

### Context — rolling compaction
- The auto-compact cache was keyed by the last omitted round, so every new
  omitted round threw the paid-for summary away and re-summarised **all**
  omitted rounds (up to 40 per request). Each session now keeps a **coverage
  record** (the handover plus the rounds it covers, persisted on the device):
  the stored handover is reused instantly for the rounds it covers and the
  model is asked only for the **increment** (current note + the newly omitted
  turns). The live request never waits; rounds not yet folded in get a small
  local digest until the update lands. A failed update keeps the previous
  record intact.

### Server feature flags — the missing consumer
- The Worker's flag engine (kill switch, targeting, rollout) behind
  `GET /v1/flags` had no reader in the app. `services/flags/remoteFlags`
  loads the evaluated flags in the background, caches the last answer on the
  device and treats the server value as an **upper bound** on `memory`,
  `skills`, `web_search` and `auto_compact`; a flag never configured leaves
  the feature to the local settings. The tools registry receives the bound
  through an injected gate so the tool core stays store-free.
- `scripts/flags.mjs`: operator CLI for `/v1/admin/flags` (list / set /
  delete) with `ADMIN_TOKEN` from the environment.
- `web_open` reads JavaScript-rendered pages through `POST /v1/browser-run`
  (a real browser on the Worker) when the direct and Worker readers return
  only an app shell — the route had no caller.

### Memory Studio — the bank browser
- List, fuzzy search, category chips, pin/unpin, delete, Clear all (two-step
  confirm), and Export / Import of the bank (`memoryIO`, previously unused).
  The manual "add a memory" input stays retired (memories are learned in chat).
- The retrieval evaluation harness (`evaluation.ts`, previously unused) now
  runs as a regression gate over its golden cases.

### Prompts — a real library
- A new Settings → Prompts section with full create / edit / delete on the
  prompt store (previously insert-only through the command palette), search,
  an All / Mine / Built-in filter, live limits, and "Use in chat" through the
  same composer path the palette uses.

### Integrations — the store finally has controls
- Plugin and tool enable/disable switches (`togglePlugin`, `setToolConfig`),
  a New skill form (`addSkill`) and Edit / Delete on the skill page
  (`updateSkill`, `removeSkill`). Built-in seeds stay read-only (editing
  them would replace the original with no way back); the dead `botCharacter`
  setting was removed.

### Guest mode — no dead ends
- In local guest mode the UI never offers a sign-in that cannot succeed: the
  rails, the Settings account section and the provider center show an honest
  guest state instead, the sign-in dialog cannot open, and "Sign in and retry"
  retries directly. With Firebase configured nothing changes.

### The image highlight (owner reference, second frame)
- The lower edge of an image now **dissolves into the surface** (a gradient
  mask) with a wide soft light blooming beneath it — white on the dark theme
  like the reference, a cool tint on the light theme — on generated images and
  attachment thumbnails alike. Hover or focus slides the mask away and shows
  the whole picture. The hairline under an image-only reply is gone: the
  dissolving edge is the separator.

Tests: tests/v3-9-guest-credential.test.mjs (7), tests/v3-9-human-wait.test.mjs
(6), tests/v3-9-rolling-compact.test.mjs (4), tests/v3-9-remote-flags.test.mjs
(3), tests/v3-9-memory-studio.test.mjs (10), tests/v3-9-memory-retrieval-eval
.test.mjs (4), tests/v3-9-prompt-library.test.mjs (18),
tests/v3-9-integrations-wiring.test.mjs (12), tests/v3-9-guest-mode.test.mjs
(7); full CI gate green (812).


## 3.8.1 — Precision review, luminous image edge

_2027-01-01_

Ordered by the project owner («راجع بدقة أي نظام تلقاه معماريته مخرّبة أو ناقصة
ميزات … قدراته قوية لكن انحُدّت وانخربت فيها، لهذا راجع بدقة وكل منطقة وصلح
بدقة من الجذور ما تخرب … وضَع الهايلايت اللي تحت الصورة مثل الإطار الأحمر،
متكامل مع الثيمات»). Every item below was traced end-to-end before it was
changed and is pinned by a contract test in `tests/v3-8-1-review-fixes.test.mjs`.

### The luminous lower edge (owner reference)
- Image cards (generated images, attached image thumbnails and the reveal
  button) now carry the highlight from the reference frame: a soft light
  **spilling out under the card** and a **gentle white fade across the lower
  edge** inside the picture. Both are theme tokens (`--gemo-glow-rgb`,
  `--gemo-glow-alpha`, `--gemo-glow-fade`): a faint blue-tinted light on
  the light theme and a white light on the dark theme, exactly like the
  reference. The reveal animation no longer blurs.

### Chat pipeline
- **Provider errors are structured end to end**: the engine parses the JSON
  error body (`error.message`, `error.type`), keeps the server type and
  `Retry-After` on the `stream.failed` event, and the bridge forwards both
  to `ApiError`. A structured 401/429/5xx now reads as the server's own
  message instead of raw JSON, and an upstream key rejection is no longer
  retried as if it were an outage.
- A rejected `fetch` (offline, DNS, CORS) is classified as a **retryable
  provider outage**, so reconnect and provider fallback kick in; unrelated
  exceptions stay internal and a cancelled request is never a network failure.
- A **413** response or an engine `context_overflow` classification now
  shrinks the context window like a token-overflow 400 does.
- Every tool result is **paired with its assistant `tool_calls` message** in
  the live trail, so a retried round after a 429/network failure still sees
  the earlier results instead of re-running external tools.
- Deleting a session during the continuation gap now **releases the stream
  slot** instead of returning silently with the slot still held.
- Interrupted replies: the "auto-resumed" flag is raised **only when the
  resume actually runs**, so a hidden tab still resumes when the user comes
  back.
- Regenerate and edit keep the **pinned skill**; a queued send that fails to
  flush **restores the draft**, cancelling it discards the snapshot cleanly.
- Learned skills are injected **even when auto-learn is off** (the switch only
  gates saving new skills), and skill usage is counted **once per turn**.
- Background memory extraction uses the **provider that actually answered**
  the turn (the fallback, not the first choice).

### Knowledge and tools
- **Memory contradictions**: a new memory that contradicts an older fact
  supersedes it (and removing the newer one revives the older); a vaguer text
  no longer replaces a richer memory.
- The DuckDuckGo Lite search engine was dead (wrapped `uddg` links were never
  unwrapped) — it is a live engine again, and a stale search refreshes in the
  background without inheriting the caller's abort.
- Research corroboration counts **distinct researchers** (no hit starts
  pre-corroborated).
- Prompts no longer name tools that do not exist (`read_project_file`,
  `preview_run`, `list_project_files`, `read_link`); the direct
  `http_request` fallback validates the URL with the same guard as
  `web_open`, and search output is wrapped as untrusted and neutralized.
- The legacy-skill purge no longer collides with two live built-in skills.

### App shell
- **Signing out keeps chats, settings and memory** on the device; only the
  Firebase auth state is cleared (account deletion uses the same routine).
- Text file previews load from the blob URL when no `File` object is passed.
- **Settings is reachable without an account** (both side rails); "Change API
  key" opens the Providers section instead of the account tab.
- A malformed percent-encoded route no longer blanks the app; the collapsed
  side rail is `inert` so it leaves the tab order.
- PWA manifest icons and the service-worker precache point at real files.
- Help and Terms copy describes the real product (local-only chats, the daily
  token budget, no community links that do not exist); the Upgrade button only
  shows when a higher plan exists.
- The dev server stamps `/version` from `package.json` (it was frozen at an
  old release and showed a false "new version" banner).

### Also in this release
- `docs/architecture-suggestions-2027.md`: 200 suggestions for modern chat
  and system architectures (13 categories, prioritized).


## 3.8.0 — Motion system tokens, draggable Segmented thumb, panel choreography, AI face engine, fuzzy search kernel, reciprocal rank fusion

_2027-01-01_

Ordered by the project owner («انميشين وترنزيشن فتح السلايدر طوره مريح وأحدث …
انميشين فتح تايملين أو نموذج ماهو جيد … وجه الذكاء الاصطناعي تحسه ناقص انميشين
أدق … تحسين في انميشين فتح تبع search … معمارية أدق في نظام بحث بأحدث
معماريات … زيل هايليت أزرق لما أضغط على Skills Center … مش تخرب»).

### Motion system (one token layer)
- `theme.css` now owns the motion language: a damped **spring drawn with
  `linear()`** (3% overshoot, settles at 1), Material 3 Expressive
  **open** (decelerate) and **close** (accelerate) curves, and four durations.
  Every sheet that uses the spring declares a `cubic-bezier` first and gates
  `linear()` behind `@supports`, so older engines keep the same motion.
- Shared open/close choreography: the thing that opens **decelerates into
  place**, the thing that closes **accelerates away**, and content fades before
  the height finishes in both directions (no squeezed content).

### Sliders and panels
- **Segmented control**: the thumb can be **dragged** — it follows the pointer
  or a finger (`transform` only), lifts with a deeper shadow, snaps to the
  nearest enabled option on release and reports it exactly once; a plain tap
  still uses the native click, so keyboard and screen-reader behaviour are the
  same radiogroup as before. `touch-action: pan-y` keeps vertical page
  scrolling free. The spring glide uses `linear()` where supported.
- **Composer inline panel** (model / effort / attach): opens with the shared
  open curve (340ms) and closes faster (200ms); the model list lands with its
  rows in one short wave on the first open only (never while typing in its
  search), and the check mark is drawn in.
- **Effort slider**: the knob moves on `transform` (`--knob-x`) instead of
  animating `inset-inline-start`, so the glide stays on the compositor; the
  label no longer blurs in (`filter: blur` removed, as in the rest of the
  system) and the panel opens on the same curve as the box that expands for it.
- **Timeline fold**: shared open/close curves, a 3px list reveal on the same
  curve, and the chevron rotates with a light spring (was a 140ms flick that
  finished before the fold). No per-row stagger (v2.2 contract kept).
- **Command palette (⌘K)**: the old `blur(5px)` entry filter is gone — the
  overlay fades, the panel rises 6px and scales 0.985→1 on the open curve, rows
  follow in a wave, and closing now has a 140ms exit instead of vanishing.
- Message entrance uses the shared open curve.

### AI face
- The orb lands with a spring pop and **smiling eyes** (`u_mood`: thin arcs for
  0.9s that relax into the open eyes), then looks around.
- Gaze moves on a **damped spring** (ω = 20, ζ = 0.8) instead of a linear ease,
  so the eyes settle with a natural overshoot; every few blinks is a double
  blink. Reduce Motion still holds a still frame and skips the smile.
- Shading: a key light from the upper left, a darker limb, a small specular
  highlight, a soft shadow that seats the eyes in the face and a gloss dot in
  each eye. The CSS fallback face carries the same shading.

### Search
- **`fuzzyMatch`** — one in-app search kernel (no dependencies) used by the
  command palette and the chat-history search: case folding, Latin diacritics
  and the Arabic forms users type interchangeably (أ إ آ → ا, ة → ه, ى → ي,
  ک → ك, tashkeel removed); ranking exact > prefix > word start (incl.
  camelCase and `-`, `_`, `/`) > inner substring > ordered subsequence; every
  match carries the **original string ranges**, so highlights land on the
  letters the user sees. The palette also matches group names ("appear" finds
  Appearance) and shows the group as a hint instead of repeating headers.
- **Web search fusion**: the 13 engines are now merged with **reciprocal rank
  fusion** — a result several engines rank highly rises, replacing the fixed
  round-robin that gave every engine the same share regardless of quality —
  combined with word-aware term matching (Latin terms match whole words or
  word prefixes, so `cat` no longer matches *category*; Arabic terms still match
  inside the word because of attached clitics) and a phrase bonus.
- Dedup folds AMP and print variants (`/amp`, `?amp=1`, the Google AMP cache)
  and merges the same title on the same registrable domain.
- **stale-while-revalidate** cache: a result past its 3-minute freshness but
  within 10 minutes is returned at once and refreshed in the background.

### Sidebar
- **Skills Center no longer turns into a blue gradient block** when active: it
  uses the same theme-token selected state as the active chat row and the
  collapsed rail (neutral surface, theme ink, weight 600) in both themes.

### Tests
- `tests/v3-8-motion-search.test.mjs` (18 tests): motion tokens and their
  `@supports` gate, the drag contract, panel curves, the neutral sidebar state,
  the palette exit, the orb engine, the fuzzy kernel's ranking/Arabic
  folding/highlight ranges, and fusion behaviour (agreement, word-aware
  matching, AMP folding, domain cap).

## 3.7.0 — Arabic typography root fix (Noto Sans Arabic), AI face on the thinking header, sliding Segmented control, composer surface without a drawn line

_2027-01-01_

Ordered by the project owner («في لغة عربية مره كبيرة وكثير فضاء وحتى جدول
مقصوص … استعمل خط أفضل ومريح للعربي … أول مشكلة من مستخدمين لازم تتصلح …
تحسينات في تصميم صفحة الـ settings والسلايدر … تحت الـ composer خط، لا خط بل
متلاشي … رح نضيف وجه تصميم ذكاء اصطناعي يظهر في وقت اكتمال … themes Black
and Light»).

### Arabic — first user-reported problem, fixed from the root
- The app shipped **no Arabic font**: Arabic text fell back to the device's
  system font (large, widely spaced, different on every phone). **Noto Sans
  Arabic** (variable, Arabic-only subset, 166KB, `font-display: swap`,
  `unicode-range`) is now bundled and sits right after DM Sans in every font
  stack, so Latin stays DM Sans and Arabic is identical and comfortable on
  every device. Grok itself could not be inspected (Cloudflare challenge); it
  renders Arabic with the system font, which on Android is this same family.
- Arabic looked bigger and more spaced than Latin at the same size: RTL content
  now has its own type tokens (body 15/26 instead of 16/28, headings −2px,
  tables 14/23) that still follow the user's density scale.
- Headings carried `letter-spacing: -0.012em`, which breaks the joined Arabic
  script; RTL text now has zero letter-spacing, 1.6 leading and tighter
  paragraph/heading margins. The Arabic table fits a desktop column whole.

### AI face on the thinking header
- The owner-supplied LiveOrb engine (WebGL sphere whose eyes follow the
  pointer, glance around when it rests, and blink) is integrated as the
  `ThinkingOrb`: it fades in at the timeline trunk beside the chevron **only
  once the thinking group settles** ("Thought for …"); while the group works,
  the same slot holds the live phase loader, so nothing jumps. White on the
  dark theme, black on the light theme. It follows Settings → Reduce Motion
  (a still frame), mounts its GPU context only near the viewport, recovers a
  lost context and falls back to a CSS face without WebGL.

### Composer and settings
- **The hard line around the composer is gone**: in the dark theme a bright
  40% white frame appeared on focus. The composer is now a raised surface that
  fades into the page (6% → 10% lift on focus, soft shadow, no hairline in
  dark; a faint hairline plus shadow in light).
- **Segmented controls have one sliding thumb** (`base/Segmented`, iOS 26 /
  Material 3 Expressive pattern) instead of repainting each button: real
  radiogroup semantics, arrow-key navigation, RTL mirroring, larger touch
  targets on phones, snapping under Reduce Motion. Used by Interface density
  and Response length & format.

### Verification
- Unit suite: 699 passing (new `tests/v3-7-arabic-orb.test.mjs`). Type-check,
  build, release verification and `wrangler deploy --dry-run` pass.

## 3.6.0 — Phone layout root fixes, Soft theme removed, WCAG contrast, region failover, read-aloud language detection

_2027-01-01_

Ordered by the project owner («The phone layout is completely broken — افحص
بدقة وصلح من جذور … إزالة soft theme بدقة عالية جداً … دقق في الثيمات هل في
مشاكل تباين … دقق في thinking and stream and replay and markdown … أغلق أي
ثغرة تضعف مستواي وأي عوائق مصطنعة»).

### Phone layout — root causes, found with a seeded real conversation
A realistic conversation (thinking, headings, table, code, lists, Arabic RTL
content) was injected into the local app and audited at 390/360/320px with a
programmatic overflow + touch-target audit.
- **Tables were clipped on every phone**: `table { width: max-content }`
  forbade wrapping, so a three-column table always exceeded the screen and was
  cut with no visible scrollbar (mobile browsers hide scrollbars). The table
  now uses shrink-to-fit auto layout — it wraps inside its card, and only
  unbreakable content scrolls horizontally — and the scrollable edge fades
  (direction-aware via `:dir()`, works for `dir="auto"` Arabic content).
- **The copy toolbar covered the table header**: the Markdown/CSV buttons were
  an always-visible overlay on touch devices. They now sit in a toolbar row
  above the table (hover-revealed on desktop, visible on touch).
- **Code blocks had a fixed 380px body** (300px on phones): two lines of code
  left a grey void half the phone screen tall. The body is now content-sized
  up to a cap (380px / 320px on phones) and scrolls inside — as in
  ChatGPT/Claude. Preview panes keep their own definite height.
- **Thinking showed two headers for one text**: a thinking-only reply needed
  "Thought for 1s" and then "Thought process 0.8s". The group header is now the
  single toggle; the prose renders directly below it (cap, fade and live-tail
  pinning preserved).
- **Touch targets**: composer circle controls get an invisible 44px hit ring
  (36/34px visuals unchanged), message actions are 40px with 44px centres on
  touch, code block buttons are 44px on phones, and the auto-send voice button
  has its own accessible label instead of duplicating the mic's "Voice input".

### Themes
- **Soft theme removed completely**: preference type, migration of the stored
  value, theme application, the stylesheet block, the settings card, the
  command palette entry and the i18n keys. Remaining: Light / Dark / System.
- **Contrast audit** (`scripts/contrast-audit.mjs`, wired into the unit
  suite): the dark theme used a white ink on the light accent (4.0:1). The
  accent ink is now dark (4.82:1); every text/background pair in both themes
  passes WCAG AA.

### Worker — region failover
- `gpt-6-luna` is refused by Coarena in some server regions
  (`model_region_restricted`). When the provider refuses for a region reason,
  the worker retries once on the same provider's unrestricted model and tags
  the response with `X-Gemo-Failover: <requested> -> <served>`. All other
  errors keep their classification.

### Read-aloud («تحسينات تكلم»)
- Language detection knew only Arabic and Chinese: Japanese was read with a
  Chinese voice and every other language with an English one. It now detects
  Japanese, Korean, Cyrillic, Greek, Hebrew, Thai, Devanagari, Turkish,
  Spanish, Portuguese, German and Polish from their scripts and distinctive
  letters, and clears Chrome's paused-after-cancel `speechSynthesis` state
  before speaking. The owner-ordered double speech speed is untouched.

### Verification
- Unit suite: 693 passing (new: `tests/v3-6-mobile.test.mjs`,
  `tests/contrast.test.mjs`). Type-check, build, release verification and
  `wrangler deploy --dry-run` pass.
- Live: streaming works end to end on the deployed worker (TTFT 1.4s with
  reasoning deltas); D1 `gemo-db` inspected read-only — schema intact, 11
  users, daily usage rows recorded through today.

## 3.5.0 — Gemini pulse removed, prompt budget root fix, context-aware attachment limits, comfortable streaming output, deploy hardening

_2027-01-01_

Ordered by the project owner («زيلها تمام نبض Gemini تحت الكومبوزر من تصميم …
إزالة عوائق وهمية مصنوعة تحد من قدرته … تحسينات أنيميشن الإخراج يكون مريح …
نص مريح … optimize markdown in chat … نظام ضغط … تحديثات policy prompt …
زيل من المطورين yessir amen … صلح مشكلة الديبلوي على كلاود فلار … ماتخرب
أي شي تأكد»).

### Design — the Gemini pulse is gone
- `ComposerLightPulse` (component, styles and `pulseMath`) is deleted and
  every trace of it is removed from the composer: the pulse state
  (`pulseKey` / `pulseMuted`), the tap/focus triggers, the Escape-to-mute
  branch and the capsule anchor attribute. The composer keeps its hairline
  border and the owner-tuned 18px breathing gap under the box. The effort
  panel's snow overlay is unrelated and stays.

### Capability — artificial limits removed (root causes)
- **Prompt budget**: the instruction layer is ~3.5k tokens, but its budget on
  any 128k model was 2,560 — so the composer dropped, in this order, the
  enabled skills, the per-turn response directives, the model facts (vision
  support) and the verify-before-send gate. The floor is now 4,096 tokens
  (3% share, 16k cap) and the per-turn directives and skills rank last for
  dropping, so a 128k model keeps the full prompt.
- **Context window**: 30% of the window was always reserved for output, i.e.
  ~300k tokens of history withheld on a 1M-context model. The reserve is now
  capped at 64k: identical behaviour up to ~218k, more real history above.
- **Text attachments**: the caps (120k chars/file, 240k total, 6 files) were
  fixed regardless of the model. They now follow the context window —
  unchanged up to 256k, scaling to 4× and 12 files at 1M.
- **Brevity is a default, not a cap**: the `simple` response shape asked for
  1–3 sentences unconditionally; it now allows a longer answer when a
  complete, correct one needs it.

### Policy prompt (2027 refresh)
- The "Amen and Yessir are developers" credits are removed from the identity
  and project-knowledge modules (owner order).
- Anti-sycophancy rule: no flattery or agreement just to please; disagreement
  with the reason and a better option.
- Screen-comfortable Markdown rules: short paragraphs, lists only for real
  sequences, tables only for comparable facts, headings only in long answers,
  a language tag on every code block, bold only for must-find words.

### Comfort — output animation and text
- While a reply streams, each newly mounted Markdown block (paragraph,
  heading, list, code, table) enters with a 260ms / 4px ease-out rise instead
  of appearing abruptly; the finished reply has no motion. Reduce Motion
  disables it through the existing global contract.
- `text-wrap: balance` on headings and `text-wrap: pretty` on paragraphs and
  list items (progressive; ignored where unsupported).

### Deploy hardening
- **Root cause of the failing Cloudflare builds found and fixed.** The
  repository ships both `package-lock.json` and `bun.lock`; Workers Builds
  picks Bun because `bun.lock` exists and freezes the lockfile in CI. The
  3.4.0 dependency changes (esbuild `^0.28`, the katex override) were never
  written to `bun.lock`, so every build failed within seconds with
  `lockfile had changes, but lockfile is frozen` (reproduced locally with
  `CI=true bun install --frozen-lockfile`). `bun.lock` is regenerated and a
  regression test now fails whenever it drifts from `package.json`.
- The project directory in `vite.config.ts` derives from `import.meta.url`
  (works on every Node version), `.nvmrc` pins Node 22 for build images, and
  `wrangler deploy --dry-run` bundles the Worker cleanly. The live site
  itself was healthy throughout (`/healthz`, `/version`, security and cache
  headers).
- A GitHub Actions `ci.yml` now runs type-check, unit tests, build and
  release verification on every push and pull request (it passed on the
  3.5.0 commit); `npm run ci` runs the same four gates locally. Deployment
  stays with Workers Builds.
- Regression tests: pulse removal, prompt budget floor and drop order,
  Node-independent Vite config, `bun.lock`/`package.json` sync.

## 3.4.0 — Gemini pulse under the composer, complete Soft theme, mobile composer fit, upload-extension root fix

_2027-01-01_

Ordered by the project owner («تحسينات وإصلاحات بدقة عالية في الثيمات في الشات …
تكامل Gemini نبضه تلك ليكون تحت الكومبوزر … صلح ثيمات وامتدادات … إصلاحات من
الجذور وبأحدث معايير 2027»).

### Gemini pulse — the light now lives under the composer
- Root cause: the pulse layer rose 290px above the capsule and stopped 14px
  below it, and its under-light bar sat entirely behind the opaque capsule, so
  nothing glowed beneath the box — the pulse floated in the message area.
- Every layer is now anchored to the measured capsule
  (`[data-composer-capsule]`): a wide under-glow pool centred just under the
  bottom edge, two side glows flanking the lower half, a short star halo
  hugging the top edge (150px, down from 290px) and a sparse sparkle band
  beneath the box. The under-light bar straddles the bottom edge and is
  visible in the breathing gap (26px on desktop, was 18px).
- The anchor is relative to the capsule, not the canvas: opening the inline
  model/effort panel (capsule 60px → 435px) no longer drifts the glow upward.
- Soft theme gets its own warm hue path (amber-coral → rose) so the pulse no
  longer reads as a cold blue smear on the warm surface; light and dark keep
  the Gemini coral → violet → indigo sweep.
- Performance and correctness:
  - the rAF loop runs only while the composer is focused and the tab is
    visible; idle, hidden and Reduce Motion states draw one still frame and
    stop (previously a continuous loop even when idle);
  - observers and listeners are created once per mount — focus/blur no longer
    tears down and rebuilds the `ResizeObserver`, `MutationObserver` and
    listeners on every focus (previously twice per focus);
  - body mutations are filtered by a theme/motion signature, so unrelated
    class toggles (modals, palette, density) no longer force a layout;
  - star buckets are reusable flat arrays (no per-star object per frame);
  - the `ResizeObserver` feature check now precedes construction (it was dead
    code after the constructor);
  - Reduce Motion leaves the canvas empty instead of drawing a hidden frame.

### Themes — Soft is a complete family, surfaces follow tokens
- Soft theme root fix: it only re-skinned surfaces and kept the cool dark
  ink, borders, interactive fills and blue accent, so text and lines read
  cold/grey on brown. It now defines the full warm set — ink steps, border
  steps, hover/active fills, amber brand accent (+ focus rings, selected
  states, ghost buttons), inverted/foreground ink, agent bubble and
  success/error tones.
- Settings cards, the settings side-navigation active pill and Appearance
  sections used hardcoded cool literals (`rgb(35,36,39)`, blue-50, blue-400)
  and ignored the Soft theme entirely; they now read the theme tokens
  (identical values in light and dark).
- The command palette can switch to Soft (it listed Light, Dark and System
  only).
- Theme switch no-transition window closes after a full frame (double rAF)
  instead of `setTimeout(0)`, which could release before the style recalc
  and let a short transition flash through.
- Resolved theme is published on `<html data-theme>` (`light`/`dark`/`soft`)
  for global CSS and extensions; every `theme-color` meta (now one per
  `prefers-color-scheme`) receives the real background colour.
- Skill-chip "bolt" sweep used a fixed white flash that vanished against the
  white light-theme composer; it is now theme-aware (brand blue in light,
  warm ink in dark/soft).

### Composer expansion and mobile
- Mobile root fix: the Welcome page kept a desktop width (640px) while the
  mobile rule removed its `max-width`, so on every phone the composer ran
  past the right edge and the mic/send buttons were clipped. It now follows
  the container width.

### Upload extensions — root fix
- Six entries were camelCase (`tmTheme`, `tmLanguage`, …) and could never
  match, because `getFileExt` lower-cases the extension before comparing.
  The exported list is now lower-cased and de-duplicated by construction and
  the lookup is a `Set` (O(1)) instead of a linear scan over ~1,000 items per
  file.
- 2027 types added: iPhone HEIC/HEIF photos, audio and video for vision
  models (mp3, wav, flac, mp4, webm, mov…), archives (7z, tar, gz…), data and
  ML formats (jsonl, parquet, onnx, safetensors…), CAD (step, dwg…),
  certificates and more (69 additions).

### Release hygiene
- The stale duplicate `src/index.html` (pointing at icons that do not exist)
  is removed; `verify-release` now checks the real Vite shell and also guards
  the Vite `buildId` and the shell version meta, which `bump.mjs` now updates
  too (the build stamp had gone stale in three earlier releases).
- `vite.config.ts` uses `import.meta.dirname` instead of `__dirname`, which
  Vite's upcoming native config loader rejects.
- Dependency hygiene: `npm audit` reports **0 vulnerabilities** (a nested
  `katex@0.16.47` under `micromark-extension-llm-math` carried a low-severity
  prototype-pollution advisory; a tree-wide override now resolves every katex
  to 0.19.x). `esbuild` is bumped to `^0.28` to satisfy Vite 8's peer range —
  the previous `^0.25` pin made a plain `npm install` fail with ERESOLVE.
  Major upgrades that need live API verification (`@google/genai` 3, `express`
  5, `lucide-react` 1, `dotenv` 18) are deliberately left for a release where
  the provider can be exercised end-to-end.
- README: dev port (3000) and version wording corrected.
- Regression tests added for the under-composer anchor, the Soft hue path,
  the body signature filter, the extension list and the Soft token set.

## 3.3.0 — Quieter loading, sharper composer, audited Gemini pulse, cleaner thinking stream

_2026-12-31_

- The Gemini-style morphing loading animation is fully removed from the design:
  no full-screen intro overlay and no animated loader above "Loading chats...".
  The loading state is plain status text with Retry on error, so the app opens
  straight into the workspace.
- Composer definition rebuilt: all ambient/lift/focus shadows and the glow ring
  are removed. One precise hairline border (theme text color at 16%) defines
  the capsule; hover darkens it to 26% and focus to 40%, in light, dark and
  soft themes alike.
- Gemini pulse under the composer audited and fixed:
  - the wave no longer snaps back to a coral crest when the tab returns, the
    theme changes or Reduce Motion is toggled — phase stays continuous;
  - stars render in batched hue/alpha buckets (one fill per bucket) instead of
    one fill and one style string per star;
  - light, dark and soft themes each get a tuned star tone and ambient wash
    (light is a soft watercolor, dark glows, soft is warm-tinted);
  - DPR/zoom changes rebuild the canvas backing store via a resize listener;
  - soft theme changes now redraw the canvas immediately.
- Thinking stream fixes:
  - inline thinking tags now close only on their own closing tag — a literal
    `</thought>` or `</reasoning>` inside `Thinking` content no longer cuts
    the reasoning stream early, and partial suffixes are held only for the
    active closing tag;
  - the live thought tail is pinned before paint (`useLayoutEffect`), so new
    reasoning lines never flash at the clipped bottom edge;
  - "Thought process", "Working…", "Thought it through" and "Worked" now come
    from the translation table instead of hardcoded strings.
- Version identity synced to 3.3.0 (package.json, lockfile, index.html meta,
  Vite build id, wrangler var, README).

## 3.2.1 — Sign-out no longer hangs on "Loading chats..."

_2026-12-30_

- Root fix: sign-out deleted IndexedDB while this page still held the chat
  database open. `deleteDatabase('chat-demo')` stayed blocked, so
  `wipeLocalAccountData()` never resolved, the reload never ran, and new tabs
  queued behind the pending delete showed "Loading chats..." forever.
- Sign-out now closes the chat database first, deletes each local database
  with a bounded wait (`onblocked` / timeout), and always returns to `/`.
- The chat database closes itself on `versionchange` and resets on
  `terminate`, so a delete or upgrade from another tab is not blocked.
- Other Gemo tabs receive a sign-out notice over BroadcastChannel, close
  their connection and return to the signed-out app.
- Opening the local database now has an 8 s timeout. If storage stays
  blocked, the UI shows the load error and Retry instead of an endless
  spinner.
- Version identity synced to 3.2.1 (package.json, lockfile, index.html meta,
  Vite build id, wrangler var, README) so `/version` and the SPA meta agree.

## 3.2.0 — Dual provider: ModelScope DeepSeek & Qwen join Coarena

_2026-12-24_

Ordered by the project owner («ضيف آخرين كمان ضيفهم معهم تبع ModelScope…
ديب سيك و كوين بي دقه»): the DeepSeek and Qwen models return as live
first-class models next to the Coarena GPT family, with their **exact**
ModelScope ids.

### Models — 8 live models across two providers
- **Coarena** (`https://coarena.ai/api/v1`, secret `GEMO_API_KEY`):
  gpt-6-luna (default), gpt-6-1-terra, gpt-6-1-sol, gpt-6-2-sol — unchanged.
- **ModelScope** (`https://api-inference.modelscope.ai/v1`, secret
  `GEMO_SCOPE_KEY`) — ids verified live (chat + SSE) on 2026-12-24:
  - `deepseek-v4.1-flash-1017` → `deepseek-ai/DeepSeek-V4.1-Flash-1017`
  - `deepseek-v4.1-flash-1214` → `deepseek-ai/DeepSeek-V4.1-Flash-1214` (new)
  - `qwen3.8-27b` → `Qwen/Qwen3.8-27B`
  - `qwen4-35b-a3b` → `Qwen/Qwen4-35B-A3B`
  The remaining ModelScope DeepSeek/Qwen listings were probed and rejected
  (400 "has no provider supported" / 403 "account does not have access"),
  so they are not exposed.
- The three ids that were retired as renames in v3.1 are live again; every
  old session referencing them resolves to the real models (case-insensitive).

### Worker — per-model provider routing
- `models.ts` now carries `provider` + `upstream_id` per model and exposes
  `resolveModelRecord`; `chat.ts` picks the endpoint and secret from the
  model card (Coarena → `GEMO_BASE_URL`/`GEMO_API_KEY`, ModelScope →
  `GEMO_SCOPE_BASE_URL`/`GEMO_SCOPE_KEY`) and names the missing secret
  precisely in the unconfigured error.
- Root cause of the old ModelScope 401: the user token had been copied into
  the secrets file corrupted (missing characters). The correct token
  verifies live; it is set as `GEMO_SCOPE_KEY` on the Worker.

### Frontend
- `registry.ts` catalog gains the four ModelScope models (1M context,
  vision, tools, reasoning); `deepseek-v4.1-flash-1214` gets the DeepSeek
  reasoning dialect (reasoning_content, effort low→max).

## 3.1.0 — Coarena provider switch: gpt-6-luna default

_2026-12-23_

- Switched the live provider to Coarena Model API
  (`https://coarena.ai/api/v1`): gpt-6-luna (default), gpt-6-1-terra,
  gpt-6-1-sol, gpt-6-2-sol — the root fix for the ModelScope 401.
- Smart Placement enabled: Coarena applies a per-region model policy, so the
  Worker executes near the provider origin and egresses from an allowed
  region for every user.
- CI Workers Builds build_command set via the Builds API (deploys were
  shipping without dist/); /version reads the real build stamp from
  version.json.

## 2.26.0 — Three live models on ModelScope + cloud daily limit (2026-12-23)

Root rewrite ordered by the project owner («تغيرات عملاقة ودقيقة»):

### Models — real names, no wrapper branding
- **Removed** the single-model Gemo-2.7 catalog and every legacy naming
  (gemo-free / super-gemo / gemo-lite / gemo-flash / gemo-max / mimo-* / gemo-image*).
  Old ids still resolve silently to the default model so no old session breaks.
- **Added** three live models on ModelScope API-Inference
  (`https://api-inference.modelscope.ai/v1`, OpenAI-compatible):
  - `DeepSeek-V4.1-Flash-1017` (default — the same engine Gemo-2.7 ran on),
  - `Qwen3.8-27B` (1M hosted context, vision + video input, tunable thinking),
  - `Qwen4-35B-A3B` (1M native context, Vision Encoder, reasoning effort
    low/high/xhigh per the official model card).
- Model picker now lists the live catalog from the Worker `/v1/models`
  (discovered, not hardcoded), with the vision tag where documented.

### Provider switch
- Base URL moved from `discovery-api.intern-ai.org.cn` to
  `api-inference.modelscope.ai/v1` (public `GEMO_BASE_URL` var); the key stays
  a Worker secret (`GEMO_API_KEY`). Retry/continuity logic is preserved.

### Usage — Google AI Studio / Antigravity style
- New cloud daily limit: **10,000,000 tokens per user per day** (prompt +
  completion) counted in D1 (`usage_daily`), enforced with a clean
  `daily_limit_reached` 429 that carries `resetsInSeconds`, refreshing at
  00:00 UTC.
- `GET /v1/quota` now returns the full `daily` snapshot (plan, used/limit/
  remaining tokens, percent, resetAt) plus the legacy counters.
- Usage page redesigned from the roots after the reference screenshot:
  plan card ("Your plan: Gemo Free" + Upgrade), "Gemo Models" section, and the
  hero "Daily Limit Remaining" card with a progress ring, live countdown and
  manual refresh.
- Account menu shows the daily token limit (works in guest mode too).

### Auth — per-IP guest mode
- With `FIREBASE_API_KEY` unset the Worker derives a stable guest identity
  from the client IP (SHA-256), so the whole app works without Firebase and
  every guest still gets real D1 usage accounting; a light per-IP chat rate
  limit (30/min) protects the shared key. Setting the secret restores full
  Firebase auth automatically.

### Worker & deploy
- `wrangler.jsonc` is committed again: `gemo-chat` (public URL unchanged),
  assets binding with `run_worker_first` for `/v1/*`, D1 `gemo-db`, ModelScope
  var, observability logs.
- Worker name identity (`/version`) now matches the deployed script
  (`gemo-chat`); `dist/version.json` is stamped by the build so the SPA
  update check works on Cloudflare deploys.
- SSE frames keep the requested public model id on every model switch.
- **CI fix (root cause)**: the GitHub check "Workers Builds: gemo-chat" was
  failing (`assets.directory ./dist does not exist`) because the Cloudflare
  build config had an **empty build command** — CI ran `npx wrangler deploy`
  without ever building the SPA, and `dist/` is git-ignored (generated).
  Fixed via the Builds API: `production.build_command = "npm run build"`
  (previews too), so CI now runs `bun install` → `vite build` →
  `wrangler deploy` and the check is green.

### Upgrading
```bash
bun install            # or npm install
npm run lint           # tsc strict
npm run build          # vite build → dist/
npx wrangler deploy    # serves dist/ + worker/src/index.ts
```
Set secrets once: `npx wrangler secret put GEMO_API_KEY` (ModelScope token),
optionally `npx wrangler secret put FIREBASE_API_KEY` to enable sign-in.
