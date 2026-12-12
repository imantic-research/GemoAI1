#!/usr/bin/env node
/**
 * Gemo v2.2.0-update (R4) — اختبارات Regression لجذر «Network Error» بعد
 * الـrate limit.
 *
 * القصة التي كانت تكسر المستخدم: مزود يعمل → 429 → تبديل أعمى إلى أول
 * مزود بديل «يملك مفتاحًا» → نقطة لا يقبلها المتصفح (CORS/…) →
 * TypeError: Failed to fetch → إعادة محاولة ضد نفس النقطة الميتة 3 مرات
 * (لأن سياق الـfallback لم يكن يُلغى) → «Network Error. Please check your
 * network status» رغم أن المزود الأصلي سليم.
 *
 * تغطي الاختبارات الطبقة التي أصلحت الجذر:
 *  1. evaluateProbeOutcome — أي استجابة HTTP (200/401/429) تثبت قابلية
 *     الوصول من المتصفح؛ رفض fetch نفسه / المهلة ينفيانها.
 *  2. probeProviderReachability — تحقيق حقيقي ضد خادم محلي (يجيب 401) =
 *     قابل للوصول، وخادم يقطع الاتصال = غير قابل للوصول؛ والنتيجة تُخزَّن.
 *  3. ذاكرة القابلية TTL — نتيجة ناجحة تعيش 10 دقائق، فاشلة 5 دقائق،
 *     وبعدها يُعاد التحقق (لا سلبية خالدة).
 *  4. reachabilityCooldown → selectFallback — المزود الذي تعلّمنا أن
 *     المتصفح لا يصله يُستبعد بصورة cooldown، والمرشح السليم يُختار.
 *  5. بوابة toolCalls — إصلاح المفتاح الخاطئ: العقد كان يقرأ toolCalls
 *     بينما الباني القديم كان يرسل toolCalling، فلم تعمل البوابة قط.
 *  6. مسار العودة بعد فشل الـfallback: المزود الذي فشل حيًّا يُعلَّم
 *     unreachable فلا يعود الاختيار إليه — الرد يعود لمزوده الأصلي.
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const { reachability: reach, fallbackSelection: fs } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const startServer = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }))
  })

const closeServer = (server) => new Promise((resolve) => server.close(resolve))

// ---------------------------------------------------------------------------
// 1) evaluateProbeOutcome — منطق التقييم البحت
// ---------------------------------------------------------------------------

test('R4: probe outcome — any readable HTTP status (200/401/429) proves browser reachability', () => {
  for (const status of [200, 401, 403, 404, 429, 500]) {
    const verdict = reach.evaluateProbeOutcome({ kind: 'response', status })
    assert.equal(verdict.reachable, true, `HTTP ${status} should be reachable`)
    assert.ok(verdict.detail.includes(`HTTP ${status}`))
  }
})

test('R4: probe outcome — a fetch rejection or timeout proves unreachability', () => {
  const refused = reach.evaluateProbeOutcome({ kind: 'fetch-error', message: 'Failed to fetch' })
  assert.equal(refused.reachable, false)
  const timedOut = reach.evaluateProbeOutcome({ kind: 'timeout' })
  assert.equal(timedOut.reachable, false)
  assert.ok(timedOut.detail.includes('timed out'))
})

// ---------------------------------------------------------------------------
// 2) probeProviderReachability — تحقيق حقيقي ضد خوادم محلية
// ---------------------------------------------------------------------------

test('R4: real probe — a provider that answers (even 401) is reachable and cached', async () => {
  reach.clearReachabilityCache()
  const { server, baseUrl } = await startServer((req, res) => {
    assert.equal(req.method, 'POST')
    assert.ok(req.url.endsWith('/chat/completions'))
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'bad key' } }))
  })
  try {
    const verdict = await reach.probeProviderReachability(baseUrl, { apiKey: 'k', model: 'm' })
    assert.equal(verdict.reachable, true)
    assert.ok(verdict.detail.includes('401'))
    // النتيجة مخزّنة: قرار التبديل التالي لا يعيد التحقيق
    const cached = reach.reachabilityVerdict(baseUrl)
    assert.ok(cached && cached.reachable === true, 'positive verdict must be cached')
    const again = await reach.ensureProviderReachability(baseUrl, { apiKey: 'k', model: 'm' })
    assert.equal(again.reachable, true)
  } finally {
    await closeServer(server)
  }
})

test('R4: real probe — a provider that kills the connection is NOT reachable (the old silent-death case)', async () => {
  reach.clearReachabilityCache()
  const { server, baseUrl } = await startServer((req, res) => {
    req.destroy()
    res.destroy()
  })
  try {
    const verdict = await reach.probeProviderReachability(baseUrl, { apiKey: 'k', model: 'm' })
    assert.equal(verdict.reachable, false)
    const cached = reach.reachabilityVerdict(baseUrl)
    assert.ok(cached && cached.reachable === false, 'negative verdict must be cached')
  } finally {
    await closeServer(server)
  }
})

// ---------------------------------------------------------------------------
// 3) ذاكرة القابلية — TTL صادق (لا سلبية خالدة ولا إيجابية أبدية)
// ---------------------------------------------------------------------------

test('R4: reachability TTL — negative verdict expires after FAIL_TTL, positive after OK_TTL', () => {
  reach.clearReachabilityCache()
  const url = 'https://example-fail.test/v1'
  const now = Date.now()
  reach.markProviderUnreachable(url, 'probe failed', now)
  const fresh = reach.reachabilityVerdict(url, now + 1000)
  assert.ok(fresh && fresh.reachable === false, 'fresh negative verdict is served')
  const cooldown = reach.reachabilityCooldown(url, now + 1000)
  assert.deepEqual(
    { health: cooldown?.health, hasUntil: cooldown?.cooldownUntil !== undefined },
    { health: 'cooldown', hasUntil: true },
    'unreachable provider maps to cooldown for fallback selection'
  )
  const stale = reach.reachabilityVerdict(url, now + reach.REACHABILITY_FAIL_TTL_MS + 1)
  assert.equal(stale, null, 'expired negative verdict is dropped — provider gets a fresh chance')
  assert.equal(reach.reachabilityCooldown(url, now + reach.REACHABILITY_FAIL_TTL_MS + 1), undefined)

  reach.markProviderReachable('https://example-ok.test/v1', now)
  const okFresh = reach.reachabilityVerdict('https://example-ok.test/v1', now + 1000)
  assert.ok(okFresh && okFresh.reachable === true)
  const okStale = reach.reachabilityVerdict(
    'https://example-ok.test/v1',
    now + reach.REACHABILITY_OK_TTL_MS + 1
  )
  assert.equal(okStale, null, 'positive verdict also expires — networks change')
})

// ---------------------------------------------------------------------------
// 4) + 5) selectFallback — cooldown حقيقي وبوابة toolCalls تعمل أخيرًا
// ---------------------------------------------------------------------------

const candidate = (over = {}) => ({
  id: 'p1',
  label: 'Provider One',
  baseUrl: 'https://p1.test/v1',
  apiKey: 'key',
  defaultModel: 'm1',
  health: 'healthy',
  ...over,
})

test('R4: fallback selection skips a provider in reachability cooldown and picks the healthy one', () => {
  const now = Date.now()
  const result = fs.selectFallback(
    [
      candidate({ id: 'dead', label: 'Dead Endpoint', health: 'cooldown', cooldownUntil: now + 60_000 }),
      candidate({ id: 'alive', label: 'Alive Endpoint' }),
    ],
    'current',
    {}
  )
  assert.equal(result.selected?.id, 'alive')
  assert.ok(result.excluded.some((e) => e.id === 'dead' && e.reason === 'cooldown'))
})

test('R4: the toolCalls gate works — a model without tool calls is excluded when tools are needed', () => {
  const result = fs.selectFallback(
    [candidate({ id: 'noTools', capabilities: { streaming: true, toolCalls: false } })],
    'current',
    { needsToolCalls: true }
  )
  assert.equal(result.selected, null)
  assert.ok(result.excluded.some((e) => e.id === 'noTools' && e.reason === 'no tool calls'))
})

// ---------------------------------------------------------------------------
// 6) مسار العودة — المزود الذي فشل حيًّا لا يُختار مجددًا (يُعاد للمزود الأصلي)
// ---------------------------------------------------------------------------

test('R4: a live network failure marks the provider unreachable — the next decision cannot pick it again', () => {
  reach.clearReachabilityCache()
  const url = 'https://fallback-that-died.test/v1'
  const now = Date.now()
  // هذا ما يفعله فرع العودة (revert) في دورة البث عند فشل الشبكة على fallback
  reach.markProviderUnreachable(url, 'TypeError: Failed to fetch', now)
  const cooldown = reach.reachabilityCooldown(url, now + 1000)
  const selection = fs.selectFallback(
    [candidate({ id: 'fb', label: 'FB', baseUrl: url, health: cooldown?.health ?? 'healthy', cooldownUntil: cooldown?.cooldownUntil })],
    'current',
    {}
  )
  assert.equal(selection.selected, null, 'the provider that just failed live must not be re-selected')
  assert.ok(selection.excluded.some((e) => e.id === 'fb' && e.reason === 'cooldown'))
})

test('R4: probe cap constant is small and honest (bounded token/time spend per fallback decision)', () => {
  assert.equal(reach.REACHABILITY_MAX_PROBES_PER_DECISION, 3)
  assert.ok(reach.REACHABILITY_PROBE_TIMEOUT_MS >= 3000 && reach.REACHABILITY_PROBE_TIMEOUT_MS <= 15000)
})
