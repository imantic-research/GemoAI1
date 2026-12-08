# Gemo

Gemo is an AI chat and agent workspace: a React single-page app served from the
same origin as a Cloudflare Worker that proxies chat, images and integrations
behind one authenticated `/v1` API.

## Requirements

- Node **20+** (see `.nvmrc`)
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
```

`npm run ci` runs all four in order — the same gates `.github/workflows/ci.yml`
runs on every push and pull request.

## Layout

| Path | What lives there |
|---|---|
| `src/app` | application shell, routing between Chat and Skills Center |
| `src/components` | UI (`base/` + CSS Modules, `ui/` + Tailwind, `agent/`, `markdown/`) |
| `src/services` | chat store, agent engine, providers, memory, integrations, preview |
| `src/i18n` | `en.ts` / `zh.ts` — both must stay key-for-key identical |
| `worker/src` | Cloudflare Worker: `/v1` proxy, auth, quota, flags, Composio, Browser Run |
| `migrations/` | D1 schema (`npm run db:migrate`, `npm run db:migrate:remote`) |
| `public/` | static files copied as-is (`_headers`, `manifest.webmanifest`) |
| `scripts/` | live test suites (`test-*`), mocks and deploy utilities |

## Configuration

All secrets are Worker-side. The full list, with placeholders, is in
`.env.example`. In production use Worker secrets:

```bash
npx wrangler secret put MIMO_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put COMPOSIO_API_KEY
npx wrangler secret put BROWSER_RUN_API_TOKEN
npx wrangler secret put ADMIN_TOKEN
```

Never commit a key, and never put one in the SPA.

## Deploy

```bash
npm run build
npx wrangler deploy          # serves dist/ as static assets + worker/src/index.ts
npm run db:migrate:remote    # only needed on a fresh D1 database
```

`/healthz` and `/version` are unauthenticated and are the fastest way to confirm
a deployment is live.

## Documentation

- `CHANGELOG.md` — release history.
- `docs/releases/` — the full per-version notes.
- `CONTRIBUTING.md` — how to add a tool, a translation key or a Worker route.
- `SECURITY.md` — how to report a vulnerability and where secrets live.

## Licence

MIT — see `LICENSE`.
