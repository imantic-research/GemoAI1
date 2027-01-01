# Gemo AI

Gemo AI is a chat-first AI app: a React single-page app served from the same
origin as a Cloudflare Worker that proxies chat, vision input and integrations behind
one authenticated `/v1` API. Every page has a real URL (`/chat/:id`,
`/settings/providers`, `/skills/…`), so Back/Forward, refresh and sharing
links all behave like a normal website.

**Current version: 3.10.0** — verified by `npm run verify:release`.

## Requirements

- Node **22+** (see `.nvmrc`)
- npm (lockfile committed — use `npm ci`)

## Run it

```bash
npm ci
npm run dev          # http://localhost:3000 (override with PORT=…)
```

The SPA needs no environment variables: it talks to its own origin at `/v1`.
For the Worker locally, copy `.env.example` to `.env` and fill the values you
have (see below).

## Verify it

```bash
npm run type         # tsc, strict
npm run lint         # oxlint
npm run test:unit    # node:test, no network
npm run build        # production bundle in dist/
npm run verify:release  # version identity is identical across the app
```

`npm run ci` runs the first four in order — the same gates
`.github/workflows/ci.yml` runs on every push and pull request.

## Layout

| Path | What lives there |
|---|---|
| `src/app` | application shell, page rendering (chat / skills / settings / legal) |
| `src/components` | UI (`base/` + CSS Modules, `ui/` + Tailwind, `markdown/`, …) |
| `src/services` | chat store, engine, providers, memory, integrations, routing (`nav.ts`) |
| `src/i18n` | `en.ts` — all UI strings |
| `worker/src` | Cloudflare Worker: `/v1` proxy (three live models on ModelScope), auth (Firebase or per-IP guest), 10M-token daily limit (D1, resets 00:00 UTC), flags |
| `migrations/` | D1 schema (`npm run db:migrate`, `npm run db:migrate:remote`) |
| `public/` | static files copied as-is (`_headers`, `manifest.webmanifest`) |
| `scripts/` | live test suites (`test-*`), mocks, deploy and release-integrity utilities |

## URL routes

| Path | Page |
|---|---|
| `/` | main chat (new conversation) |
| `/chat/:id` | a specific conversation |
| `/settings` | general settings |
| `/settings/:section` | general / account / personality / prompts / providers / appearance / memory / usage / data |
| `/skills` | skills center (Gemo skills + Bank) |
| `/skills/:id` | skill details |
| `/projects/:id` | a project conversation |
| `/help`, `/terms`, `/privacy` | help and legal pages |
| anything else | 404 page |

The Worker serves the SPA shell for every client-side route, so opening or
refreshing any of these URLs directly works.

## Configuration

All secrets are Worker-side. The full list, with placeholders, is in
`.env.example`. In production use Worker secrets:

```bash
# The single live provider (ModelScope: DeepSeek-V4.1-Flash-1017 / Qwen3.8-27B / Qwen4-35B-A3B)
npx wrangler secret put GEMO_API_KEY
# Firebase web key — served to the SPA at runtime via GET /v1/firebase-config
npx wrangler secret put FIREBASE_API_KEY
npx wrangler secret put BROWSER_RUN_API_TOKEN
npx wrangler secret put ADMIN_TOKEN
```

Usage is cloud-backed, Google-AI-Studio-style: every user gets **10 million
tokens per day** (prompt + completion, counted in D1 `usage_daily`), refreshing
at 00:00 UTC. The Usage page (Antigravity-style design) shows the plan card,
the daily-limit ring with a live countdown, and honest local statistics.

Never commit a key, and never put one in the SPA.

### Guest identity (no account needed)

When `FIREBASE_API_KEY` is not set the Worker runs in guest mode. Each device
asks once for a signed credential (`POST /v1/guest-credential`, HMAC, no device
data) and sends it back as `X-Gemo-Device`; that credential is the guest's
identity for the daily limit and the rate limits. Issuing credentials is
rate-limited per network, and a device without a valid credential falls back to
a per-network identity — the User-Agent no longer takes part, so it cannot mint
fresh identities. `GUEST_CREDENTIAL_SECRET` is optional: without it the signing
key is derived from `GEMO_API_KEY` with HKDF.

### Server feature flags

`memory`, `skills`, `web_search` and `auto_compact` can be bounded from the
server (kill switch, country/user targeting, percentage rollout). The app reads
`GET /v1/flags` in the background and treats the server value as an upper bound;
a flag that was never configured leaves the feature to the local settings.

```bash
GEMO_WORKER_URL=https://<worker-host> ADMIN_TOKEN=<secret> node scripts/flags.mjs list
# turn web search off for everyone:
... node scripts/flags.mjs set web_search --default false --value false --rollout 100
```

## Deploy

```bash
npm run build
npx wrangler deploy          # serves dist/ as static assets + worker/src/index.ts
npm run db:migrate:remote    # only needed on a fresh D1 database
```

`/healthz` and `/version` are unauthenticated and are the fastest way to confirm
a deployment is live. `npm run deploy` builds, applies the D1 migration and
deploys with the `GEMO_VERSION` var in one step.

## Documentation

- `CHANGELOG.md` — release history.
- `CONTRIBUTING.md` — how to add a tool, a translation key or a Worker route.
- `SECURITY.md` — how to report a vulnerability and where secrets live.

## Licence

MIT — see `LICENSE`.
