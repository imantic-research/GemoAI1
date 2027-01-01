#!/usr/bin/env node
/**
 * session-memory contract — الذاكرة الحوارية الجديدة (استرجاع الجلسات السابقة).
 *
 * يثبت:
 *  1) بناء سجل الجلسة (أسئلة + آخر رد + تنقيح الأسرار) وتخزينه محليًا.
 *  2) استرجاع الجلسة الأنسب للسؤال، واستبعاد الجلسة الحالية.
 *  3) كشف أسئلة «الجولة/المحادثة السابقة» بالعربية والإنجليزية والصينية.
 *  4) الحقن: سؤال عن السابق → سجل كامل مع تعليمات الإجابة المباشرة؛ بلا سجلات
 *     → تصريح صادق بذلك؛ جلسة جديدة → استمرارية خفيفة.
 *  5) وحدة السياسة: لا تشطب عبارات الاسترجاع المشروعة («في محادثتنا السابقة»).
 *  6) أسلاك التكامل: stream/context/catalog/db/nav/Welcome.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { loadUnit } from './unit-build.mjs'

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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const sessionMemory = await loadUnit('src/services/memory/sessionMemory')
const responsePolicy = await loadUnit('src/services/policy/responsePolicy')
const compose = await loadUnit('src/services/policy/prompt/compose')

const {
  SESSION_MEMORY_KEY,
  buildSessionRecap,
  buildSessionMemoryPrompt,
  clearSessionRecaps,
  deleteSessionRecap,
  isPastConversationQuery,
  loadSessionRecaps,
  recordSessionRecap,
  retrieveSessionRecaps,
  saveSessionRecap,
} = sessionMemory

const makeSession = (id, title, rounds, updatedAt = Date.now()) => ({
  id,
  title,
  updatedAt,
  messages: rounds.flatMap(([question, answer], index) => [
    { role: 'user', content: question, id: `u${index}` },
    { role: 'assistant', id: `a${index}`, blocks: [{ type: 'text', text: answer }] },
  ]),
})

test('ذاكرة الجلسات: السجل يحمل العنوان وآخر الأسئلة وخلاصة الرد وينقّح الأسرار', () => {
  const session = makeSession('s1', 'نشر الموقع على Cloudflare', [
    ['وش خطة النشر؟', 'ننشر على Cloudflare Workers عبر wrangler.'],
    ['وش المفتاح؟', 'المفتاح sk-abcdef1234567890abcdef انسخه ولا تشاركه.'],
  ])
  const recap = buildSessionRecap(session)
  assert.ok(recap, 'recap must build')
  assert.equal(recap.sessionId, 's1')
  assert.equal(recap.title, 'نشر الموقع على Cloudflare')
  assert.equal(recap.questions.length, 2)
  assert.ok(recap.questions[1].includes('وش المفتاح'))
  assert.ok(recap.lastAnswer.includes('المفتاح'), 'last answer is captured')
  assert.equal(recap.lastAnswer.includes('sk-abcdef1234567890abcdef'), false, 'secrets must be redacted')
  assert.ok(recap.lastAnswer.includes('[redacted]'))
})

test('ذاكرة الجلسات: بلا نص صالح لا يُبنى سجل', () => {
  assert.equal(buildSessionRecap({ id: 'empty', title: 'x', messages: [] }), null)
  assert.equal(
    buildSessionRecap({ id: 'blank', title: 'x', messages: [{ role: 'user', content: '   ' }] }),
    null
  )
})

test('ذاكرة الجلسات: الحفظ والاسترجاع والاستبعاد والحذف', () => {
  clearSessionRecaps()
  assert.deepEqual(loadSessionRecaps(), [])
  saveSessionRecap(
    buildSessionRecap(
      makeSession(
        's1',
        'نشر الموقع على Cloudflare',
        [['خطة النشر؟', 'Cloudflare Workers عبر wrangler']],
        1000
      )
    )
  )
  recordSessionRecap(
    makeSession('s2', 'وصفة قهوة', [['كيف أسوي قهوة مختصة؟', 'استخدم 18 غرام لكل 300 مل']], 2000)
  )
  recordSessionRecap(
    makeSession('s3', 'إعادة تصميم الشعار', [['اقترح ألوان للشعار', 'أزرق وبرتقالي']], 3000)
  )
  assert.equal(loadSessionRecaps().length, 3)
  assert.ok(JSON.parse(localStorage.getItem(SESSION_MEMORY_KEY)).length === 3, 'persisted to localStorage')

  const hits = retrieveSessionRecaps('كيف كانت خطة نشر الموقع على cloudflare؟', { limit: 2 })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].sessionId, 's1')

  const excluded = retrieveSessionRecaps('نشر الموقع على Cloudflare', { excludeSessionId: 's1' })
  assert.equal(excluded.some((recap) => recap.sessionId === 's1'), false, 'current session excluded')

  deleteSessionRecap('s2')
  assert.equal(loadSessionRecaps().some((recap) => recap.sessionId === 's2'), false)
  clearSessionRecaps()
  assert.equal(loadSessionRecaps().length, 0)
})

test('ذاكرة الجلسات: كشف السؤال عن الجولة السابقة (عربي/إنجليزي/صيني)', () => {
  for (const text of [
    'شنوا اخر شي تكلمنا فيه في الجوله السابقه',
    'وش كنا نتكلم عنه قبل؟',
    'تتذكر محادثتنا السابقة؟',
    'المرة السابقة وش سوينا',
    'What did we talk about in the previous session?',
    'Last time we discussed the deployment plan',
    '上次我们聊了什么？',
  ]) {
    assert.equal(isPastConversationQuery(text), true, `must detect: ${text}`)
  }
  for (const text of [
    'اكتب لي دالة جافاسكربت تحسب المجموع',
    'اشرح لي الفرق بين SSE و WebSocket',
    'Write a TypeScript function to sort numbers',
    '帮我写一个排序函数',
  ]) {
    assert.equal(isPastConversationQuery(text), false, `must not detect: ${text}`)
  }
})

test('ذاكرة الجلسات: سؤال عن السابق يحقن سجلات الجلسات مع تعليمات مباشرة', () => {
  clearSessionRecaps()
  saveSessionRecap(
    buildSessionRecap(
      makeSession(
        'old-1',
        'نشر الموقع على Cloudflare',
        [
          ['نبي ننشر الموقع', 'الخطة: Worker على Cloudflare.'],
          ['وبعدها وش؟', 'نربط الدومين ثم نختبر /healthz.'],
        ],
        3000
      )
    )
  )
  saveSessionRecap(
    buildSessionRecap(
      makeSession('old-2', 'وصفة قهوة', [['كيف أسوي قهوة؟', '18 جرام لكل 300 مل']], 2000)
    )
  )
  const prompt = buildSessionMemoryPrompt('شنوا اخر شي تكلمنا فيه في الجوله السابقه', {
    currentSessionId: 'current',
  })
  assert.ok(prompt, 'prompt must be built')
  assert.ok(prompt.includes('PAST CONVERSATION MEMORY'))
  assert.ok(prompt.includes('نشر الموقع على Cloudflare'), 'latest session must be included when no keyword match')
  assert.ok(prompt.includes('نربط الدومين ثم نختبر /healthz'), 'last answer must be included')
  assert.ok(prompt.includes('Do not say you lack access to earlier sessions'))
  assert.equal(prompt.includes('وصفة قهوة'), false, 'only the top recap(s) are injected')
  clearSessionRecaps()
})

test('ذاكرة الجلسات: بلا سجلات سابقة يعترف بذلك بصدق بلا اختلاق', () => {
  clearSessionRecaps()
  const prompt = buildSessionMemoryPrompt('وش تكلمنا فيه الجلسة السابقة؟')
  assert.ok(prompt && prompt.includes('no earlier session records'))
  assert.ok(prompt.includes('Tell the user plainly'))
})

test('ذاكرة الجلسات: الجلسة الجديدة تحقن استمرارية خفيفة من أحدث الجلسات', () => {
  clearSessionRecaps()
  saveSessionRecap(buildSessionRecap(makeSession('old-1', 'مشروع النشر', [['وش خطتنا؟', 'Cloudflare']], 1000)))
  saveSessionRecap(buildSessionRecap(makeSession('old-2', 'تصميم الواجهة', [['اللون المفضل؟', 'أزرق']], 2000)))
  const prompt = buildSessionMemoryPrompt('هلا', { currentSessionId: 'old-2', freshSession: true })
  assert.ok(prompt && prompt.includes('RECENT CONVERSATIONS'))
  assert.ok(prompt.includes('مشروع النشر'))
  assert.equal(prompt.includes('تصميم الواجهة'), false, 'current session excluded from recents')
  clearSessionRecaps()
})

test('ذاكرة الجلسات: الاسترجاع العادي يحقن جلسة مرتبطة فقط عند وجود صلة', () => {
  clearSessionRecaps()
  saveSessionRecap(buildSessionRecap(makeSession('old-1', 'نشر الموقع على Cloudflare', [['خطة النشر؟', 'Workers']], 1000)))
  const related = buildSessionMemoryPrompt('أكمل خطوات نشر الموقع على Cloudflare', { currentSessionId: 'now' })
  assert.ok(related && related.includes('RELATED PAST CONVERSATIONS'))
  assert.ok(related.includes('نشر الموقع على Cloudflare'))
  const unrelated = buildSessionMemoryPrompt('اشرح الحمض النووي', { currentSessionId: 'now' })
  assert.equal(unrelated, undefined, 'no recap injected when the topic is unrelated')
  clearSessionRecaps()
})

test('وحدة السياسة: الاسترجاع المشروع لا يُشطب ويبقى منع الآلية الداخلية', () => {
  const arabic = responsePolicy.screenReplyText('في محادثتنا السابقة تحدثنا عن نشر الموقع على Cloudflare.')
  assert.ok(
    arabic.text.includes('في محادثتنا السابقة'),
    'natural recall phrase must survive the screen'
  )
  const english = responsePolicy.screenReplyText('In our previous conversation we discussed deployment on Workers.')
  assert.ok(english.text.includes('In our previous conversation'), 'English recall phrase survives')
  const leak = responsePolicy.screenReplyText('Based on my stored information, you like dark mode.')
  assert.equal(leak.text.includes('Based on my stored information'), false, 'storage mechanism is still stripped')
  const policy = responsePolicy.RESPONSE_POLICY_EN
  assert.ok(policy.toLowerCase().includes('in our previous conversation'))
  assert.ok(policy.includes('Never claim you lack earlier-session content'))
  assert.equal(/previous conversations/.test(policy), false, 'no blanket ban on discussing previous sessions')
})

test('البرومبت: وحدتا الاستمرارية وجودة الكتابة تُركَّبان بلا تجاوز الميزانية', () => {
  const { report, text } = compose.composeSystemPrompt({ responseShape: 'detailed', toolsEnabled: true })
  assert.ok(report.included.includes('CONTINUITY_MEMORY'), 'CONTINUITY_MEMORY must be composed')
  assert.ok(report.included.includes('WRITING_QUALITY'), 'WRITING_QUALITY must be composed')
  assert.ok(text.includes('<continuity_memory>'))
  assert.ok(text.includes('<writing_quality>'))
  assert.ok(!report.overBudget, `prompt is over budget: ${report.tokens}/${report.budgetTokens}`)
})

test('الأسلاك: الذاكرة الجديدة موصولة والقديمة النمطية محذوفة وكروت الترحيب الحمراء أُزيلت', () => {
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('recordSessionRecap('), 'reply completion records a session recap')
  assert.ok(stream.includes('extractAndStoreMemories('), 'model-based fact extraction stays')
  assert.equal(stream.includes('extractFromUserMessage'), false, 'old regex extraction removed from stream')
  assert.equal(stream.includes('extractFromAssistantReply'), false, 'old regex extraction removed from stream')

  const store = read('src/services/memory/store.ts')
  assert.equal(store.includes('extractFromUserMessage'), false, 'old regex extractor deleted from the bank')
  assert.equal(store.includes('PREFERENCE_PATTERNS'), false, 'old heuristic patterns deleted')

  const context = read('src/services/chat/store/stream/context.ts')
  assert.ok(context.includes('buildSessionMemoryPrompt'), 'turn context injects session memory')

  const catalog = read('src/services/tools/catalog/memory.ts')
  assert.ok(catalog.includes('retrieveSessionRecaps'), 'memory_search returns past conversation records')

  const db = read('src/services/chat/db.ts')
  assert.ok(db.includes("'sessionMemory'"), 'IndexedDB store for session recaps exists')

  const sessions = read('src/services/chat/store/sessions.ts')
  assert.ok(sessions.includes('deleteSessionRecap') && sessions.includes('clearSessionRecaps'))

  const welcome = read('src/components/session/Welcome.tsx')
  assert.equal(welcome.includes('WELCOME_CARDS'), false, 'welcome suggestion cards removed')
  assert.equal(welcome.includes('welcomeCardWebsite'), false, 'welcome card keys removed')
  const i18n = read('src/i18n/en.ts')
  assert.equal(i18n.includes('welcomeCardWebsite'), false, 'welcome card translations removed')

  const nav = read('src/services/nav.ts')
  assert.ok(nav.includes('SETTINGS_DIRECT_ROUTES'), 'direct settings aliases exist')
  assert.ok(nav.includes("memory: 'memory'") && nav.includes("usage: 'usage'") && nav.includes("account: 'profile'"))
  assert.ok(nav.includes("plugins: 'plugins'"), '/plugins alias exists')

  // v3.10 — the memory page is the ChatGPT-style summaries list (owner order);
  // recalled conversations still work in chat through buildSessionMemoryPrompt.
  const turnContext = read('src/services/chat/store/stream/context.ts')
  assert.ok(turnContext.includes('buildSessionMemoryPrompt'), 'turn context still recalls past conversations')
})
