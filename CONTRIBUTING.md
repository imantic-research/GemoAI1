# Contributing

## Commit identity

Commits made with AI assistance must be signed with **one unified, documented
git identity** — a real name or a fixed, documented alias — and never with
random or per-tool identities. This repository's identity is:

```
imantic-research <dev@imanticresearch.com>
```

Configure it before committing:

```bash
git config user.name "imantic-research"
git config user.email "dev@imanticresearch.com"
```

Historical commits signed as "Z User", "Gemo Round Bot", "Codebuff",
"Freebuff" and similar throwaway identities are considered a defect of the
period that produced them; do not add more. Commit messages: English, one
imperative verb first (remove / fix / docs / refactor), no tool signatures,
no "Co-Authored-By", no non-ASCII content.

## Before you open a pull request

```bash
npm ci
npm run ci     # type → lint → unit tests → build
```

A pull request that does not pass `npm run ci` will fail the same check in
GitHub Actions.

## Ground rules

- **Do not break what exists.** Prefer a surgical change over a rewrite.
- **TypeScript is strict** with `noUnusedLocals` and `noUnusedParameters`. There
  are no suppressions in the codebase except `eslint-disable` lines that carry a
  reason; do not add new ones.
- **Comments explain why**, not what. Match the surrounding language (the
  codebase mixes English, Chinese and Arabic in historical notes — new comments
  should be English).
- **No secrets in the repository.** Worker secrets only (see `SECURITY.md`).

## Adding a translation key

`src/i18n/en.ts` and `src/i18n/zh.ts` must stay key-for-key identical (1,565 keys
today, zero drift). Add the key to both files in the same block, then:

```bash
npm run type
```

## Adding an agent tool

1. Declare the tool (schema + description + failure behaviour) in
   `src/services/agent/tools.ts`.
2. Implement it in `src/services/agent/toolExecutors.ts` and register it.
3. Add the permission class in `src/services/agent/permissions.ts` if the tool
   writes or reaches the network.
4. Verify untrusted input paths: any URL must pass
   `src/services/agent/webUrlGuard.ts`; any file path must resolve inside the
   session workspace.

## Adding a Worker route

- Route handling lives in `worker/src/index.ts`; pure helpers live beside it
  (`cors.ts`, `rateLimit.ts`, `quota.ts`, `flags.ts`, …) so they stay unit
  testable.
- Authenticate with `requireAuth`, apply quota/rate limits, and never echo an
  upstream error body verbatim.
- Every response goes through `finalizeResponse` — it adds CORS, the hardening
  headers, `X-Request-Id` and the access log line.
- New tables go in `migrations/` as a new numbered file; never edit an applied
  migration.

## Unit tests

`tests/` runs with `node --test`. Pure modules are compiled with the project
TypeScript compiler by `tests/unit-build.mjs` and imported from `/tmp`, so tests
exercise the real source rather than a copy. Add a case for every new pure
function that carries a decision (limits, guards, parsing).
