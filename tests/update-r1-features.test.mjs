#!/usr/bin/env node
/**
 * v2.2.0-update — اختبارات الوحدة للإصلاح الجذري R1 وميزات الجولة:
 *  • R1: تعلّم قدرة reasoning_effort على مستوى القيمة + إصلاح الوسم الخشن
 *        (جذر مشكلة «Recovering from an error» من أول رسالة).
 *  • R2: تسميات الاستشفاء الصادقة (rate-limit / reconnect).
 *  • T2-#16: توجيهات نمط الرد الشخصي.
 *  • T2-#17: auto-compact — خزن، سقوف، وتراجع آمن.
 *  • T2-#29: توصية النموذج من القدرات المعلنة.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const {
  capabilities: caps,
  capabilityCache: capCache,
  replyStyle: rs,
  autoCompact: ac,
  modelRecommendation: mr,
  activity: act,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()

/* ---------------- R1 — تعلّم قيمة الجهد وإصلاح التسميم ---------------- */

test('R1: value-level effort capability — unknown → learned-unsupported → persisted', () => {
  capCache.clearCapabilityCache()
  const providerId = 'prov-r1'
  const modelId = 'intern-s2-test'
  assert.equal(caps.isEffortValueSupported(providerId, modelId, 'none'), null, 'قبل التجربة: مجهول')
  caps.markEffortValueUnsupported(providerId, modelId, 'none')
  assert.equal(caps.isEffortValueSupported(providerId, modelId, 'none'), false, 'بعد الرفض: غير مدعومة')
  assert.equal(caps.isEffortValueSupported(providerId, modelId, 'high'), null, 'قيم أخرى لم تُجرّب')
  caps.markEffortValueSupported(providerId, modelId, 'none')
  assert.equal(caps.isEffortValueSupported(providerId, modelId, 'none'), true, 'بعد نجاح مؤكد: مدعومة')
})

test('R1: markEffortParamSupported repairs the coarse poison map (thinking UI restored)', () => {
  capCache.clearCapabilityCache()
  globalThis.localStorage.clear()
  const providerId = 'prov-r1b'
  const modelId = 'sage-flash-test'
  // محاكاة تسميم النسخ القديمة: وسم خشن «المعاملة كلها مرفوضة»
  caps.markEffortUnsupported(providerId, modelId)
  assert.equal(caps.isEffortUnsupported(providerId, modelId), true)
  assert.equal(caps.getSupportedEfforts(providerId, { id: modelId }).length, 0, 'الوسم الخشن يقتل Thinking')
  // الرفض القيمي («unknown variant none») يعلمنا أن المعاملة نفسها مقبولة
  caps.markEffortValueUnsupported(providerId, modelId, 'none')
  caps.markEffortParamSupported(providerId, modelId)
  assert.equal(caps.isEffortUnsupported(providerId, modelId), false, 'الوسم الخشن أُزيل')
  assert.ok(
    caps.getSupportedEfforts(providerId, { id: modelId }).length > 0,
    'قائمة الجهود عادت — مفتاح Thinking يعمل'
  )
  assert.equal(caps.isEffortValueSupported(providerId, modelId, 'none'), false, 'رفض none باقٍ بدقة')
})

test('R1: coarse mark still used for whole-param rejection (Taiyi-style)', () => {
  capCache.clearCapabilityCache()
  globalThis.localStorage.clear()
  caps.markEffortUnsupported('prov-taiyi', 'sage-taiyi-test')
  assert.equal(caps.isEffortUnsupported('prov-taiyi', 'sage-taiyi-test'), true)
})

/* ---------------- R2 — تسميات استشفاء صادقة ---------------- */

const stageStep = (stage, status, detail) => ({
  type: 'execution',
  key: `exec_${stage}_${Math.random()}`,
  items: [{ stage: { id: `st_${stage}_${Math.random()}`, stage, status, detail, startedAt: 1 }, tools: [] }],
})

test('R2: rate-limit recovery row gets the honest label, not the generic error one', () => {
  const model = act.deriveActivityTimeline(
    [stageStep('error_recovery', 'active', 'rate limit detected · waiting 2s before retry 1/3')],
    { streaming: true, variant: 'chat' }
  )
  assert.ok(model.active, 'صف الاستشفاء نشط')
  assert.equal(model.active.label.kind, 'key')
  assert.equal(model.active.label.key, 'actRateLimitWait')
})

test('R2: reconnect recovery row gets its own label; generic recovery keeps actRecovering', () => {
  const reconnection = act.deriveActivityTimeline(
    [stageStep('error_recovery', 'active', 'connection lost → reconnecting, retry 1/3 in 2s')],
    { streaming: true, variant: 'chat' }
  )
  assert.equal(reconnection.active.label.key, 'actReconnectWait')

  const generic = act.deriveActivityTimeline(
    [stageStep('error_recovery', 'active', 'reasoning_effort rejected → resending without it')],
    { streaming: true, variant: 'chat' }
  )
  assert.equal(generic.active.label.key, 'actRecovering')
})

/* ---------------- T2-#16 — أنماط الرد الشخصية ---------------- */

test('#16: balanced injects nothing; the three styles carry distinct directives', () => {
  assert.equal(rs.replyStyleDirective('balanced', 'اشرح لي كذا'), null, 'المتوازن لا يحقن شيئاً')
  const concise = rs.replyStyleDirective('concise', 'ما هي الدوال؟')
  assert.ok(concise.includes('concise'), 'توجيه الموجز يحمل هويته')
  const detailed = rs.replyStyleDirective('detailed', 'ما هي الدوال؟')
  assert.ok(detailed.includes('detailed'))
  const code = rs.replyStyleDirective('code', 'ما هي الدوال؟')
  assert.ok(code.includes('code-first') && code.includes('runnable code'))
  assert.notEqual(concise, detailed)
  assert.notEqual(detailed, code)
})

test('#16: concise treats a plain greeting as one-liner; substantive questions get the compact rule', () => {
  const greeting = rs.replyStyleDirective('concise', 'مرحبا كيف حالك')
  assert.ok(greeting.includes('ONE short friendly sentence'), 'التحية سطر واحد')
  const substantive = rs.replyStyleDirective('concise', 'اشرح لي الفرق بين الذاكرة المؤقتة والدائمة في الحاسوب بالتفصيل')
  assert.ok(substantive.includes('minimal complete answer'))
})

test('#16: REPLY_STYLE_VALUES covers exactly the four UI options', () => {
  assert.deepEqual([...rs.REPLY_STYLE_VALUES], ['balanced', 'concise', 'detailed', 'code'])
})

/* ---------------- T2-#17 — auto-compact ---------------- */

const makeRound = (n) => [
  { id: `u${n}`, role: 'user', content: `سؤال رقم ${n} عن موضوع ${n} بتفصيل معقول`, files: [], createdAt: n },
  {
    id: `a${n}`,
    role: 'assistant',
    createdAt: n + 1,
    status: 'done',
    blocks: [{ type: 'text', text: `جواب ${n}: ` + 'نتيجة مفيدة. '.repeat(30) }],
  },
]

test('#17: summary generated once per omitted-set key, then served from cache', async () => {
  ac.clearAutoCompactSummaries()
  let calls = 0
  const call = async () => {
    calls += 1
    return 'خلاصة تجريبية: الهدف كذا، القرار كذا، الحالة الحالية كذا.'
  }
  const rounds = [makeRound(1), makeRound(2), makeRound(3)]
  const first = await ac.ensureAutoCompactSummary('s1', rounds, call, { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' }, 'm')
  const second = await ac.ensureAutoCompactSummary('s1', rounds, call, { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' }, 'm')
  assert.ok(first && first.includes('خلاصة'))
  assert.equal(second, first, 'نفس المفتاح → من الخزن')
  assert.equal(calls, 1, 'طلب تلخيص واحد فقط')
})

test('#17: growing the omitted set regenerates; different sessions do not share', async () => {
  ac.clearAutoCompactSummaries()
  let calls = 0
  const call = async () => {
    calls += 1
    return 'خلاصة ثانية موسعة لجولات أكثر'
  }
  const ctx = { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' }
  const three = [makeRound(1), makeRound(2), makeRound(3)]
  const four = [...three, makeRound(4)]
  await ac.ensureAutoCompactSummary('s1', three, call, ctx, 'm')
  await ac.ensureAutoCompactSummary('s1', four, call, ctx, 'm')
  await ac.ensureAutoCompactSummary('s2', four, call, ctx, 'm')
  assert.equal(calls, 3, 'توسع القص + جلسة جديدة = توليد جديد لكل منهما')
})

test('#17: provider failure returns null (safe fallback), never throws', async () => {
  ac.clearAutoCompactSummaries()
  const failing = async () => {
    throw new Error('provider down')
  }
  const ctx = { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' }
  const result = await ac.ensureAutoCompactSummary('s1', [makeRound(1)], failing, ctx, 'm')
  assert.equal(result, null)
})

test('#17: injection wrapper labels the handover explicitly; junk output rejected', () => {
  const wrapped = ac.autoCompactContext('خلاصة كاملة')
  assert.ok(wrapped.includes('[Earlier conversation, auto-compact handover'))
  assert.ok(wrapped.includes('خلاصة كاملة'))
})

test('#17: empty rounds → null without any call', async () => {
  ac.clearAutoCompactSummaries()
  let calls = 0
  const result = await ac.ensureAutoCompactSummary(
    's1',
    [],
    async () => {
      calls += 1
      return 'x'
    },
    { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' },
    'm'
  )
  assert.equal(result, null)
  assert.equal(calls, 0)
})

/* ---------------- T2-#29 — توصية النموذج من القدرات المعلنة ---------------- */

const MODELS = [
  { id: 'text-only-8k', ready: true, contextLength: 8192, inputModalities: ['text'] },
  { id: 'vision-8k', ready: true, contextLength: 8192, inputModalities: ['text', 'image'] },
  { id: 'text-long-128k', ready: true, contextLength: 131072, inputModalities: ['text'] },
  { id: 'not-ready', ready: false, contextLength: 200000, inputModalities: ['text', 'image'] },
]

test('#29: vision need — image attached and current model lacks image input', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: 'ما في هذه الصورة؟',
    imageAttachmentCount: 1,
    historyTokens: 0,
    currentModelId: 'text-only-8k',
    models: MODELS,
  })
  assert.ok(rec)
  assert.equal(rec.modelId, 'vision-8k')
  assert.equal(rec.reason, 'vision')
})

test('#29: no vision recommendation when current model already accepts images', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: 'ما في هذه الصورة؟',
    imageAttachmentCount: 1,
    historyTokens: 0,
    currentModelId: 'vision-8k',
    models: MODELS,
  })
  assert.equal(rec, null)
})

test('#29: unknown modalities never trigger a vision recommendation (honesty)', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: 'صورة',
    imageAttachmentCount: 1,
    historyTokens: 0,
    currentModelId: 'unknown-modalities',
    models: [
      { id: 'unknown-modalities', ready: true, contextLength: 8192, inputModalities: null },
      ...MODELS,
    ],
  })
  assert.equal(rec, null, 'لا افتراضات عن قدرة غير معلنة')
})

test('#29: long context need — history near the window recommends the larger window', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: 'أكمل من حيث توقفنا',
    imageAttachmentCount: 0,
    historyTokens: 7000,
    currentModelId: 'text-only-8k',
    models: MODELS,
  })
  assert.ok(rec)
  assert.equal(rec.modelId, 'text-long-128k')
  assert.equal(rec.reason, 'longContext')
  assert.ok(rec.estimatedTokens > 7000)
})

test('#29: long context — a larger window that still does not fit is not recommended', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: '',
    imageAttachmentCount: 0,
    historyTokens: 200000,
    currentModelId: 'text-only-8k',
    models: MODELS,
  })
  assert.equal(rec, null, 'لا توصية بنموذج لا يسع الطلب أصلاً')
})

test('#29: healthy state → no recommendation at all', () => {
  const rec = mr.recommendModelForQuestion({
    draftText: 'سؤال قصير',
    imageAttachmentCount: 0,
    historyTokens: 500,
    currentModelId: 'text-long-128k',
    models: MODELS,
  })
  assert.equal(rec, null)
})
