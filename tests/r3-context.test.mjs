#!/usr/bin/env node
/**
 * R3 — اختبارات هندسة السياق (دقة السياق، لا ذكاء النموذج).
 *
 * يغطي ما أُصلح في هذه الجولة:
 *  1) هضم الجولات المُقصّة صار يأخذ أحدثها (الأقرب للنافذة الحيّة) بدل
 *     أقدمها، مع ذكر عدد ما سقط — فيبقى موضوع العمل الجاري.
 *  2) خطة السياق تُحسب مرة واحدة وتُمرَّر للبناء النهائي: لا حساب ثانٍ
 *     بمجموعة جولات مختلفة.
 *  3) عند حجز بادئة الاستئناف يُقصّ ذيل الجولة الأحدث بدل إسقاطها كاملة
 *     (الإسقاط كان يترك فجوة ويفقد أحدث سياق).
 *
 * كل الاختبارات حتمية بلا شبكة وبلا مفتاح، وتستخدم رسائل تركيبية فقط.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

const { buildAndGet } = await import('../scripts/unit-build.mjs')
const { historyDigest, openaiRequest, tokenEstimate } = await buildAndGet()

const { digestEarlierRounds, EARLIER_DIGEST_MAX_ROUNDS } = historyDigest
const { planContextRounds, toOpenAIMessages } = openaiRequest
const { estimateTextTokens } = tokenEstimate

const user = (id, content, files = []) => ({ id, role: 'user', content, files, createdAt: 0 })
const assistant = (id, text) => ({
  id,
  role: 'assistant',
  status: 'done',
  blocks: [{ type: 'text', text }],
  createdAt: 0,
})
const historyOf = (count, replyChars = 40, questionPrefix = 'Ask') => {
  const history = []
  for (let index = 1; index <= count; index += 1) {
    history.push(user(`u${index}`, `${questionPrefix} ${index}: keep fact FACT-${index}`))
    history.push(assistant(`a${index}`, `Answer ${index}. ${'detail '.repeat(Math.ceil(replyChars / 7))}`))
  }
  return history
}

/* ------------------------------------------------------------------ 1) الهضم */

test('R3/digest: 20 جولة مُقصّة — أحدثها يبقى وأقدمها يسقط مع ذكر العدد', () => {
  const rounds = Array.from({ length: 20 }, (_, index) => ({
    userText: `طلب رقم ${index + 1}: احفظ FACT-${index + 1}`,
    replyText: `تم حفظ FACT-${index + 1}`,
  }))
  const digest = digestEarlierRounds(rounds)
  assert.ok(digest, 'الهضم يجب أن يُبنى')
  assert.ok(digest.includes('FACT-20'), 'أحدث جولة مُقصّة يجب أن تُهضم')
  assert.ok(digest.includes('FACT-13'), 'نافذة الهضم تغطي آخر 8 جولات')
  assert.equal(digest.includes('FACT-1:'), false, 'أقدم جولة لا تُهضم وقد سقطت')
  assert.ok(digest.includes('12 older turn(s)'), 'عدد ما سقط مذكور صراحة')
  assert.ok(
    digest.split('\n').length <= EARLIER_DIGEST_MAX_ROUNDS + 1,
    'الهضم يبقى محدوداً مهما طالت الجلسة'
  )
})

test('R3/digest: السياق القصير يُهضم كاملاً بلا عبارة إسقاط', () => {
  const digest = digestEarlierRounds([
    { userText: 'اكتب دالة', replyText: '```ts\nexport const x = 1\n```' },
    { userText: 'اختبرها', replyText: 'لا أستطيع تشغيل الاختبارات' },
  ])
  assert.ok(digest)
  assert.equal(digest.includes('older turn(s)'), false)
  assert.ok(digest.includes('1 code block(s): ts'), 'كتل الكود تُلخّص بوسومها')
  assert.ok(digest.includes('اكتب دالة'))
})

test('R3/digest: بلا نص صالح لا يُحقن شيء', () => {
  assert.equal(digestEarlierRounds([]), undefined)
  assert.equal(digestEarlierRounds([{ userText: '   ', replyText: 'x' }]), undefined)
})

/* ------------------------------------------------------ 2) خطة السياق والنافذة */

test('R3/plan: محادثة طويلة — الجولات المحفوظة هي الأحدث والاستخدام داخل الميزانية', () => {
  const history = historyOf(60, 400)
  const question = user('q', 'سؤال الآن')
  const plan = planContextRounds(history, question, 8000, { systemPromptTokens: 500 })
  assert.ok(plan.rounds.length > 0, 'يجب أن تُحفظ جولات على الأقل')
  assert.ok(plan.rounds.length < 60, 'النافذة الصغيرة لا تحمل كل الجولات')
  assert.equal(plan.omitted, 60 - plan.rounds.length)
  assert.ok(plan.usedTokens <= plan.budgetTokens, 'الاستخدام لا يتجاوز الميزانية')

  const keptIds = new Set(plan.rounds.map(({ user: kept }) => kept.id))
  const lastRound = plan.rounds.at(-1)
  assert.equal(lastRound.user.id, 'u60', 'أحدث جولة محفوظة دائماً')
  assert.equal(keptIds.has('u1'), false, 'الجولات القديمة جداً لا تبقى في نافذة صغيرة')
})

test('R3/plan: حجز مرفقات إضافي يقلّص المحفوظ ولا يخرق الميزانية', () => {
  const history = historyOf(20, 800)
  const question = user('q', 'سؤال')
  const wide = planContextRounds(history, question, 20000, { systemPromptTokens: 400 })
  const tight = planContextRounds(history, question, 20000, {
    systemPromptTokens: 400,
    reserveTokens: 6000,
  })
  assert.ok(tight.rounds.length <= wide.rounds.length, 'الحجز لا يزيد المحفوظ أبداً')
  assert.ok(tight.usedTokens <= tight.budgetTokens)
})

/* -------------------------------------- 3) البناء النهائي: نفس الخطة، لا فجوة */

test('R3/build: الخطة المُمرَّرة تُنتج نفس الرسائل التي ينتجها الحساب الداخلي', () => {
  const history = historyOf(6, 200)
  const question = user('q', 'السؤال الحالي')
  const systemPrompt = 'SYS PROMPT'
  const plan = planContextRounds(history, question, 20000, {
    systemPromptTokens: estimateTextTokens(systemPrompt),
  })
  const baseline = toOpenAIMessages(
    systemPrompt,
    history,
    question,
    new Map(),
    undefined,
    20000,
    new Map(),
    0
  )
  const prepared = toOpenAIMessages(
    systemPrompt,
    history,
    question,
    new Map(),
    undefined,
    20000,
    new Map(),
    0,
    plan
  )
  assert.deepEqual(prepared, baseline, 'التمرير لا يغيّر الناتج حين تتطابق المدخلات')
})

test('R3/build: بادئة استئناف كبيرة تقصّ الرد الأحدث ولا تُسقط الجولة', () => {
  const history = historyOf(4, 1200)
  const question = user('q', 'السؤال الحالي')
  const systemPrompt = 'SYS'
  const plan = planContextRounds(history, question, 4000, {
    systemPromptTokens: estimateTextTokens(systemPrompt),
  })
  const prefixText = 'x'.repeat(Math.max(200, plan.budgetTokens * 2))
  const prefix = { id: 'p', role: 'assistant', status: 'streaming', blocks: [], prefix: prefixText }
  const messages = toOpenAIMessages(
    systemPrompt,
    history,
    question,
    new Map(),
    prefix,
    4000,
    new Map(),
    0,
    plan
  )
  const userTexts = messages.filter((message) => message.role === 'user').map((m) => m.content)
  assert.ok(
    userTexts.some((text) => typeof text === 'string' && text.includes('Ask 4')),
    'أحدث جولة تبقى في التاريخ — لا فجوة في نهايته'
  )
  const assistants = messages.filter((message) => message.role === 'assistant')
  assert.ok(assistants.length > 0, 'ردود التاري�� تبقى')
  assert.ok(
    assistants.every((message) => typeof message.content === 'string' && message.content.length > 0),
    'لا تُرسل رسالة مساعد فارغة'
  )
})

/* --------------------------------------------------------- 4) حراسة المعمارية */

test('R3/architecture: مسار الطلب يحسب الخطة مرة واحدة ويمررها للبناء', () => {
  const engine = read('src/services/chat/store/engine.ts')
  assert.ok(engine.includes('planContextRounds('), 'الخطة تُحسب في مسار الطلب')
  assert.ok(engine.includes('contextPlan'), 'الخطة تُمرَّر للبناء النهائي')
  assert.equal(
    engine.includes('selectContextRounds('),
    false,
    'لا اختيار ثانٍ مستقل ينتج مجموعة جولات مختلفة'
  )
  const request = read('src/services/chat/openaiRequest.ts')
  assert.ok(request.includes('preparedPlan'), 'البناء يقبل خطة جاهزة')
  assert.ok(request.includes('truncateReplyToTokens('), 'القصّ بدل الإسقاط عند ضيق المساحة')
})
