#!/usr/bin/env node
/**
 * v2.9.1 (request-lifecycle) — اختبارات انحدار جذر دورة حياة الطلب.
 *
 * تقرير المستخدم: من أول رسالة تظهر صفوف «rate limit / switch provider /
 * recovery / Provider is busy» رغم قوة المزوّد — بينما نفس المفتاح على
 * تطبيق آخر لا يُظهر شيئًا. الجذر المُختبر هنا (worker/src/upstream.ts):
 *
 *  1. 429 العابرة من القناة تُعاد محاولتها في الـWorker نفسه بصمت
 *     (محاولة أولى + إعادتان، backoff أُسّي قصير مع jitter، احترام
 *     Retry-After العلوي بسقف) — فلا تصل العميل أصلًا، تمامًا كسلوك
 *     تطبيق سليم آخر (أسلوب DeepSeek/OpenAI الموثق).
 *  2. النجاح من أول محاولة = صفر انتظار. حالات الخطأ الأخرى (مثل 500)
 *     لا تُعاد — تصنيفها الصادق عند المُستدعي.
 *  3. نفاد المحاولات: آخر 429 يُعاد كما هو ليصنّفه classifyUpstreamFailure
 *     بالرسالة الصادقة — بلا إخفاء ولا تهويل.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const upstream = await loadUnit('worker/src/upstream')

const jsonResponse = (status, headers = {}) =>
  new Response(JSON.stringify({ error: { message: 'Channel rate limit reached for model' } }), {
    status,
    headers,
  })

test('upstream retry: النجاح من أول محاولة — لا انتظار إطلاقًا', async () => {
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry('https://x.example/v1/chat/completions', { method: 'POST' }, {
    fetcher: async () => {
      calls += 1
      return jsonResponse(200)
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(calls, 1)
  assert.equal(outcome.attempts, 1)
  assert.equal(outcome.waitedMs, 0)
  assert.equal(outcome.response.status, 200)
  assert.deepEqual(sleeps, [])
})

test('upstream retry: 429 عابرة واحدة تُعاد ثم تنجح — العميل لا يراها', async () => {
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry('https://x.example/v1/chat/completions', { method: 'POST' }, {
    fetcher: async () => {
      calls += 1
      return calls === 1 ? jsonResponse(429) : jsonResponse(200)
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(calls, 2)
  assert.equal(outcome.attempts, 2)
  assert.equal(outcome.response.status, 200)
  assert.equal(sleeps.length, 1)
  // backoff المحاولة الأولى: 1s ±20% jitter.
  assert.ok(sleeps[0] >= 800 && sleeps[0] <= 1200, `delay in range: ${sleeps[0]}`)
  assert.ok(outcome.waitedMs >= 800 && outcome.waitedMs <= 1200)
})

test('upstream retry: 429 × 4 (نفاد المحاولات) — آخر 429 يُعاد صادقًا', async () => {
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry('https://x.example/v1/chat/completions', { method: 'POST' }, {
    fetcher: async () => {
      calls += 1
      return jsonResponse(429)
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(calls, 4)
  assert.equal(outcome.attempts, 4)
  assert.equal(outcome.response.status, 429)
  assert.equal(sleeps.length, 3)
  // 1s ثم 3s ثم 6s (±20% jitter لكل واحد).
  assert.ok(sleeps[0] >= 800 && sleeps[0] <= 1200, `delay1 in range: ${sleeps[0]}`)
  assert.ok(sleeps[1] >= 2400 && sleeps[1] <= 3600, `delay2 in range: ${sleeps[1]}`)
  assert.ok(sleeps[2] >= 4800 && sleeps[2] <= 7200, `delay3 in range: ${sleeps[2]}`)
})

test('upstream retry: 500 لا تُعاد — تُصنّف عند المستدعي مباشرة', async () => {
  let calls = 0
  const outcome = await upstream.fetchUpstreamWithRetry('https://x.example/v1/chat/completions', { method: 'POST' }, {
    fetcher: async () => {
      calls += 1
      return jsonResponse(500)
    },
    sleep: async () => {
      throw new Error('must not sleep for 5xx')
    },
  })
  assert.equal(calls, 1)
  assert.equal(outcome.attempts, 1)
  assert.equal(outcome.response.status, 500)
})

test('upstream retry: Retry-After العلوي يُحترم (بسقف 8 ثوانٍ)', async () => {
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry('https://x.example/v1/chat/completions', { method: 'POST' }, {
    fetcher: async () => {
      calls += 1
      return calls === 1
        ? jsonResponse(429, { 'Retry-After': '5' })
        : jsonResponse(200)
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(calls, 2)
  assert.equal(sleeps.length, 1)
  assert.equal(sleeps[0], 5000)
})

test('upstream retryDelayMs: أُسّي قصير + jitter + سقف Retry-After', () => {
  for (let i = 0; i < 50; i += 1) {
    const first = upstream.retryDelayMs(1)
    assert.ok(first >= 800 && first <= 1200, `first: ${first}`)
    const second = upstream.retryDelayMs(2)
    assert.ok(second >= 2400 && second <= 3600, `second: ${second}`)
    const third = upstream.retryDelayMs(3)
    assert.ok(third >= 4800 && third <= 7200, `third: ${third}`)
  }
  // Retry-After صريح أكبر من جدولنا → يُستخدم (مقيّدًا).
  assert.equal(upstream.retryDelayMs(1, 5), 5000)
  assert.equal(upstream.retryDelayMs(1, 100), 8000)
  // Retry-After أصغر من جدولنا → جدولنا هو الأدنى.
  const withSmallHint = upstream.retryDelayMs(1, 0.2)
  assert.ok(withSmallHint >= 800 && withSmallHint <= 1200, `small hint: ${withSmallHint}`)
  // قيم فاسدة لا تُكسر شيئًا.
  assert.ok(upstream.retryDelayMs(1, null) >= 800)
  assert.ok(upstream.retryDelayMs(1, Number.NaN) >= 800)
})
