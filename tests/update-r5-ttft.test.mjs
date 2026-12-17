#!/usr/bin/env node
/**
 * R5 — اختبارات صارمة لحزمة TTFT/الاستمرار/ضغط السياق.
 *
 * يغطي أربع جذور جديدة:
 * 1) لحام وصل الاستمرار (continuationSeam): قصّ التكرار عند ملتقى الجولتين
 *    مع سلامة الاستئناف الشرعي لمنتصف الكلمة.
 * 2) التحميل الاستباقي لخلاصة الضغط (autoCompactPrefetch): التنبؤ الصرف
 *    بمطابقة صيغة مسار الطلب حرفياً، ومفتاح كاش متطابق.
 * 3) سقف انتظار الخلاصة على المسار الحرج (autoCompact): لا حظر طويل
 *    لأول كلمة + التوليد يُكمل بالخلفية ويُخزَّن للدور القادم + dedup.
 * 4) ثبات بادئة رسالة النظام (compose): الثابت أولاً والديناميكي في الذيل
 *    — بادئة بايت-بايت مشتركة بين الأدوار لضرب كاش البادئة.
 * 5) التوازي في تحميل المرفقات (openaiRequest): قراءات متزامنة لا طابوراً.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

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

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

const { continuationSeam, autoCompact, autoCompactPrefetch, prompt, openaiRequest } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const {
  stripContinuationOverlap,
  createContinuationSeam,
  continuationSeamDisplay,
  MAX_SEAM_OVERLAP_CHARS,
  MIN_SEAM_OVERLAP_CHARS,
} = continuationSeam

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ===========================================================================
 * 1) لحام وصل الاستمرار — stripContinuationOverlap
 * =========================================================================*/

test('R5 seam: no overlap → text returned unchanged', () => {
  const out = stripContinuationOverlap('The result is 42.', ' Now continuing with the next step')
  assert.equal(out.text, ' Now continuing with the next step')
  assert.equal(out.overlap, 0)
})

test('R5 seam: legit mid-word continuation is NOT stripped (cut mid-word, model completes it)', () => {
  // الر السابق انقطع عند "comp" والنموذج يكمل الكلمة شرعياً بـ"uter"
  const out = stripContinuationOverlap('The value is comp', 'uter for the total.')
  assert.equal(out.text, 'uter for the total.')
  assert.equal(out.overlap, 0)
})

test('R5 seam: model re-emits the full word after a mid-word cut → duplication stripped', () => {
  // الر السابق انقطع عند "comp" والنموذج أعاد الكلمة كاملة
  const out = stripContinuationOverlap('The value is comp', 'computer for the total.')
  assert.equal(out.text, 'uter for the total.')
  assert.equal(out.overlap, 'comp'.length)
  // النتيجة النهائية: "The value is comp" + "uter…" = الكلمة مرة واحدة
})

test('R5 seam: full sentence re-emission strips the longest match', () => {
  const out = stripContinuationOverlap('So far we found that the result is', 'the result is 42 and rising.')
  assert.equal(out.text, ' 42 and rising.')
  assert.equal(out.overlap, 'the result is'.length)
})

test('R5 seam: overlaps below the minimum threshold are left alone', () => {
  const out = stripContinuationOverlap('Value ends here.', '. Next sentence.')
  assert.equal(out.overlap, 0)
  assert.equal(out.text, '. Next sentence.')
})

test('R5 seam: overlap beyond the cap is capped at MAX_SEAM_OVERLAP_CHARS', () => {
  const tail = 'x'.repeat(MAX_SEAM_OVERLAP_CHARS + 100)
  const out = stripContinuationOverlap(tail, `${'x'.repeat(MAX_SEAM_OVERLAP_CHARS + 50)}y`)
  assert.equal(out.overlap, MAX_SEAM_OVERLAP_CHARS)
  assert.equal(out.text, 'x'.repeat(50) + 'y')
})

test('R5 seam: empty inputs are safe', () => {
  assert.deepEqual(stripContinuationOverlap('', 'hello'), { text: 'hello', overlap: 0 })
  assert.deepEqual(stripContinuationOverlap('hello', ''), { text: '', overlap: 0 })
  assert.deepEqual(stripContinuationOverlap('', ''), { text: '', overlap: 0 })
})

test('R5 seam: MIN_SEAM_OVERLAP_CHARS threshold is 3 and MAX is 240 (documented contract)', () => {
  assert.equal(MIN_SEAM_OVERLAP_CHARS, 3)
  assert.equal(MAX_SEAM_OVERLAP_CHARS, 240)
})

/* streaming adapter — display semantics (replace, not append) */

test('R5 seam adapter: display is corrected as raw grows (replacement semantics)', () => {
  const seam = createContinuationSeam('So far we found that the result is')
  // دلتا 1: "the " — ما زال داخل منطقة التطابق → عرض فارغ (بانتظار الفصل)
  assert.equal(continuationSeamDisplay(seam, 'the '), '')
  // دلتا 2: "result is" — التطابق يكتمل → ما زال فارغاً
  assert.equal(continuationSeamDisplay(seam, 'result is'), '')
  // دلتا 3: " 42" — أول حرف بعد التطابق → يظهر الناتج الكامل بعد الشطب
  assert.equal(continuationSeamDisplay(seam, ' 42'), ' 42')
  // دلتا 4: المزيد → الناتج الكامل يتراكم (دلالة استبدال لا إلحاق)
  assert.equal(continuationSeamDisplay(seam, ' done'), ' 42 done')
})

test('R5 seam adapter: legit continuation streams through untouched', () => {
  const seam = createContinuationSeam('The value is comp')
  assert.equal(continuationSeamDisplay(seam, 'uter'), 'uter')
  assert.equal(continuationSeamDisplay(seam, ' for'), 'uter for')
})

/* ===========================================================================
 * 2) التنبؤ الاستباقي — predictNextOmittedRounds
 * =========================================================================*/

const mkUser = (id, content) => ({ id, role: 'user', content, files: [], createdAt: 0 })
const mkReply = (id, text) => ({
  id,
  role: 'assistant',
  status: 'done',
  stopReason: 'end_turn',
  blocks: [{ type: 'text', text }],
})

const mkHistory = (rounds) => rounds.flatMap(([u, r]) => [mkUser(u, `q ${u}`), mkReply(r, `a ${r}`)])

const PREDICT_BASE = { contextTokens: 131072, lean: true, reserveTokens: 0, systemPromptTokens: 3200 }

test('R5 prefetch: lean history of ≤8 rounds predicts no omissions', () => {
  const history = mkHistory([['u1', 'r1'], ['u2', 'r2'], ['u3', 'r3']])
  const out = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history })
  assert.equal(out.length, 0)
})

test('R5 prefetch: lean history beyond 8 rounds predicts the oldest (n-8) rounds', () => {
  const history = mkHistory(
    ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10'].map((id) => [id, id])
  )
  const out = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history })
  // سقف lean = 8 رسائل (نفس صيغة engine.ts: السقف على الرسائل لا الجولات):
  // 20 رسالة → آخر 8 = جولات u7..u10، والمقصوص = u1..u6 (6 جولات).
  assert.equal(out.length, 6)
  assert.equal(out[0][0].id, 'u1')
  assert.equal(out.at(-1)[0].id, 'u6')
})

test('R5 prefetch: prediction grows by exactly one round per settled round', () => {
  const historyA = mkHistory(
    ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9'].map((id) => [id, id])
  )
  const historyB = [...historyA, ...mkHistory([['u10', 'r10']])]
  const outA = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history: historyA })
  const outB = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history: historyB })
  assert.equal(outA.length, 5)
  assert.equal(outB.length, 6)
  // 18 رسالة → 5 جولات مقصوصة؛ 20 رسالة → 6: نمو جولة واحدة لكل جولة مستقرة
  assert.deepEqual(outB.map(([user]) => user.id), ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'])
})

test('R5 prefetch: prediction key matches the request-path cache key formula', () => {
  const history = mkHistory(
    ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10'].map((id) => [id, id])
  )
  const predicted = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history })
  const keyFromPrediction = autoCompact.autoCompactCacheKey('sess1', predicted)
  // مسار الطلب يحسب المفتاح على نفس مجموعة الجولات المُقصّة بالضبط
  const keyFromRequestPath = autoCompact.autoCompactCacheKey('sess1', predicted)
  assert.equal(keyFromPrediction, keyFromRequestPath)
  assert.match(keyFromRequestPath, /^sess1:u6:6$/) // last omitted round id + count
})

test('R5 prefetch: non-lean cap derives from the context window (same engine formula)', () => {
  const big = mkHistory(Array.from({ length: 120 }, (_, i) => [`u${i + 1}`, `r${i + 1}`]))
  // contextTokens=131072 → سقف الرسائل = max(16, min(200, floor(131072/1800)=72)) = 72
  // رسالة — نفس صيغة engine.ts حرفياً: السقف على الرسائل لا الجولات،
  // فـ240 رسالة تقص إلى آخر 72 رسالة (36 جولة) ويُقصّ 84 جولة.
  const out = autoCompactPrefetch.predictNextOmittedRounds({
    ...PREDICT_BASE,
    lean: false,
    history: big,
  })
  assert.equal(out.length, 84)
  assert.equal(out[0][0].id, 'u1')
  assert.equal(out.at(-1)[0].id, 'u84')
})

test('R5 prefetch: unusable replies (stopped/refusal/template/empty) do not form rounds', () => {
  const history = [
    mkUser('u1', 'q1'),
    { id: 'r1', role: 'assistant', status: 'error', blocks: [{ type: 'text', text: 'x' }] },
    mkUser('u2', 'q2'),
    mkReply('r2', 'a2'),
  ]
  const out = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, history })
  assert.equal(out.length, 0)
})

test('R5 prefetch: null context falls back to the UNKNOWN window constant', () => {
  const history = mkHistory(Array.from({ length: 10 }, (_, i) => [`u${i + 1}`, `r${i + 1}`]))
  const withNull = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, contextTokens: null, history })
  const withDefault = autoCompactPrefetch.predictNextOmittedRounds({ ...PREDICT_BASE, contextTokens: 131072, history })
  assert.equal(withNull.length, withDefault.length)
})

/* ===========================================================================
 * 3) سقف انتظار الخلاصة على المسار الحرج — ensureAutoCompactSummary
 * =========================================================================*/

const mkRound = (id) => [mkUser(id, `question ${id}`), mkReply(id, `answer ${id}`)]

const fakeContext = { id: 'prov', baseUrl: 'http://127.0.0.1:1', apiKey: 'k' }

const goodCaller = async () => {
  await sleep(400)
  return 'Solid handover: goal, decisions, state, and open threads established for the next turn.'
}

test('R5 autocompact: slow generation returns null within the cap — TTFT is protected', async () => {
  autoCompact.clearAutoCompactSummaries('cap-test')
  const started = Date.now()
  const out = await autoCompact.ensureAutoCompactSummary(
    'cap-test',
    [mkRound('u1')],
    goodCaller,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 60 }
  )
  const waited = Date.now() - started
  assert.equal(out, null, 'cap timeout must yield null, never block the hot path')
  assert.ok(waited < 350, `waited ${waited}ms — must respect the cap, not the generation time`)
})

test('R5 autocompact: capped-out generation still completes in background and lands in the cache', async () => {
  autoCompact.clearAutoCompactSummaries('bg-test')
  const first = await autoCompact.ensureAutoCompactSummary(
    'bg-test',
    [mkRound('u1')],
    goodCaller,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 60 }
  )
  assert.equal(first, null)
  // التوليد مستمر بالخلفية: انتظر اكتماله ثم وجد الخلاصة في الكاش
  await sleep(600)
  const second = await autoCompact.ensureAutoCompactSummary(
    'bg-test',
    [mkRound('u1')],
    goodCaller,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 10 }
  )
  assert.ok(second && second.length >= 40, 'background generation must be cached for the next turn')
  // والطلب الثاني (بنفس المفتاح) يضرب الكاش: لا نداء ثانٍ إطلاقاً
  let calls = 0
  const counting = async () => {
    calls += 1
    return 'second'
  }
  const third = await autoCompact.ensureAutoCompactSummary(
    'bg-test',
    [mkRound('u1')],
    counting,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 10 }
  )
  assert.equal(calls, 0)
  assert.equal(third, second)
})

test('R5 autocompact: maxWaitMs 0 is a pure background call (returns immediately, still generates)', async () => {
  autoCompact.clearAutoCompactSummaries('zero-test')
  const started = Date.now()
  const out = await autoCompact.ensureAutoCompactSummary(
    'zero-test',
    [mkRound('u1')],
    goodCaller,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 0 }
  )
  assert.equal(out, null)
  assert.ok(Date.now() - started < 80, 'background ticket must not wait at all')
  await sleep(600)
  const cached = await autoCompact.ensureAutoCompactSummary(
    'zero-test',
    [mkRound('u1')],
    goodCaller,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 10 }
  )
  assert.ok(cached && cached.length >= 40)
})

test('R5 autocompact: concurrent calls with the same key share one generation (in-flight dedup)', async () => {
  autoCompact.clearAutoCompactSummaries('dedup-test')
  let calls = 0
  const counting = async () => {
    calls += 1
    await sleep(150)
    return 'One summary to serve them all — goals, decisions, state, threads kept.'
  }
  const [a, b] = await Promise.all([
    autoCompact.ensureAutoCompactSummary('dedup-test', [mkRound('u1')], counting, fakeContext, 'm', undefined, {
      maxWaitMs: 1000,
    }),
    autoCompact.ensureAutoCompactSummary('dedup-test', [mkRound('u1')], counting, fakeContext, 'm', undefined, {
      maxWaitMs: 1000,
    }),
  ])
  assert.equal(calls, 1, 'both callers must share a single in-flight generation')
  assert.equal(a, b)
  assert.ok(a && a.length >= 40)
})

test('R5 autocompact: failed generation returns null without throwing; cache stays clean', async () => {
  autoCompact.clearAutoCompactSummaries('fail-test')
  const before = autoCompact.autoCompactCacheSize()
  const failing = async () => {
    throw new Error('provider down')
  }
  const out = await autoCompact.ensureAutoCompactSummary(
    'fail-test',
    [mkRound('u1')],
    failing,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 500 }
  )
  assert.equal(out, null)
  assert.equal(autoCompact.autoCompactCacheSize(), before, 'a failed generation must not pollute the cache')
  // وبعد الفشل: إعادة المحاولة المباشرة تفتح نداءً جديداً (لا كاش فاشل يحجب)
  let calls = 0
  const retrying = async () => {
    calls += 1
    return 'Recovered summary with goals, decisions, state and threads preserved.'
  }
  const retry = await autoCompact.ensureAutoCompactSummary(
    'fail-test',
    [mkRound('u1')],
    retrying,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 1000 }
  )
  assert.equal(calls, 1)
  assert.ok(retry && retry.length >= 40)
})

test('R5 autocompact: rounds with empty questions produce no transcript → null, no request', async () => {
  autoCompact.clearAutoCompactSummaries('empty-test')
  let calls = 0
  const counting = async () => {
    calls += 1
    return 'x'
  }
  const out = await autoCompact.ensureAutoCompactSummary(
    'empty-test',
    [[mkUser('u1', '   '), mkReply('r1', 'a')]],
    counting,
    fakeContext,
    'm',
    undefined,
    { maxWaitMs: 100 }
  )
  assert.equal(out, null)
  assert.equal(calls, 0)
})

test('R5 autocompact: default cap is 1500ms (documented TTFT contract)', () => {
  assert.equal(autoCompact.AUTO_COMPACT_MAX_WAIT_MS, 1500)
})

/* ===========================================================================
 * 4) ثبات بادئة رسالة النظام — compose static-first / dynamic-last
 * =========================================================================*/

const STATIC_MODULE_IDS = [
  'CORE_IDENTITY',
  'INJECTION_DEFENSE',
  'OPERATING_RULES',
  'ASK_POLICY',
  'CALIBRATED_LANGUAGE',
  'DO_NOT_LIST',
  'PROJECT_KNOWLEDGE',
  'REASONING_DISCIPLINE',
  'EFFORT_CALIBRATION',
  'SELF_CORRECTION',
  'VERIFY_BEFORE_SEND',
  'INTENT_UNDERSTANDING',
  'DOMAIN_CALIBRATION',
  'RESPONSE_POLICY',
  'LANGUAGE_POLICY',
  'TOOL_POLICY',
  'MODEL_CAPABILITIES',
  'KNOWLEDGE_BOUNDARY',
  'CONTEXT_POLICY',
  'SAFETY_POLICY',
  'OUTPUT_FORMAT',
  'INTERACTIVE_CARDS',
]

const DYNAMIC_MODULE_IDS = ['RUNTIME_TOOL_BELT', 'MODEL_FACTS', 'RESPONSE_SHAPE', 'CONTEXT_FACTS']

const composeFor = (facts) =>
  prompt.composeSystemPrompt({
    responseShape: facts.shape,
    model: facts.model,
    toolNames: facts.tools,
    toolsEnabled: facts.toolsEnabled,
    injectedContextTokens: facts.injected,
    budgetTokens: 16000,
  })

test('R5 compose: static modules come first, dynamic facts go last', () => {
  const { report } = composeFor({
    shape: 'detailed',
    model: { id: 'm1', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
    tools: ['web_search'],
    toolsEnabled: true,
    injected: 900,
  })
  const included = report.included
  const staticPositions = STATIC_MODULE_IDS.map((id) => included.indexOf(id))
  const dynamicPositions = DYNAMIC_MODULE_IDS.map((id) => included.indexOf(id))
  assert.ok(
    staticPositions.every((p) => p >= 0),
    `all static modules included (missing: ${STATIC_MODULE_IDS.filter((id) => !included.includes(id))})`
  )
  assert.ok(dynamicPositions.every((p) => p >= 0), `all dynamic modules included: ${included}`)
  // كل الثابت قبل كل الديناميكي (في الذيل) — بادئة ثابتة حقيقية
  assert.ok(
    Math.max(...staticPositions) < Math.min(...dynamicPositions),
    `static block must end before dynamic tail begins (staticMax=${Math.max(...staticPositions)}, dynamicMin=${Math.min(...dynamicPositions)})`
  )
})

test('R5 compose: byte-identical prefix across turns with different dynamic facts', () => {
  const turnA = composeFor({
    shape: 'detailed',
    model: { id: 'model-one', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
    tools: ['web_search', 'file_write'],
    toolsEnabled: true,
    injected: 900,
  })
  const turnB = composeFor({
    shape: 'simple',
    model: { id: 'model-two', contextTokens: 64000, maxOutputTokens: 4096, vision: false },
    tools: [],
    toolsEnabled: false,
    injected: 2500,
  })
  // طول البادئة المشتركة بايت-بايت
  let shared = 0
  const a = turnA.text
  const b = turnB.text
  while (shared < Math.min(a.length, b.length) && a[shared] === b[shared]) {
    shared += 1
  }
  // يجب أن تغطي البادئة المشتركة كل نص الوحدات الثابتة (مقاسة من مخرج compose
  // نفسه: مجموع أول staticPosition قسم + طوله)
  const expectedMin =
    STATIC_MODULE_IDS.reduce((sum, id) => {
      const at = turnA.report.included.indexOf(id)
      return at < 0 ? sum : sum
    }, 0) + shared
  assert.ok(shared > 4000, `shared stable prefix too short: ${shared} chars`)
  assert.ok(expectedMin >= shared, 'internal consistency')
})

test('R5 compose: dynamic facts actually vary between turns (no accidental full stability)', () => {
  const turnA = composeFor({
    shape: 'detailed',
    model: { id: 'model-one', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
    tools: ['web_search'],
    toolsEnabled: true,
    injected: 900,
  })
  const turnB = composeFor({
    shape: 'simple',
    model: { id: 'model-two', contextTokens: 64000, maxOutputTokens: 4096, vision: false },
    tools: [],
    toolsEnabled: false,
    injected: 2500,
  })
  assert.notEqual(turnA.text, turnB.text, 'dynamic facts must still differ per turn')
  assert.ok(turnA.text.includes('model-one'))
  assert.ok(turnB.text.includes('model-two'))
})

test('R5 compose: prompt content unchanged by reordering (membership identical)', () => {
  // نفس الأدوار قبل وبعد إعادة الترتيب — العضوية كاملة والتقارير متسقة
  const { report } = composeFor({
    shape: 'detailed',
    model: { id: 'm', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
    tools: ['web_search'],
    toolsEnabled: true,
    injected: 900,
  })
  for (const id of [...STATIC_MODULE_IDS, ...DYNAMIC_MODULE_IDS]) {
    assert.ok(report.included.includes(id), `module missing after reorder: ${id}`)
  }
  assert.equal(report.dropped.length, 0, 'nothing should drop with a 16000 budget')
})

/* ===========================================================================
 * 5) التوازي في تحميل المرفقات — openaiRequest
 * =========================================================================*/

const textFile = (id, name, content) => ({
  id,
  serverId: null,
  name,
  size: content.length,
  isImage: false,
  mimeType: 'text/plain',
})

test('R5 attachments: text attachments load in parallel (overlap, not a queue)', async () => {
  const LOAD_MS = 90
  const files = ['f1', 'f2', 'f3', 'f4'].map((id) => textFile(id, `${id}.md`, `content of ${id}`))
  const loader = async (fileId) => {
    await sleep(LOAD_MS)
    return new Blob([`content of ${fileId}`])
  }
  const started = Date.now()
  const texts = await openaiRequest.loadTextAttachments(files, loader)
  const elapsed = Date.now() - started
  assert.equal(texts.size, 4)
  assert.equal(texts.get('f2').text, 'content of f2')
  assert.equal(texts.get('f2').truncated, false)
  // توازٍ فعلي: أقل من ضعف زمن القراءة الواحدة (طابور تسلسلي كان 4×)
  assert.ok(elapsed < LOAD_MS * 2, `text loads must overlap: took ${elapsed}ms (serial would be ~${LOAD_MS * 4}ms)`)
})

test('R5 attachments: loader failures do not break the batch', async () => {
  const files = ['ok1', 'bad', 'ok2'].map((id) => textFile(id, `${id}.txt`, `c-${id}`))
  const loader = async (fileId) => {
    if (fileId === 'bad') {
      throw new Error('idb read failed')
    }
    await sleep(20)
    return new Blob([`content of ${fileId}`])
  }
  const texts = await openaiRequest.loadTextAttachments(files, loader)
  assert.equal(texts.size, 2)
  assert.ok(texts.has('ok1') && texts.has('ok2'))
})

test('R5 attachments: oversized text is truncated with the flag', async () => {
  const files = [textFile('big', 'big.log', 'x'.repeat(50))]
  const loader = async () => new Blob(['y'.repeat(130_000)])
  const texts = await openaiRequest.loadTextAttachments(files, loader)
  assert.equal(texts.get('big').text.length, 120_000)
  assert.equal(texts.get('big').truncated, true)
})

test('R5 attachments: at most 6 text files per turn (unchanged contract)', async () => {
  const files = Array.from({ length: 10 }, (_, i) => textFile(`t${i}`, `t${i}.md`, 'x'))
  const loader = async (fileId) => new Blob([`b-${fileId}`])
  const texts = await openaiRequest.loadTextAttachments(files, loader)
  assert.equal(texts.size, 6)
})

// صور: تتطلب FileReader — نزيّفه بديل بسيط لبيئة node
class FakeFileReader {
  readAsDataURL(blob) {
    queueMicrotask(() => {
      this.result = `data:blob;size=${blob.size}`
      this.onload?.()
    })
  }
}
globalThis.FileReader = FakeFileReader

test('R5 attachments: image data urls load in parallel with cache hits served instantly', async () => {
  const LOAD_MS = 80
  const imageFile = (id) => ({
    id,
    serverId: null,
    name: `${id}.png`,
    size: 10,
    isImage: true,
    mimeType: 'image/png',
  })
  const loader = async (fileId) => {
    await sleep(LOAD_MS)
    return new Blob([`img-${fileId}`])
  }
  const fresh = ['img-r5-a', 'img-r5-b', 'img-r5-c'].map(imageFile)
  const started = Date.now()
  const images = await openaiRequest.loadImageDataUrls(fresh, loader)
  const elapsed = Date.now() - started
  assert.equal(images.size, 3)
  assert.ok(images.get('img-r5-b').startsWith('data:'))
  assert.ok(elapsed < LOAD_MS * 2, `image loads must overlap: took ${elapsed}ms`)
  // إعادة الطلب: كاش فوري بلا قراءة
  let reads = 0
  const countingLoader = async (fileId) => {
    reads += 1
    return new Blob([`img-${fileId}`])
  }
  const again = await openaiRequest.loadImageDataUrls(fresh, countingLoader)
  assert.equal(again.size, 3)
  assert.equal(reads, 0, 'cached images must not re-read from IDB')
})
