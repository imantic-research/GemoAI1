# Gemo AI

Gemo AI is a chat-first AI app: a React single-page app served from the same
origin as a Cloudflare Worker that proxies chat, vision input and integrations behind
one authenticated `/v1` API. Every page has a real URL (`/chat/:id`,
`/settings/providers`, `/skills/…`), so Back/Forward, refresh and sharing
links all behave like a normal website.

**Current version: 2.10.0** — verified by `npm run verify:release`.

## Requirements

- Node **22+** (see `.nvmrc`)
- npm (lockfile committed — use `npm ci`)

## Run it

```bash
npm ci
npm run dev          # http://localhost:8090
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
npm run verify:release  # version 0.7.3 consistency across the app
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
| `worker/src` | Cloudflare Worker: `/v1` proxy (two channels: Gemo-2.7 + the Jarvis GPT-6 Responses channel), auth, usage window (5h/day, D1), flags, BYOK responses relay |
| `migrations/` | D1 schema (`npm run db:migrate`, `npm run db:migrate:remote`) |
| `public/` | static files copied as-is (`_headers`, `manifest.webmanifest`) |
| `scripts/` | live test suites (`test-*`), mocks, deploy and release-integrity utilities |

## URL routes (v0.7.0)

| Path | Page |
|---|---|
| `/` | main chat (new conversation) |
| `/chat/:id` | a specific conversation |
| `/settings` | general settings |
| `/settings/:section` | providers / appearance / account / usage / memory / data |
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
# The original channel (v2.9 — Gemo-2.7 = deepseek-v4.1-flash-1017)
npx wrangler secret put GEMO_API_KEY
# v2.10 — the Jarvis channel (GPT-6.1 Sol / GPT-6 Astra / GPT-6.3 Astra via
# the Responses API at https://jarvisai.to/v1, translated by the Worker)
npx wrangler secret put JARVIS_API_KEY
# Firebase web key — served to the SPA at runtime via GET /v1/firebase-config
npx wrangler secret put FIREBASE_API_KEY
npx wrangler secret put BROWSER_RUN_API_TOKEN
npx wrangler secret put ADMIN_TOKEN
```

There are no daily token limits any more: usage is shown as an honest 5-hour
daily window (`usage_windows` in D1) that drains with real generation time and
resets at 00:00 UTC — display only, nothing is ever blocked.

Never commit a key, and never put one in the SPA.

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
