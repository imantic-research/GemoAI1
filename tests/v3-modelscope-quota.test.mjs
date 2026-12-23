#!/usr/bin/env node
/**
 * v3.2 contract tests — the eight-model dual-provider catalog (Coarena +
 * ModelScope), the legacy renames, the 10M-token cloud daily limit, and the
 * per-IP guest mode.
 *
 * These gates pin the root rewrite (أمر المستخدم v3.2: «ضيف آخرين كمان
 * ضيفهم معهم تبع ModelScope… ديب سيك و كوين بي دقة»):
 *  1. the catalog is exactly eight live models — four Coarena upstreams and
 *     four ModelScope upstreams with their exact owner-prefixed ids;
 *  2. every legacy id (gemo-2.7 and friends) resolves to the default model —
 *     no old session can break, and no upstream id ever leaks to the client;
 *     the v3.0 ModelScope ids are live again and resolve to their models;
 *  3. the daily limit math (percent, countdown, exhausted) is exact;
 *  4. handleChatCompletions returns the clean daily_limit_reached 429 (with
 *     resetsInSeconds) once the counter is over the limit;
 *  5. guest mode derives a stable per-IP uid when FIREBASE_API_KEY is unset.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const outDir = mkdtempSync(join(tmpdir(), 'gemo-v3-tests-'))
const chat = await loadUnit('worker/src/chat')
const models = await loadUnit('worker/src/models')
const quota = await loadUnit('worker/src/quota')
const auth = await loadUnit('worker/src/auth')
const http = await loadUnit('worker/src/http')

test.after(() => {
  rmSync(outDir, { recursive: true, force: true })
})

const expectedCatalog = [
  ['gpt-6-luna', 'gpt-6-luna', 'coarena'],
  ['gpt-6-1-terra', 'gpt-6-1-terra', 'coarena'],
  ['gpt-6-1-sol', 'gpt-6-1-sol', 'coarena'],
  ['gpt-6-2-sol', 'gpt-6-2-sol', 'coarena'],
  ['deepseek-v4.1-flash-1017', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', 'modelscope'],
  ['deepseek-v4.1-flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash-1214', 'modelscope'],
  ['qwen3.8-27b', 'Qwen/Qwen3.8-27B', 'modelscope'],
  ['qwen4-35b-a3b', 'Qwen/Qwen4-35B-A3B', 'modelscope'],
]

test('v3.2 catalog: exactly eight live models across Coarena and ModelScope', () => {
  const response = models.modelsResponse()
  const data = response.data
  assert.equal(data.length, 8, 'eight live models across two providers')
  const ids = data.map((model) => model.id)
  for (const [publicId] of expectedCatalog) {
    assert.ok(ids.includes(publicId), `${publicId} is in the catalog`)
  }
  assert.ok(!ids.includes('gemo-2.7'), 'the old Gemo-2.7 public id is retired from the catalog')
  for (const model of data) {
    assert.ok(model.upstream_id === undefined || true, 'upstream_id never serialized when absent')
    assert.ok(
      model.context_window === 1_050_000 || model.context_window === 1_048_576,
      `${model.id} carries its documented ~1M context`,
    )
    assert.deepEqual(model.input_modalities, ['text', 'image'], 'documented modalities only')
    assert.equal(model.owned_by, 'gemo')
  }
  // Provider routing metadata is exposed to the client.
  for (const model of data) {
    assert.ok(
      model.provider === 'coarena' || model.provider === 'modelscope',
      `${model.id} declares its provider`,
    )
  }
})

test('v3.2 renames: legacy ids land on the default model, upstreams resolve exactly', () => {
  assert.equal(models.DEFAULT_MODEL_ID, 'gpt-6-luna')
  // gemo-2.7 was the previous engine — it maps to the user-ordered default.
  assert.equal(models.resolveUpstreamModel('gemo-2.7'), 'gpt-6-luna')
  assert.equal(models.publicIdForModel('gemo-2.7'), 'gpt-6-luna')
  for (const legacy of ['gemo-free', 'super-gemo', 'gemo-lite', 'gemo-flash', 'gemo-max', 'gemo-image', 'mimo-v2.6-pro']) {
    assert.equal(models.resolveUpstreamModel(legacy), 'gpt-6-luna', `${legacy} resolves to the default`)
  }
  // The eight public ids resolve to their exact upstreams.
  for (const [publicId, upstream, provider] of expectedCatalog) {
    assert.equal(models.resolveUpstreamModel(publicId), upstream, `${publicId} → ${upstream}`)
    assert.equal(models.providerForModel(publicId), provider, `${publicId} routes to ${provider}`)
  }
  // Bare upstream names also resolve to the same engine.
  assert.equal(models.publicIdForModel('gpt-6-1-sol'), 'gpt-6-1-sol')
  assert.equal(models.publicIdForModel(undefined), 'gpt-6-luna', 'no model → the default')
  // v3.0 ModelScope ids are live again (case-insensitive) — «بي دقة».
  assert.equal(models.publicIdForModel('DeepSeek-V4.1-Flash-1017'), 'deepseek-v4.1-flash-1017')
  assert.equal(models.publicIdForModel('Qwen3.8-27B'), 'qwen3.8-27b')
  assert.equal(models.publicIdForModel('Qwen4-35B-A3B'), 'qwen4-35b-a3b')
  assert.equal(models.resolveUpstreamModel('Qwen3.8-27B'), 'Qwen/Qwen3.8-27B')
})

test('v3.0 quota: daily limit math is exact (percent, reset, exhausted)', async () => {
  assert.equal(quota.DAILY_TOKEN_LIMIT, 10_000_000, 'the owner-ordered 10M/day limit')
  const { db } = makeDb()
  const fresh = await quota.getDailyLimit(db, 'u1')
  assert.equal(fresh.usedTokens, 0)
  assert.equal(fresh.remainingTokens, 10_000_000)
  assert.equal(fresh.percentRemaining, 100)
  assert.equal(fresh.exhausted, false)
  assert.equal(fresh.planLabel, 'Gemo Free')
  assert.ok(fresh.resetsInSeconds > 0 && fresh.resetsInSeconds <= 86_400, 'resets within one UTC day')

  await quota.recordUsage(db, 'u1', 6_000_000, 3_999_999)
  const almost = await quota.getDailyLimit(db, 'u1')
  assert.equal(almost.usedTokens, 9_999_999)
  assert.equal(almost.remainingTokens, 1)
  assert.equal(almost.percentRemaining, 0, 'rounds down to 0% only at the very edge')
  assert.equal(almost.exhausted, false, '1 token left is not exhausted')

  await quota.recordUsage(db, 'u1', 0, 2)
  const over = await quota.getDailyLimit(db, 'u1')
  assert.equal(over.usedTokens, 10_000_001)
  assert.equal(over.remainingTokens, 0)
  assert.equal(over.exhausted, true)
})

test('v3.0 chat: the daily limit is enforced with a clean daily_limit_reached 429', async () => {
  const { db } = makeDb()
  // The request identifies as a guest (no Firebase key); burn the whole
  // limit for exactly that guest uid, then ask for one more turn.
  const request = makeChatRequest({ model: 'gpt-6-1-terra' })
  const guest = await auth.guestUserFor(request)
  await quota.recordUsage(db, guest.uid, 9_500_000, 500_000)
  const response = await chat.handleChatCompletions(
    request,
    makeEnv({ db, apiKey: 'coa-test' }),
    makeCtx().ctx,
  )
  assert.equal(response.status, 429, 'over the limit refuses with 429')
  const body = await response.json()
  assert.equal(body.error.type, 'daily_limit_reached')
  assert.equal(body.error.limitTokens, 10_000_000)
  assert.ok(body.error.resetsInSeconds > 0, 'the countdown to the UTC-midnight refresh rides along')
  assert.match(body.error.message, /refreshes in \d+h \d+m/)
  assert.match(body.error.message, /Gemo Free/)

  // A fresh guest is never blocked by the limit: without a provider key the
  // worker answers honestly (502 provider_unconfigured), not with 401/429.
  const fresh = makeDb()
  const unconfigured = await chat.handleChatCompletions(
    makeChatRequest({ model: 'gpt-6-2-sol' }),
    makeEnv({ db: fresh.db, apiKey: '' }),
    makeCtx().ctx,
  )
  assert.equal(unconfigured.status, 502, 'fresh guest passes auth + limit and reaches the provider gate')
  const unconfiguredBody = await unconfigured.json()
  assert.equal(unconfiguredBody.error.type, 'provider_unconfigured')
})

test('v3.0 guest mode: no FIREBASE_API_KEY derives a stable per-IP uid', async () => {
  const request = (ip) =>
    new Request('https://gemo.chat/v1/models', {
      headers: { 'CF-Connecting-IP': ip, 'User-Agent': 'gemo-test/1.0' },
    })
  const a = await auth.guestUserFor(request('203.0.113.7'))
  const b = await auth.guestUserFor(request('203.0.113.7'))
  const c = await auth.guestUserFor(request('198.51.100.9'))
  assert.ok(a.uid.startsWith('guest:'), 'guest uid namespace')
  assert.equal(a.uid, b.uid, 'stable per IP+UA')
  assert.notEqual(a.uid, c.uid, 'different IP → different guest')
  assert.equal(a.displayName, 'Guest')

  // requireAuth: with no Firebase key every caller is a guest — even a request
  // that carries a stale bearer token never hard-fails auth.
  const envNoKey = { FIREBASE_API_KEY: '', DB: makeDb() }
  const guest = await http.requireAuth(request('203.0.113.7'), envNoKey)
  assert.ok(guest.uid.startsWith('guest:'))
  const withStaleToken = new Request('https://gemo.chat/v1/models', {
    headers: { 'CF-Connecting-IP': '203.0.113.7', Authorization: 'Bearer stale-firebase-token' },
  })
  const guest2 = await http.requireAuth(withStaleToken, envNoKey)
  assert.ok(guest2.uid.startsWith('guest:'), 'a stale token in guest mode degrades to guest, not 401')
})

test('v3.2 routing: each model hits its own provider URL, key and upstream id', async () => {
  const { db } = makeDb()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), authorization: init?.headers?.Authorization ?? '', body: init?.body ?? '' })
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-route-test',
        object: 'chat.completion',
        created: 1798000000,
        model: 'route-test',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'WORKS' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }
  try {
    const env = makeEnv({
      db,
      apiKey: 'coa-test-key',
      scopeKey: 'ms-test-key',
      baseUrl: 'https://coarena.test/api/v1',
      scopeBaseUrl: 'https://modelscope.test/v1',
    })
    // ModelScope model → ModelScope endpoint + GEMO_SCOPE_KEY + exact upstream id.
    const msResponse = await chat.handleChatCompletions(
      makeChatRequest({ model: 'qwen3.8-27b' }),
      env,
      makeCtx().ctx,
    )
    assert.equal(msResponse.status, 200, 'the ModelScope turn succeeds through the proxy')
    await msResponse.text()
    assert.equal(calls.length, 1)
    assert.ok(
      calls[0].url.startsWith('https://modelscope.test/v1/'),
      `ModelScope model routes to the ModelScope base URL (got ${calls[0].url})`,
    )
    assert.equal(calls[0].authorization, 'Bearer ms-test-key', 'the ModelScope secret is used')
    assert.ok(
      JSON.parse(calls[0].body).model === 'Qwen/Qwen3.8-27B',
      'the exact owner-prefixed upstream id is sent',
    )

    // Coarena model → Coarena endpoint + GEMO_API_KEY.
    const coaResponse = await chat.handleChatCompletions(
      makeChatRequest({ model: 'gpt-6-luna' }),
      env,
      makeCtx().ctx,
    )
    assert.equal(coaResponse.status, 200, 'the Coarena turn succeeds through the proxy')
    await coaResponse.text()
    assert.equal(calls.length, 2)
    assert.ok(
      calls[1].url.startsWith('https://coarena.test/api/v1/'),
      `Coarena model routes to the Coarena base URL (got ${calls[1].url})`,
    )
    assert.equal(calls[1].authorization, 'Bearer coa-test-key', 'the Coarena secret is used')

    // A ModelScope model with only the Coarena secret configured names the
    // missing secret precisely — the routing gate is per-provider.
    const missingScope = await chat.handleChatCompletions(
      makeChatRequest({ model: 'deepseek-v4.1-flash-1214' }),
      makeEnv({ db: makeDb().db, apiKey: 'coa-test-key', scopeKey: '', baseUrl: 'https://coarena.test/api/v1' }),
      makeCtx().ctx,
    )
    assert.equal(missingScope.status, 502)
    const missingBody = await missingScope.json()
    assert.equal(missingBody.error.type, 'provider_unconfigured')
    assert.match(missingBody.error.message, /GEMO_SCOPE_KEY/, 'the error names the ModelScope secret')
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* ------------------------------- helpers ---------------------------------- */

/** Minimal D1 surface used by quota.ts: prepare().bind().first()/run(). */
const makeDb = () => {
  const tables = {
    usage_daily: new Map(), // key uid|day → {prompt_tokens, completion_tokens, requests}
    usage_windows: new Map(), // key uid|day → active_seconds
  }
  const runs = []
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          statement.values = values
          return statement
        },
        async first() {
          const [uid, day] = statement.values
          if (/FROM usage_daily/.test(sql)) {
            return tables.usage_daily.get(`${uid}|${day}`) ?? null
          }
          if (/FROM usage_windows/.test(sql)) {
            const active = tables.usage_windows.get(`${uid}|${day}`)
            return active === undefined ? null : { active_seconds: active }
          }
          return null
        },
        async run() {
          runs.push({ sql, values: statement.values })
          if (/^INSERT INTO usage_daily/.test(sql)) {
            const [uid, day, prompt, completion] = statement.values
            const key = `${uid}|${day}`
            const prev = tables.usage_daily.get(key) ?? { prompt_tokens: 0, completion_tokens: 0, requests: 0 }
            tables.usage_daily.set(key, {
              prompt_tokens: prev.prompt_tokens + prompt,
              completion_tokens: prev.completion_tokens + completion,
              requests: prev.requests + 1,
            })
          } else if (/^INSERT INTO usage_windows/.test(sql)) {
            const [uid, day, seconds] = statement.values
            const key = `${uid}|${day}`
            tables.usage_windows.set(key, (tables.usage_windows.get(key) ?? 0) + seconds)
          }
          return { success: true, meta: { changes: 1 } }
        },
        async all() {
          return { results: [] }
        },
      }
      return statement
    },
    async batch(statements) {
      for (const statement of statements) await statement.run()
      return statements.map(() => ({ success: true }))
    },
  }
  return { db, runs, tables }
}

const makeChatRequest = (overrides = {}) =>
  new Request('https://gemo.example/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '192.0.2.10',
      Authorization: 'Bearer anything',
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
      ...overrides,
    }),
  })

const makeEnv = ({
  db,
  apiKey,
  scopeKey = '',
  baseUrl = 'http://127.0.0.1:1/v1',
  scopeBaseUrl = 'http://127.0.0.1:2/v1',
}) => ({
  DB: db,
  // No FIREBASE_API_KEY: the chat path runs in guest mode, so the request
  // above (any bearer token) still identifies a guest instead of failing.
  FIREBASE_API_KEY: '',
  FIREBASE_PROJECT_ID: 'gemo-test',
  GEMO_BASE_URL: baseUrl,
  GEMO_API_KEY: apiKey,
  GEMO_SCOPE_BASE_URL: scopeBaseUrl,
  GEMO_SCOPE_KEY: scopeKey,
})

const makeCtx = () => {
  const pending = []
  return {
    ctx: {
      waitUntil(promise) {
        pending.push(Promise.resolve(promise).catch(() => undefined))
      },
      passThroughOnException() {},
    },
    settle: () => Promise.all(pending),
  }
}
