# Changelog

## 3.1.0 — Coarena provider switch: gpt-6-luna default

_2026-12-23_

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
