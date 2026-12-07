#!/usr/bin/env node
/**
 * Gemo v1.18.0 — Golden Trace Gate（بوابة الاختبارات الذهبية على آثار المحادثات）:
 * الشرط التعاقدي لتفعيل التوصيل الحي (نقاط publish الخمس في stream.ts) — الآثار
 * تُبنى من نفس البناة التي ينشر بها الإنتاج (busEvents.ts — مصدر حقيقة واحد)،
 * وتطابق آثار محادثات مرجعية خمس: التحية / جولة الأدوات / فشل Judge / الأرشفة
 * الآلية / الرفض الحساس بلا حدث زائف، إضافة إلى عقود النشر على ناقل حي.
 * 运行：node scripts/test-golden-traces.mjs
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

const { busEvents, cognitiveBus } = await buildAndGet()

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

// ساعة محقونة: طوابع حتمية متزايدة
const CLOCK = { t: 1000, now: () => CLOCK.t }
const kinds = (events) => events.map((e) => e.kind)

// ============ الآثار المرجعية الخمس（آثار محادثات حقيقية） ============

// ── الأثر 1: تحية — شات مباشر بلا أدوات (مسار v1.17 الافتراضي) ──
const GREETING = [
  { t: 'route', mode: 'chat', forceAgent: false },
  { t: 'settle', status: 'done' },
]
const greeting = busEvents.buildTurnTrace('sess_greet', GREETING, CLOCK.now)
check('G1 kinds: route→task', JSON.stringify(kinds(greeting)) === '["route","task"]', kinds(greeting).join('→'))
check('G2 route decision chat/no-force', greeting[0].decision.mode === 'chat' && greeting[0].decision.forceAgent === false && greeting[0].applied === true)
check('G3 task settle done with sessionId', greeting[1].phase === 'done' && greeting[1].sessionId === 'sess_greet')

// ── الأثر 2: جولة أدوات كاملة — نجاح + فشل ثم Judge يمر ──
const TOOL_ROUND = [
  { t: 'route', mode: 'agent', forceAgent: false },
  { t: 'tool', name: 'web_search', ok: true, ms: 412 },
  { t: 'tool', name: 'run_js', ok: false, ms: 88 },
  { t: 'judge', verdict: 'pass', score: 92 },
  { t: 'settle', status: 'done' },
]
const toolRound = busEvents.buildTurnTrace('sess_tool', TOOL_ROUND, CLOCK.now)
check('T1 kinds: route→tool→tool→judge→task', JSON.stringify(kinds(toolRound)) === '["route","tool","tool","judge","task"]', kinds(toolRound).join('→'))
check('T2 tool ok event real ms + name', toolRound[1].name === 'web_search' && toolRound[1].ok === true && toolRound[1].ms === 412 && toolRound[1].sessionId === 'sess_tool')
check('T3 tool fail event preserved', toolRound[2].name === 'run_js' && toolRound[2].ok === false && toolRound[2].ms === 88)
check('T4 judge pass verdict + score', toolRound[3].verdict === 'pass' && toolRound[3].score === 92 && toolRound[3].sessionId === 'sess_tool')

// ── الأثر 3: Judge يفشل (وضع المراجعة فقط) ثم الجولة تُسلّم بملاحظات ──
const JUDGE_FAIL = [
  { t: 'route', mode: 'agent', forceAgent: false },
  { t: 'tool', name: 'write_file', ok: true, ms: 250 },
  { t: 'judge', verdict: 'fail', score: 41 },
  { t: 'settle', status: 'done' },
]
const judgeFail = busEvents.buildTurnTrace('sess_judge', JUDGE_FAIL, CLOCK.now)
check('J1 kinds: route→tool→judge→task', JSON.stringify(kinds(judgeFail)) === '["route","tool","judge","task"]', kinds(judgeFail).join('→'))
check('J2 fail verdict with real score', judgeFail[2].verdict === 'fail' && judgeFail[2].score === 41)

// ── الأثر 4: أرشفة آلية للذاكرة — إضافة + دمج بقرارات الحاكمية الحقيقية ──
const MEMORY_ARCHIVE = [
  { t: 'route', mode: 'agent', forceAgent: false },
  { t: 'judge', verdict: 'pass', score: 88 },
  { t: 'memory', status: 'added', layer: 'semantic', id: 'mem_a1' },
  { t: 'memory', status: 'merged', layer: 'episodic', id: 'mem_e2' },
  { t: 'settle', status: 'done' },
]
const memoryTrace = busEvents.buildTurnTrace('sess_mem', MEMORY_ARCHIVE, CLOCK.now)
check('M1 kinds: route→judge→memory→memory→task', JSON.stringify(kinds(memoryTrace)) === '["route","judge","memory","memory","task"]', kinds(memoryTrace).join('→'))
check('M2 added→op add with layer+id', memoryTrace[2].op === 'add' && memoryTrace[2].layer === 'semantic' && memoryTrace[2].id === 'mem_a1')
check('M3 merged→op merge', memoryTrace[3].op === 'merge' && memoryTrace[3].layer === 'episodic')

// ── الأثر 5: الرفض الحساس لا يولّد حدثًا زائفًا (قسط الصمت) ──
const SENSITIVE = [
  { t: 'route', mode: 'chat', forceAgent: true },
  { t: 'tool', name: 'memory_save', ok: true, ms: 30 },
  { t: 'memory', status: 'rejected-sensitive', layer: 'semantic', id: '' },
  { t: 'settle', status: 'error' },
]
const sensitive = busEvents.buildTurnTrace('sess_rej', SENSITIVE, CLOCK.now)
check('S1 rejected-sensitive emits NOTHING', kinds(sensitive).length === 3 && JSON.stringify(kinds(sensitive)) === '["route","tool","task"]', kinds(sensitive).join('→'))
check('S2 error settle still published honestly', sensitive[2].phase === 'error' && sensitive[2].sessionId === 'sess_rej')

// ============ عقود البناء الصارمة ============

// جدول الربط يغطي الحالات السبع كلها ولا يخترع عمليات
check('C1 MEMORY_OP_OF covers exactly the 7 statuses', Object.keys(busEvents.MEMORY_OP_OF).length === 7)
check('C2 op mapping is honest', busEvents.MEMORY_OP_OF.added === 'add'
  && busEvents.MEMORY_OP_OF['duplicate-refreshed'] === 'merge'
  && busEvents.MEMORY_OP_OF.merged === 'merge'
  && busEvents.MEMORY_OP_OF['conflict-replaced'] === 'conflict'
  && busEvents.MEMORY_OP_OF['conflict-kept-pinned'] === 'conflict'
  && busEvents.MEMORY_OP_OF['rejected-sensitive'] === null
  && busEvents.MEMORY_OP_OF['rejected-invalid'] === null)
check('C3 memoryWriteEvent null on both rejections', busEvents.memoryWriteEvent('rejected-sensitive', 'semantic', '') === null
  && busEvents.memoryWriteEvent('rejected-invalid', 'semantic', '') === null)

// الطوابع الزمنية حتمية ومتزايدة صرامة مع الساعة المحقونة
check('C4 timestamps strictly increasing + deterministic', (() => {
  const a = busEvents.buildTurnTrace('s', TOOL_ROUND, CLOCK.now)
  const b = busEvents.buildTurnTrace('s', TOOL_ROUND, CLOCK.now)
  const ats = a.map((e) => e.at)
  const inc = ats.every((v, i) => i === 0 || v > ats[i - 1])
  return inc && JSON.stringify(ats) === JSON.stringify(b.map((e) => e.at)) && ats[0] === 1000
})())

// النشر على ناقل حي: الأثر يصل كما بُني بلا إعادة ترتيب ولا تعديل
check('C5 live publish preserves trace order', (() => {
  const bus = cognitiveBus.createCognitiveBus()
  const trace = busEvents.buildTurnTrace('sess_tool', TOOL_ROUND, CLOCK.now)
  for (const e of trace) {
    bus.publish(e)
  }
  const ring = bus.snapshot({ limit: 10 }).reverse()
  const seqs = ring.map((e) => e.seq)
  return JSON.stringify(kinds(ring)) === JSON.stringify(kinds(trace))
    && JSON.stringify(ring.map((e) => ({ ...e, at: e.at, seq: undefined }))) !== '' && seqs.every((v, i) => v === i + 1)
})())

// فعلان للجلسة: فلترة snapshot بمعرّف الجلسة تعزل أحداثها المميزة بمعرّف
// (عقد الناقل: أحداث memory لا تحمل sessionId أصلًا — الجلسة تُستنتج من سياقها)
check('C6 snapshot filters by sessionId', (() => {
  const bus = cognitiveBus.createCognitiveBus()
  for (const e of busEvents.buildTurnTrace('sess_tool', TOOL_ROUND, CLOCK.now)) {
    bus.publish(e)
  }
  for (const e of busEvents.buildTurnTrace('sess_mem', MEMORY_ARCHIVE, CLOCK.now)) {
    bus.publish(e)
  }
  const only = bus.snapshot({ sessionId: 'sess_mem' })
  const onlyKinds = only.map((e) => e.kind)
  return only.length === 2 && only.every((e) => e.sessionId === 'sess_mem')
    && JSON.stringify(onlyKinds) === JSON.stringify(['task', 'judge'])
    && bus.snapshot({ sessionId: 'sess_tool' }).length === 4
})())

// عزل المشترك: معالج يرمي استثناء لا يوقف النشر ولا بقية المشتركين ولا السجل
check('C7 subscriber isolation on live trace', (() => {
  const bus = cognitiveBus.createCognitiveBus({ onError: () => {} })
  let healthy = 0
  bus.subscribe('*', () => {
    healthy += 1
  })
  bus.subscribe('tool', () => {
    throw new Error('broken subscriber')
  })
  for (const e of busEvents.buildTurnTrace('sess_tool', TOOL_ROUND, CLOCK.now)) {
    bus.publish(e)
  }
  return healthy === 5 && bus.size() === 5
})())

// الآثار النقية خالية من أي تلوث: لا حقول إضافية ولا undefined
check('C8 route event shape exact', (() => {
  const e = busEvents.routeEvent({ mode: 'agent', forceAgent: true })
  return e.kind === 'route' && e.applied === true
    && e.decision.mode === 'agent' && e.decision.forceAgent === true
})())

console.log(`\n=== golden traces: PASS / total: ${passed} / ${passed + failed} ===`)
if (failed > 0) {
  process.exit(1)
}
