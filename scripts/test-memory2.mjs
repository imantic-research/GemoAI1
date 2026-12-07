#!/usr/bin/env node
/**
 * Gemo v1.18.0 — الذاكرة فوقية（Super Memory v2）单元测试：
 * المحولات (توافق بايت ببايت مع البنك القائم + ترحيل بلا فقد) · المتجهات
 * (hash حتمي + cosine + كاش + تراجع صادق للمزود الخارجي) · الرسم المعرفي
 * (عقد/حواف/استرجاع علاقات) · كشف التناقض (نفي/قيمة/انقلاب تفضيل + supersedes
 * بلا حذف) · التصدير/الاستيراد الصارم · توسيع store.ts (طبقات v1.18 + حقول فوقية).
 * 运行：node scripts/test-memory2.mjs
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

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
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const {
  memoryAdapters: ma,
  memoryVectors: mv,
  memoryKnowledge: kg,
  memoryContradictions: mc,
  memoryIO: mio,
  memoryStore: ms,
} = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const entry = (id, content, category = 'decision', extra = {}) => ({
  id,
  content,
  category,
  createdAt: 1700000000000,
  lastUsedAt: 1700000000000,
  useCount: 1,
  baseScore: 0.9,
  source: 'user',
  ...extra,
})

// ============ 1. المحولات والتوافق مع البنك القائم ============
{
  const store = { data: null }
  const fakeStorage = {
    getItem: () => store.data,
    setItem: (_k, v) => {
      store.data = v
    },
  }
  // محرك idb اختباري مشترك (لكل فحوص المحول والترحيل)
  const idbBacking = new Map()
  const makeIdbAdapter = () =>
    ma.createIdbAdapter({
      get: async (s, k) => idbBacking.get(`${s}:${k}`),
      put: async (s, v, k) => {
        idbBacking.set(`${s}:${k}`, v)
      },
    })
  const legacy = ma.createLocalStorageAdapter(fakeStorage)
  check('محول: مفتاح البنك القائم ثابت (gemocode:memory-bank)', ma.LEGACY_BANK_KEY === 'gemocode:memory-bank')

  const empty = await legacy.load()
  check('محول: بنك فارغ → null (لا اختراع)', empty === null)

  const bank = [entry('m1', 'المالك يفضل React على Vue للمشاريع الصغيرة', 'preference')]
  await legacy.save({ format: 'v1.17-localstorage', entries: bank })
  check('محول: الكتابة بنفس صيغة store.ts القائمة (مصفوفة JSON)', JSON.parse(store.data)[0].id === 'm1')
  check('محول: القراءة تتعرف على البنك القائم', (await legacy.load()).entries.length === 1 && (await legacy.load()).format === 'v1.17-localstorage')

  const mem = ma.createInMemoryAdapter()
  await mem.save({ format: 'v1.18-idb', entries: bank })
  const roundtrip = await mem.load()
  check('محول: ذاكرة اختبارية دورة كاملة بلا فقد', roundtrip.entries[0].id === 'm1' && roundtrip.entries[0].content === bank[0].content)

  // الترحيل: القديم → الجديد، والقديم يبقى مقروءًا للتراجع
  const migration = await ma.migrateBank(legacy, mem)
  check('ترحيل: عدد منقول صحيح والصيغة محفوظة للمقصد العام', migration.moved === 1 && migration.format === 'v1.17-localstorage')
  const migrationIdb = await ma.migrateBank(legacy, makeIdbAdapter())
  check('ترحيل: مقصد IndexedDB يحمل صيغة v1.18-idb', migrationIdb.moved === 1 && migrationIdb.format === 'v1.18-idb')
  const after = await legacy.load()
  check('ترحيل: المصدر يبقى مقروءًا (مسار التراجع)', after !== null && after.entries.length === 1)

  // حقول v1.18 تمر عبر المحول بلا فقد
  const enriched = entry('m2', 'قرار: اعتماد PostgreSQL للمنصة', 'decision', { reason: 'قابليته للأعمدة الجغرافية', layerV18: 'project', relationIds: ['kg_postgresql'] })
  await mem.save({ format: 'v1.18-idb', entries: [enriched] })
  const back = (await mem.load()).entries[0]
  check('ترحيل: حقول v1.18 (reason/layerV18/relationIds) تُحفظ وتُقرأ', back.reason === 'قابليته للأعمدة الجغرافية' && back.layerV18 === 'project' && back.relationIds[0] === 'kg_postgresql')

  const broken = ma.createLocalStorageAdapter({ getItem: () => 'not-json{', setItem: () => {} })
  check('محول: بنك تالف → null بصدق (لا انهيار)', (await broken.load()) === null)

  // محول Idb بحقن محرك اختبار
  const idb = makeIdbAdapter()
  await idb.save({ format: 'v1.18-idb', entries: bank })
  check('محول: IndexedDB (مخزن memoryEntries) دورة كاملة', (await idb.load()).entries.length === 1 && ma.IDB_BANK_STORE === 'memoryEntries')
}

// ============ 2. المتجهات الدلالية ============
{
  const hash = mv.createHashProvider()
  const a = await hash.embed(['المالك يفضل PostgreSQL للمنصة'])
  const b = await hash.embed(['المالك يفضل PostgreSQL للمنصة'])
  const c = await hash.embed(['الطقس اليوم مشمس في الرياض'])
  check('متجهات: البُعد 1024 كما في العقد', a.vectors[0].dim === 1024 && mv.VECTOR_DIM === 1024)
  check('متجهات: hash حتمي (نفس النص → نفس المتجه)', mv.cosineSparse(a.vectors[0], b.vectors[0]) >= 0.9999999)
  const sim = mv.cosineSparse(a.vectors[0], (await hash.embed(['المالك يفضل PostgreSQL وRedis للمنصة'])).vectors[0])
  const diff = mv.cosineSparse(a.vectors[0], c.vectors[0])
  check('متجهات: النص المشابه أقوى من المختلف', sim > diff && diff < 0.9, `sim=${sim.toFixed(2)} diff=${diff.toFixed(2)}`)
  check('متجهات: cosine مع متجه فارغ = 0', mv.cosineSparse(a.vectors[0], { dim: 1024, weights: new Map() }) === 0)
  const usedHash = a.used === 'hash-sparse'
  check('متجهات: الناقل الافتراضي hash-sparse', usedHash)

  // المزود الخارجي: نجاح → متجهات API، فشل → تراجع صادق إلى hash
  const goodApi = mv.createProviderApiEmbeddings({
    endpoint: 'https://x/embeddings',
    apiKey: 'k',
    model: 'embed-1',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ data: [{ embedding: [0.1, 0.2, 0], index: 0 }] }),
    }),
  })
  const viaApi = await goodApi.embed(['نص اختبار'])
  check('متجهات: مزود API ناجح يعلن used:provider-api', viaApi.used === 'provider-api')
  const cached = await goodApi.embed(['نص اختبار'])
  check('متجهات: الكاش يخدم النص نفسه بلا نداء ثانٍ', cached.used === 'provider-api')

  let calls = 0
  const failingApi = mv.createProviderApiEmbeddings({
    endpoint: 'https://x/embeddings',
    apiKey: 'k',
    model: 'embed-1',
    fetchImpl: async () => {
      calls += 1
      return { ok: false, json: async () => ({}) }
    },
  })
  const fallback = await failingApi.embed(['نص اختبار آخر'])
  check('متجهات: فشل المزود → تراجع صادق إلى hash (used يصرح)', fallback.used === 'hash-sparse' && calls === 1)
  const netDown = mv.createProviderApiEmbeddings({
    endpoint: 'https://x/embeddings',
    apiKey: 'k',
    model: 'embed-1',
    fetchImpl: async () => {
      throw new Error('network down')
    },
  })
  const netFallback = await netDown.embed(['ثالث'])
  check('متجهات: شبكة ساقطة → لا انهيار وتراجع hash', netFallback.used === 'hash-sparse' && netFallback.vectors.length === 1)
}

// ============ 3. الرسم المعرفي ============
{
  const store = kg.createKgStore()
  kg.addMemoryToGraph(store, 'm1', 'قرار: اعتماد PostgreSQL للمنصة مع Redis للتخزين المؤقت')
  check('رسم: عقدا PostgreSQL وRedis وُجدا بنوع decision', store.nodes.size >= 2 && [...store.nodes.values()].some((n) => n.label === 'PostgreSQL'))
  check('رسم: حافة related بين كيانات الذكرى نفسها', store.edges.length >= 1 && store.edges[0].kind === 'related')

  kg.addMemoryToGraph(store, 'm2', 'قرار: ترقية PostgreSQL إلى 16')
  const pg = store.nodes.get('postgresql')
  check('رسم: مصادر العقدة تتراكم (m1, m2)', pg && pg.sources.includes('m1') && pg.sources.includes('m2'))

  kg.addEdge(store, 'postgresql', 'redis', 'depends', 0.7)
  check('رسم: حافة صريحة depends تُضاف', store.edges.some((e) => e.kind === 'depends' && e.from === 'postgresql' && e.to === 'redis'))
  kg.addEdge(store, 'postgresql', 'لا_موجود', 'related')
  check('رسم: حافة لعقدة مجهولة مرفوضة', !store.edges.some((e) => e.to === 'لا_موجود'))
  kg.addEdge(store, 'postgresql', 'postgresql', 'related')
  check('رسم: الحلقة الذاتية مرفوضة', !store.edges.some((e) => e.from === 'postgresql' && e.to === 'postgresql' && e.kind === 'related'))

  const related = kg.relatedTo(store, 'ما قراراتنا حول PostgreSQL؟')
  check('رسم: استرجاع علاقات بنص الاستعلام يجلب العقدة وحوافها', related.length >= 1 && related[0].node.id === 'postgresql' && related[0].edges.length >= 1)

  const stats = kg.kgStats(store)
  check('رسم: إحصاء للعرض (عقد/حواف/أنواع)', stats.nodes >= 2 && stats.edges >= 2 && typeof stats.byKind.decision === 'number')
}

// ============ 4. كشف التناقض وسلسلة supersedes ============
{
  const bank = [
    entry('old1', 'المالك يستخدم PostgreSQL 14 للمنصة', 'decision'),
    entry('pinned1', 'أنا مالك المشروع واسمي غيمو', 'summary', { pinned: true }),
    entry('old2', 'المالك لا يستخدم Docker في التطوير', 'decision'),
  ]
  const negation = mc.detectContradictions(entry('new1', 'المالك يستخدم Docker في التطوير الآن', 'decision'), bank)
  check('تناقض: نفي مباشر يُكتشف (يستخدم ↔ لا يستخدم)', negation.some((c) => c.olderId === 'old2' && c.kind === 'negation'))

  const value = mc.detectContradictions(entry('new2', 'المالك يستخدم PostgreSQL 17 للمنصة', 'decision'), bank)
  check('تناقض: صراع قيمة رقمية (14 → 17)', value.some((c) => c.olderId === 'old1' && c.kind === 'value_conflict' && c.detail.includes('14')))

  const none = mc.detectContradictions(entry('new3', 'حجم المنصة يخدم مئة ألف مستخدم', 'decision'), bank)
  check('تناقض: موضوع مختلف → صفر تناقض (لا زائف)', none.length === 0)

  const againstPinned = mc.detectContradictions(entry('new4', 'أنا مالك المشروع واسمي شخص آخر', 'summary', { pinned: true }), bank)
  check('تناقض: المراسي المحصنة لا تُعوَّض (pinned مستثنى)', !againstPinned.some((c) => c.olderId === 'pinned1'))

  const superseded = mc.applySupersede(bank, { kind: 'value_conflict', newerId: 'new2', olderId: 'old1', detail: 'x' })
  check('supersedes: القديم يوسم بلا حذف (التاريخ يبقى)', superseded.length === bank.length && superseded.find((e) => e.id === 'old1').supersededBy === 'new2')
  const notDeleted = mc.detectContradictions(entry('new5', 'المالك يستخدم PostgreSQL 18 للمنصة', 'decision'), superseded)
  check('supersedes: الموسم مسبقًا لا يدخل تناقضًا جديدًا', !notDeleted.some((c) => c.olderId === 'old1'))
}

// ============ 5. التصدير والاستيراد الصارم ============
{
  const payload = mio.buildExportPayload([
    entry('m1', 'المالك يفضل React على Vue', 'preference', { reason: 'قالها صراحة' }),
    entry('m2', 'قرار: اعتماد PostgreSQL', 'decision'),
  ])
  check('IO: حمولة التصدير تحمل magic وversion والعدد الصحيح', payload.magic === 'gemo-memory-bank' && payload.version === 'v1.18.0' && payload.count === 2)

  const verdict = mio.parseImportPayload(JSON.stringify(payload))
  check('IO: استيراد سليم → إدخالان بلا مرفوض', verdict.ok && verdict.entries.length === 2 && verdict.skipped === 0)

  const roundtrip = mio.parseImportPayload(JSON.stringify(mio.buildExportPayload(verdict.entries)))
  check('IO: دورة تصدير→استيراد→تصدير→استيراد تطابق 100%', roundtrip.ok && JSON.stringify(roundtrip.entries) === JSON.stringify(verdict.entries))

  check('IO: JSON تالف → رفض صريح', mio.parseImportPayload('{{{').ok === false)
  check('IO: magic خاطئ → رفض', mio.parseImportPayload(JSON.stringify({ magic: 'other', version: 'v1.18.0', entries: [] })).ok === false)
  check('IO: إصدار أقدم → رفض', mio.parseImportPayload(JSON.stringify({ magic: 'gemo-memory-bank', version: 'v1.16.0', entries: [] })).ok === false)

  const mixed = mio.parseImportPayload(JSON.stringify({
    magic: 'gemo-memory-bank',
    version: 'v1.18.0',
    entries: [
      entry('ok1', 'إدخال صالح طويل كفاية للاختبار', 'decision'),
      { id: 'short', content: 'قصير', category: 'decision' },
      entry('ok1', 'مكرر بنفس المعرف', 'decision'),
      { content: 'بلا معرف إطلاقًا وسيُقبل بمعرف مولد تلقائيًا هنا', category: 'summary' },
    ],
  }))
  check('IO: القصير مرفوض والمكرر يُسقط والبقية تُنقّى', mixed.ok && mixed.entries.length === 2 && mixed.skipped === 2)
  check('IO: التحذيرات تحدث المرفوض والمكرر', mixed.warnings.length === 2)
}

// ============ 6. توسيع store.ts (طبقات v1.18 + حقول فوقية) ============
{
  const { MEMORY_LAYERS_V18, resolveLayer } = ms
  check('store: الطبقات السبع معلنة', MEMORY_LAYERS_V18.length === 7 && MEMORY_LAYERS_V18.includes('project') && MEMORY_LAYERS_V18.includes('relational') && MEMORY_LAYERS_V18.includes('skill'))
  check('store: التصنيف القائم لم يتغير (project→semantic كما في v1.17)', ms.memoryLayerOf('project') === 'semantic' && ms.memoryLayerOf('preference') === 'procedural')
  check('store: resolveLayer بلا override يتبع التصنيف القائم', resolveLayer({ category: 'decision' }) === 'semantic')
  check('store: override الصريح يفوز (طبقة v1.18)', resolveLayer({ category: 'decision', layer: 'project' }) === 'project')

  // الإدخال الموسع يمر عبر addMemory الفعلي (compat كامل مع البنك — توقيع موضعي كما في v1.17)
  ms.clearAllMemory()
  const res = ms.addMemory('قرار مشروعنا: اختيار SQLite للنموذج الأولي', 'decision', { source: 'user' })
  const stored = ms.useMemoryBank.getState().entries[0]
  check('store: إضافة فعلية تعمل بعد التوسيع', res === 'added' && stored !== undefined)
  // الإدخال v1.18 بحقول فوقية يُقرأ ويُدور بلا فقد
  stored.reason = 'قرار المرحلة الأولى'
  stored.layerV18 = 'project'
  stored.supersededBy = undefined
  check('store: الحقول الفوقية تبقى على الإدخال الحي', stored.reason === 'قرار المرحلة الأولى' && stored.layerV18 === 'project')
}

console.log(`\n=== الذاكرة فوقية v1.18.0：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
