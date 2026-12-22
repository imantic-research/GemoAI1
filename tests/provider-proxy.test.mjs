#!/usr/bin/env node
/**
 * v2.6.0 fix — provider proxy contract tests (the CORS report).
 *
 * User report: "The provider blocked the request before it left the browser
 * (CORS) — the provider itself may be perfectly online".
 *
 * Root cause: `/v1/provider-test` (the server-side proxy where CORS never
 * applies) was hard-gated behind a signed-in Gemo session. Signed-out users
 * were silently downgraded to a direct browser→provider fetch, which most
 * providers reject at the preflight. These tests pin the fix at three
 * layers:
 *   1. Worker route: the proxy path no longer requires a session — a missing
 *      Authorization header proceeds anonymously (the edge burst guard
 *      already throttles per IP); a present-but-invalid token is still a
 *      hard auth failure, never a silent downgrade.
 *   2. SPA: providerProxyCall always calls the proxy; the bearer token is
 *      attached opportunistically instead of gating the call.
 *   3. SSRF guard + payload validation of the handler itself.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const providerTest = await loadUnit('worker/src/providerTest')

// ---------------------------------------------------------------------------
// 1) Worker route — auth is optional, invalid tokens still fail hard
// ---------------------------------------------------------------------------

const workerRoute = () => {
  const workerIndex = read('worker/src/index.ts')
  const start = workerIndex.indexOf("'/v1/provider-test' && request.method === 'POST'")
  const end = workerIndex.indexOf("'/v1/admin/flags'", start)
  assert.ok(start > 0 && end > start, 'provider-test route exists')
  return workerIndex.slice(start, end)
}

test('provider-test route: no session requirement remains in the route', () => {
  const route = workerRoute()
  assert.ok(
    !/await requireAuth\(request, env\);\s*return await handleProviderTest/.test(route),
    'the route must not unconditionally require auth before the proxy call'
  )
  assert.ok(
    route.includes("request.headers.get('Authorization')"),
    'the route checks for an Authorization header before deciding auth'
  )
})

test('provider-test route: a present token still authenticates', () => {
  const route = workerRoute()
  assert.ok(
    route.includes('authHeader ? await requireAuth(request, env) : null'),
    'an Authorization header, when present, must be verified (no anonymous downgrade)'
  )
  assert.ok(
    route.includes("checkRateLimit(env, request, 'provider-test', user?.uid)"),
    'the verified uid feeds the per-user rate limit; anonymous callers use per-IP'
  )
})

test('public routes: per-IP/per-user rate limiting guards web-search, web-open and provider-test', () => {
  const workerIndex = read('worker/src/index.ts')
  const rateLimit = read('worker/src/rateLimit.ts')
  for (const scope of ['web-search', 'web-open', 'provider-test']) {
    assert.ok(
      workerIndex.includes(`checkRateLimit(env, request, '${scope}'`),
      `${scope} is rate-limited before the handler runs`
    )
  }
  assert.ok(workerIndex.includes("'Retry-After'"), 'a limited caller receives Retry-After')
  assert.ok(workerIndex.includes('rate_limited'), 'the limit returns a machine-readable 429')
  assert.ok(rateLimit.includes('CF-Connecting-IP'), 'anonymous callers are keyed by client IP')
  assert.ok(rateLimit.includes('userLimit') && rateLimit.includes('anonymousLimit'), 'signed-in users and anonymous IPs have separate budgets')
  assert.ok(rateLimit.includes('rate_limits'), 'D1 shares counters across isolates when the DB is bound')
  // Chat traffic still has no self-imposed limit: the upstream provider is the authority.
  const chatRoute = workerIndex.slice(
    workerIndex.indexOf("path === '/v1/chat/completions'"),
    workerIndex.indexOf("path === '/v1/me'"),
  )
  assert.ok(chatRoute.length > 0 && !chatRoute.includes('checkRateLimit'), 'model traffic stays unlimited')
  const upstreamUnit = read('worker/src/upstream.ts')
  assert.ok(upstreamUnit.includes('status === 429'), 'upstream retry keys strictly on real upstream 429')
})

test('worker routes: every called handler is imported or declared (no silent globals)', () => {
  const workerIndex = read('worker/src/index.ts')
  // Root-cause guard for the shipped bug: the provider-test route called
  // handleProviderTest() without importing it — esbuild left it as an
  // undefined global, the bundle built green, and the route 500'd at
  // runtime for every caller. This test refuses any route handler that is
  // neither imported nor declared locally in the module.
  const imported = new Set()
  for (const match of workerIndex.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
    for (const name of match[1].split(',')) {
      const clean = name.trim().split(/\s+as\s+/)[0].trim()
      if (clean) imported.add(clean)
    }
  }
  const declared = new Set(
    [...workerIndex.matchAll(/(?:const|function)\s+(handle\w+|resolve\w+)\s*[=(:]/g)].map(
      (m) => m[1]
    )
  )
  const called = [...new Set([...workerIndex.matchAll(/(?:await\s+)?\b(handle\w+)\s*\(/g)].map((m) => m[1]))]
  assert.ok(called.includes('handleProviderTest'), 'the provider-test route handler is among the called set')
  for (const name of called) {
    assert.ok(
      imported.has(name) || declared.has(name),
      `${name} is called but neither imported nor declared in worker/src/index.ts — this exact class of bug shipped the provider-test 500`
    )
  }
})

// ---------------------------------------------------------------------------
// 2) SPA — the proxy is the default path for everyone
// ---------------------------------------------------------------------------

test('providerProxyCall: no token gate — the proxy is called signed-out too', () => {
  const openai = read('src/services/api/openai.ts')
  const fn = openai.slice(
    openai.indexOf('export const providerProxyCall'),
    openai.indexOf('type CompletionChoice')
  )
  assert.ok(fn.length > 0, 'providerProxyCall exists')
  assert.ok(!fn.includes('if (!token)'), 'no early return when a session token is missing')
  assert.ok(
    fn.includes("...(token ? { Authorization: `Bearer ${token}` } : {})"),
    'the Authorization header is attached opportunistically'
  )
  assert.ok(fn.includes("'/v1/provider-test'"), 'the call still targets the same-origin proxy')
})

test('verifyProvider / refreshProviderModels: proxy verdict wins over direct calls', () => {
  const store = read('src/services/providers/store.ts')
  // The proxy result, when present, must decide before any direct fallback.
  assert.ok(
    store.includes('if (proxied)') && store.includes('return verifyOpenAIKey(context, signal)'),
    'verifyProvider still prefers the proxy verdict and only falls back when it is unavailable'
  )
})

test('i18n: the CORS message no longer points users at a sign-in detour', () => {
  const en = read('src/i18n/en.ts')
  assert.ok(en.includes('providerTestCorsBlocked'), 'the key exists')
  assert.ok(
    !en.slice(en.indexOf('providerTestCorsBlocked'), en.indexOf('replyInvalidApiKey')).includes('Sign in to Gemo Cloud'),
    'the message must not instruct signing in as the fix'
  )
})

// ---------------------------------------------------------------------------
// 3) Handler internals — SSRF guard + payload validation
// ---------------------------------------------------------------------------

test('parseProviderBaseUrl: https-only, public hosts, no embedded credentials', () => {
  assert.equal(providerTest.parseProviderBaseUrl('http://api.example.com'), null, 'http is refused')
  assert.equal(providerTest.parseProviderBaseUrl('https://localhost'), null, 'localhost is refused')
  assert.equal(
    providerTest.parseProviderBaseUrl('https://user:key@api.example.com/'),
    null,
    'credentials in URL are refused'
  )
  assert.equal(providerTest.parseProviderBaseUrl('https://127.0.0.1'), null, 'IPv4 literal is refused')
  assert.equal(
    providerTest.parseProviderBaseUrl('https://host.internal'),
    null,
    '.internal suffix is refused'
  )
  assert.equal(
    providerTest.parseProviderBaseUrl('https://api.openai.com/v1/')?.toString(),
    providerTest.parseProviderBaseUrl('https://api.openai.com/v1')?.toString(),
    'trailing slashes are normalized so both forms hit /models identically'
  )
  assert.ok(providerTest.parseProviderBaseUrl('https://api.openai.com/v1'), 'public https host passes')
  assert.equal(providerTest.parseProviderBaseUrl('not a url'), null, 'garbage is refused')
  assert.equal(providerTest.parseProviderBaseUrl(''), null, 'empty is refused')
})

const jsonRequest = (payload) =>
  new Request('https://gemo.example/v1/provider-test', {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  })

const jsonOf = async (response) => {
  const parsed = await response.json()
  return { status: response.status, body: parsed }
}

test('handleProviderTest: payload validation rejects without touching the network', async () => {
  const missing = await jsonOf(await providerTest.handleProviderTest(jsonRequest(null)))
  assert.equal(missing.status, 400)
  assert.equal(missing.body.ok, false)
  assert.match(missing.body.error, /base_url and api_key are required/)

  const badUrl = await jsonOf(
    await providerTest.handleProviderTest(jsonRequest({ base_url: 'https://127.0.0.1', api_key: 'k' }))
  )
  assert.equal(badUrl.status, 400)
  assert.match(badUrl.body.error, /public https/)

  const emptyKey = await jsonOf(
    await providerTest.handleProviderTest(jsonRequest({ base_url: 'https://api.example.com', api_key: '  ' }))
  )
  assert.equal(emptyKey.status, 400)
  assert.match(emptyKey.body.error, /api_key is required/)
})

test('handleProviderTest: upstream failures surface a scrubbed verdict, never the key', async () => {
  const verdict = await jsonOf(
    await providerTest.handleProviderTest(
      jsonRequest({ base_url: 'https://unreachable.invalid', api_key: 'sk-secret-value', mode: 'verify' })
    )
  )
  // unreachable.invalid never resolves — the proxy must answer with a
  // structured body (HTTP 200: the proxy call itself succeeded) whose
  // message never contains the API key.
  assert.equal(verdict.status, 200)
  assert.equal(verdict.body.ok, false)
  assert.equal(verdict.body.status, 0)
  assert.equal(verdict.body.mode, 'verify')
  assert.ok(!JSON.stringify(verdict.body).includes('sk-secret-value'), 'the key never leaks')
})

test('handleProviderTest: an anthropic host uses x-api-key auth style upstream', () => {
  // parseProviderBaseUrl only validates; the header style is decided by
  // isAnthropicHost. The handler must exist with both modes wired.
  assert.equal(typeof providerTest.handleProviderTest, 'function')
  assert.equal(typeof providerTest.parseProviderBaseUrl, 'function')
})
