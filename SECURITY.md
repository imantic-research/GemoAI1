# Security policy

## Reporting a vulnerability

Please do **not** open a public issue for a security problem. Report it privately
to the maintainers of `imantic-research/Gemo-Chat` (repository → Security →
"Report a vulnerability"), and include:

- the affected route, component or file,
- steps to reproduce,
- what an attacker gains,
- the version (`manifest` meta tag or `/version` on the Worker).

We aim to acknowledge a report within 3 business days.

## Where secrets live

| Secret | Location | Never |
|---|---|---|
| `GEMO_API_KEY` (the single provider key, v2.9), `BROWSER_RUN_API_TOKEN`, `ADMIN_TOKEN` | Cloudflare Worker secrets (`wrangler secret put`) | in `wrangler.jsonc`, in the repo, in the SPA |
| `FIREBASE_API_KEY` | Worker secret; served to the SPA at runtime via `GET /v1/firebase-config` (v2.9 — never committed; the public GitHub secret-scanning alert was purged from git history) | in any file in the repo, in the SPA bundle |
| `FIREBASE_PROJECT_ID`, `GEMO_BASE_URL` | Worker `vars` (public identifiers by design) | — |
| User provider API keys | the user's own browser storage | on the server |

## Known trust boundaries

- The SPA is served from the same origin as `/v1`, so cross-origin calls are not
  needed; `ALLOWED_ORIGINS` exists only for split deployments.
- `/v1/*` is authenticated with a Firebase ID token, quota-limited per user and
  rate-limited per identity.
- Tool output that comes from the web or from uploaded files is untrusted data.
  See `src/services/agent/webUrlGuard.ts` for the URL guard and the agent prompt
  contract for how untrusted content is labelled.
