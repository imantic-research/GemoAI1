#!/usr/bin/env node
/**
 * Gemo v1.18.0 — IdbAdapter Store Gate（بوابة التخزين الأساسي + إثبات التوصيل）:
 *  1) عقود المحولات الثلاثة على IdbLike مزيف (خريطة داخلية): قراءة/كتابة/فساد/فراغ.
 *  2) الترحيل legacy→idb: العدد والصيغة وبقاء المصدر مقروءًا للتراجع.
 *  3) الدمج بالمعرّف عند الترطيب: الأحدث فوزًا / الأساس بالتساوي / pinned يفوز.
 *  4) محاكاة تسلسل الإقلاع الكامل (هجرة → دمج مع كتابات لاحقة → ترسيخ) بقطع
 *     store.ts النقية نفسها.
 *  5) إثبات التوصيل في مصادر الإنتاج (النقاط الخمس + v12 + الكتابة عبرية + المرآة).
 * 运行：node scripts/test-idb.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

const { memoryAdapters, memoryStore } = await buildAndGet()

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

/** IdbLike مزيف — نفس العقد بلا متصفح */
const fakeIdb = () => {
  const stores = new Map()
  return {
    get: async (store, key) => stores.get(store)?.get(key),
    put: async (store, value, key) => {
      if (!stores.has(store)) stores.set(store, new Map())
      stores.get(store).set(key, value)
      return key
    },
    _dump: (store) => stores.get(store)?.get('bank'),
  }
}

const entry = (id, lastUsedAt, extra = {}) => ({
  id,
  content: `content ${id} — a long enough factual statement`,
  category: 'summary',
  createdAt: 1000,
  lastUsedAt,
  useCount: 1,
  baseScore: 0.6,
  source: 'auto',
  layer: 'semantic',
  ...extra,
})

// ============ 1) عقود createIdbAdapter على IdbLike مزيف ============
{
  const db = fakeIdb()
  const adapter = memoryAdapters.createIdbAdapter(db)
  check('I1 idb adapter id', adapter.id === 'idb-v1.18')
  check('I2 empty load → null', (await adapter.load()) === null)
  const bank = { format: 'v1.18-idb', entries: [entry('mem_1', 5000), entry('mem_2', 4000)] }
  await adapter.save(bank)
  const loaded = await adapter.load()
  check('I3 roundtrip preserves entries', loaded.entries.length === 2 && loaded.entries[0].id === 'mem_1' && loaded.entries[1].id === 'mem_2')
  check('I4 stored as {format,entries} JSON under bank', (() => {
    const raw = JSON.parse(db._dump('memoryEntries'))
    return Array.isArray(raw.entries) && raw.format === 'v1.18-idb'
  })())
  db.put('memoryEntries', 'not-json{', 'bank')
  check('I5 corrupted bank → null (safe)', (await adapter.load()) === null)
}

// ============ 2) المحول القائم — توافق بايت ببايت مع صيغة v1.17 ============
{
  const shim = globalThis.localStorage
  shim.store.clear()
  const legacy = memoryAdapters.createLocalStorageAdapter(shim)
  check('L1 legacy adapter id', legacy.id === 'localstorage-legacy')
  check('L2 empty → null', (await legacy.load()) === null)
  await legacy.save({ format: 'v1.17-localstorage', entries: [entry('mem_l1', 900)] })
  check('L3 save writes plain array (v1.17 byte format)', Array.isArray(JSON.parse(shim.store.get('gemocode:memory-bank'))))
  check('L4 load reads plain array', (await legacy.load()).entries[0].id === 'mem_l1')
  shim.store.set('gemocode:memory-bank', '{broken')
  check('L5 corrupted legacy → null', (await legacy.load()) === null)
}

// ============ 3) الترحيل legacy→idb (المصدر يبقى للتراجع) ============
{
  const shim = globalThis.localStorage
  shim.store.clear()
  const db = fakeIdb()
  await memoryAdapters.createLocalStorageAdapter(shim).save({
    format: 'v1.17-localstorage',
    entries: [entry('mem_m1', 800), entry('mem_m2', 700)],
  })
  const { moved, format } = await memoryAdapters.migrateBank(
    memoryAdapters.createLocalStorageAdapter(shim),
    memoryAdapters.createIdbAdapter(db)
  )
  check('M1 migrate moves all entries', moved === 2, `moved=${moved}`)
  check('M2 migrated format = v1.18-idb', format === 'v1.18-idb')
  check('M3 destination holds both', (await memoryAdapters.createIdbAdapter(db).load()).entries.length === 2)
  check('M4 source preserved for rollback', Array.isArray(JSON.parse(shim.store.get('gemocode:memory-bank'))) && JSON.parse(shim.store.get('gemocode:memory-bank')).length === 2)
  const empty = await memoryAdapters.migrateBank(memoryAdapters.createInMemoryAdapter(), memoryAdapters.createIdbAdapter(fakeIdb()))
  check('M5 empty source → moved 0', empty.moved === 0)
}

// ============ 4) الدمج بالمعرّف عند الترطيب ============
{
  const primary = [entry('a', 5000), entry('b', 3000), entry('p1', 1000, { pinned: true })]
  const shadow = [entry('a', 9000, { content: 'content a — newer shadow wins by freshness' }), entry('c', 7000), entry('s1', 2000, { pinned: true })]
  const merged = memoryAdapters.mergeBankEntries(primary, shadow)
  const ids = merged.map((e) => e.id)
  check('G1 union of both banks (3+3 with shared id a)', ids.length === 5 && ids.includes('c') && ids.includes('p1') && ids.includes('s1') && ids.includes('b'))
  check('G2 newer lastUsedAt wins on clash', merged.find((e) => e.id === 'a').lastUsedAt === 9000)
  const tie = memoryAdapters.mergeBankEntries([entry('t', 5000, { content: 'PRIMARY' })], [entry('t', 5000, { content: 'SHADOW' })])
  check('G3 primary wins exact tie', tie[0].content === 'PRIMARY')
  const pin = memoryAdapters.mergeBankEntries([entry('x', 1000, { pinned: true })], [entry('x', 99000)])
  check('G4 pinned beats newer non-pinned', pin[0].pinned === true)
  const both = memoryAdapters.mergeBankEntries([entry('y', 1000, { pinned: true })], [entry('y', 5000, { pinned: true })])
  check('G5 both pinned → newer wins', both[0].lastUsedAt === 5000)
  const sorted = memoryAdapters.mergeBankEntries([entry('o1', 100)], [entry('o2', 900)]).map((e) => e.lastUsedAt)
  check('G6 result sorted newest-first', sorted[0] === 900 && sorted[1] === 100)
}

// ============ 5) محاكاة الإقلاع الكاملة بقطع store.ts النقية ============
{
  const shim = globalThis.localStorage
  shim.store.clear()
  shim.store.set('gemocode:memory-bank', JSON.stringify([entry('mem_old1', 800), entry('mem_old2', 700)]))
  const db = fakeIdb()
  const idbAdapter = memoryAdapters.createIdbAdapter(db)
  // (أ) أساس فارغ → هجرة البنك القديم
  const { moved } = await memoryAdapters.migrateBank(memoryAdapters.createLocalStorageAdapter(shim), idbAdapter)
  // (ب) كتابات محلية أسبقت اكتمال الترطيب (كما يفعل persist قبل وصول الأساس)
  memoryStore.useMemoryBank.setState({ entries: [...memoryStore.useMemoryBank.getState().entries, entry('mem_fresh', 9500)] })
  // (ج) الترطيب: بنك الأساس + دمج اللاحقات + ترسيخ (نفس منطق hydrateBankFromIdb)
  const bank = await idbAdapter.load()
  const merged = memoryAdapters.mergeBankEntries(bank.entries, memoryStore.useMemoryBank.getState().entries)
  await idbAdapter.save({ format: 'v1.18-idb', entries: merged.slice(0, 200) })
  check('H1 migration + fresh-write merge counts', moved === 2 && merged.length === 3, `moved=${moved} merged=${merged.length}`)
  const final = await idbAdapter.load()
  check('H2 idb bank adopted with all 3', final.entries.length === 3 && final.entries.some((e) => e.id === 'mem_fresh') && final.entries.some((e) => e.id === 'mem_old1'))
  check('H3 rollback source still intact', JSON.parse(shim.store.get('gemocode:memory-bank')).length === 2)
}

// ============ 6) إثبات التوصيل في مصادر الإنتاج (البوابة الهيكلية) ============
{
  const stream = readFileSync(resolve(root, 'src/services/chat/store/stream.ts'), 'utf8')
  const publishes = (stream.match(/cognitiveBus\.publish\(/g) ?? []).length
  check('W1 exactly 5 publish call sites in stream.ts', publishes === 5, `sites=${publishes}`)
  check('W2 five labelled points present', ['1/5 · route', '2/5 · tool', '3/5 · judge', '4/5 · memory', '5/5 · task'].every((m) => stream.includes(m)))
  check('W3 route uses real decision', stream.includes('cognitiveBus.publish(routeEvent({ mode: engineDecision'))
  check('W4 tool uses real ok + measured ms', stream.includes('toolDoneEvent(name, result.ok, Date.now() - execStartedAt, sessionId)'))
  check('W5 memory writes go through rememberTraced (no bare addMemory left)', (stream.match(/\baddMemory\(/g) ?? []).length === 0 && (stream.match(/rememberTraced\(/g) ?? []).length >= 3)
  check('W6 task settle covers all statuses', stream.includes('cognitiveBus.publish(taskSettleEvent(sessionId, reply.status))'))
  const store = readFileSync(resolve(root, 'src/services/memory/store.ts'), 'utf8')
  check('W7 persist writes through to idb', store.includes('writeThroughIdb(next)') && store.includes('void hydrateBankFromIdb()'))
  check('W8 addMemory contract unchanged (wrapper over detailed)', store.includes('addMemoryDetailed(content, category, options).status'))
  const db = readFileSync(resolve(root, 'src/services/chat/db.ts'), 'utf8')
  check('W9 schema v12 with memoryEntries store', db.includes('const DB_VERSION = 12') && db.includes("db.createObjectStore('memoryEntries')") && db.includes('getMemoryIdb'))
  const main = readFileSync(resolve(root, 'src/main.tsx'), 'utf8')
  check('W10 bus diagnostic mirror exposed', main.includes('__gemoBus'))
}

console.log(`\n=== idb store gate: PASS / total: ${passed} / ${passed + failed} ===`)
if (failed > 0) {
  process.exit(1)
}
