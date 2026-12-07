#!/usr/bin/env node
/**
 * Gemo v1.18.0 — governed self-improvement（التحسين الذاتي المُدار）单元测试：
 * experiments（سجل التجارب: حد 20 نشطة + وضع ظل بلا أثر + مقارنة مقاسة）·
 * promotion（القناة الواحدة: آلي لغير السلوكي عند تفوق بلا انحدار، السلوكي بموافقة
 * المالك حصرًا، الانحدار يرفض فورًا، التراجع يحفظ النسخ）· benchmarks（بوابة
 * الأداء: زمن/درجة مقابل خط الأساس مع هوامش الوثيقة）.
 * 运行：node scripts/test-evolution.mjs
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

const { evolutionExperiments: ex, evolutionPromotion: pr, evolutionBenchmarks: bm } = await buildAndGet()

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

// ============ 1. سجل التجارب (وضع الظل) ============
{
  const store = ex.createExperimentStore()
  check('تجارب: الحد المعلن 20 نشطة', ex.MAX_ACTIVE_EXPERIMENTS === 20)

  const bad = store.create({ hypothesis: 'قصير', target: 'search-template', variantKey: 'tpl#2' })
  check('تجارب: فرضية قصيرة جدًا مرفوضة', bad.ok === false && bad.error === 'bad_input')

  const e1 = store.create({ hypothesis: 'قالب البحث الجديد يرفع التغطية في الاستعلامات العربية', target: 'search-template', variantKey: 'search-tpl-v2' })
  check('تجارب: إنشاء تجربة draft', e1.ok && e1.experiment.status === 'draft')

  check('تجارب: قياس قبل دخول الظل مرفوض', store.recordShadowResult(e1.experiment.id, 0.7, 0.8, 10).ok === false)
  check('تجارب: الدخول لوضع الظل من draft فقط', store.startShadow(e1.experiment.id) === true && store.startShadow(e1.experiment.id) === false)

  const measured = store.recordShadowResult(e1.experiment.id, 0.70, 0.78, 40)
  check('تجارب: نتيجة ظل مسجلة بالفرق', measured.ok && Math.abs(measured.delta - 0.08) < 1e-9)
  check('تجارب: الحالة measured بعد القياس', store.get(e1.experiment.id).status === 'measured' && store.get(e1.experiment.id).cases === 40)

  check('تجارب: قياس بدرجات غير رقمية مرفوض', (() => {
    const e2 = store.create({ hypothesis: 'تجربة أخرى لاختبار حراسة الدخل الرقمي هنا', target: 'retrieval-weight', variantKey: 'w#9' })
    store.startShadow(e2.experiment.id)
    return store.recordShadowResult(e2.experiment.id, NaN, 0.9, 10).ok === false && store.recordShadowResult(e2.experiment.id, 0.5, 0.9, 0).ok === false
  })())

  const cmp = ex.shadowCompare([0.6, 0.7, 0.8], [0.7, 0.75, 0.85])
  check('تجارب: shadowCompare متوسطات وفرق محسوبان', cmp.ok && Math.abs(cmp.baseline - 0.7) < 1e-9 && Math.abs(cmp.delta - 1 / 15) < 1e-9)
  check('تجارب: shadowCompare بطول غير متطابق → لا يقاس', ex.shadowCompare([0.5], [0.5, 0.6]).ok === false)

  // سقف 20 نشطة
  const capped = ex.createExperimentStore()
  let limitHit = false
  for (let i = 0; i < 22; i += 1) {
    const r = capped.create({ hypothesis: `فرضية رقم ${i} لاختبار سقف التجارب النشطة بدقة`, target: 'tool-description', variantKey: `v${i}` })
    if (!r.ok && r.error === 'limit_reached') {
      limitHit = true
      break
    }
  }
  check('تجارب: السقف 20 نشطة يُطبق فعليًا', limitHit)
}

// ============ 2. سياسة الترويج ودفتر التراجع ============
{
  const ledger = pr.createPromotionLedger()
  const experiment = { id: 'exp_1', hypothesis: 'h', target: 'search-template', mode: 'shadow', variantKey: 'v', createdAt: 0, status: 'measured', cases: 40, delta: 0.06 }

  // غير سلوكي + تفوق مقاس بلا انحدار → ترويج آلي
  const auto = ledger.promote(experiment, { key: 'search-tpl-v2', behavioral: false, currentValue: 'tpl-v1' }, 'tpl-v2', { delta: 0.06, subScores: [{ label: 'coverage', delta: 0.06 }, { label: 'latency', delta: 0.01 }] })
  check('ترويج: غير سلوكي بتفوق واضح → promoted_auto', auto.verdict === 'promoted_auto' && auto.promotedValue === 'tpl-v2' && auto.previousValue === 'tpl-v1')

  // انحدار في مؤشر فرعي → رفض فوري حتى لو المجموع موجب
  const regressed = ledger.promote(experiment, { key: 'retrieval-w', behavioral: false, currentValue: 1 }, 2, { delta: 0.05, subScores: [{ label: 'precision', delta: -0.05 }] })
  check('ترويج: الانحدار يرفض فورًا (بوابة الأداء)', regressed.verdict === 'rejected_regression' && regressed.promotedValue === regressed.previousValue)

  // غير سلوكي بفرق ضعيف → رفض العتبة
  const weak = ledger.promote(experiment, { key: 'weak-key', behavioral: false, currentValue: 1 }, 2, { delta: 0.01, subScores: [{ label: 'x', delta: 0.01 }] })
  check('ترويج: الفرق تحت العتبة 0.03 → rejected_weak_delta', weak.verdict === 'rejected_weak_delta')

  // سلوكي بلا موافقة → بوابة المالك (Bounded Autonomy)
  const gated = ledger.promote(experiment, { key: 'behavioral-key', behavioral: true, currentValue: 'old-prompt' }, 'new-prompt', { delta: 0.09, subScores: [{ label: 'quality', delta: 0.09 }] })
  check('ترويج: السلوكي بلا موافقة → rejected_owner_gate', gated.verdict === 'rejected_owner_gate')

  // سلوكي بموافقة صريحة → approved_by_owner
  const approved = ledger.promote(experiment, { key: 'behavioral-key', behavioral: true, currentValue: 'old-prompt' }, 'new-prompt', { delta: 0.09, subScores: [{ label: 'quality', delta: 0.09 }] }, { ownerApproved: true })
  check('ترويج: السلوكي بموافقة المالك → approved_by_owner', approved.verdict === 'approved_by_owner')

  // التراجع يعيد النسخة السابقة
  const rb = ledger.rollback('behavioral-key')
  check('تراجع: يعيد القيمة السابقة بسجل كامل', rb !== null && rb.promotedValue === 'old-prompt' && rb.previousValue === 'new-prompt' && rb.note.includes('rollback'))
  check('تراجع: مفتاح بلا ترويج → null بصدق', ledger.rollback('never-promoted') === null)

  // الدفتر يحفظ كل القرارات (الرفض أيضًا — شفافية كاملة): 5 ترويج + 1 تراجع
  check('دفتر: التاريخ كامل بالرفض والقبول (6 قرارات)', ledger.history().length === 6 && ledger.history('behavioral-key').length === 3)
}

// ============ 3. بوابة القياس المستمر ============
{
  check('قياس: صناع الخط الأساس من أرقام الوثيقة', (() => {
    const c = bm.retrievalLatencyCase(() => 0.04)
    return c.baseline === 0.04 && c.tolerance === 59.96
  })())

  const report = await bm.runBenchmarks([
    bm.retrievalLatencyCase(() => 12),
    bm.policyCheckLatencyCase(() => 0.03),
    bm.goldenScoreCase('intent-gold', () => 0.96, 0.9),
  ])
  check('قياس: كل الحالات تُشغَّل والتقرير كامل', report.results.length === 3)
  check('قياس: اجتياز عند التطابق', report.pass === true && report.regressions.length === 0)

  const failing = await bm.runBenchmarks([
    bm.retrievalLatencyCase(() => 75), // فوق سقف 60ms
    bm.goldenScoreCase('score-drop', () => 0.85, 0.9), // درجة تحت الأساس بهامش
  ])
  check('قياس: تجاوز سقف الزمن → انحدار موثق', failing.regressions.includes('retrieval-200-entries'))
  check('قياس: هبوط الدرجة → انحدار وفشل البوابة', failing.regressions.includes('score-drop') && failing.pass === false)

  const thrown = await bm.runBenchmarks([
    { label: 'explodes', kind: 'score', baseline: 0.5, tolerance: 0.1, run: () => { throw new Error('boom') } },
  ])
  check('قياس: استثناء داخل القياس → فشل موثق بلا انهيار', thrown.pass === false && thrown.results[0].note.includes('boom'))
}

console.log(`\n=== التحسين الذاتي المُدار v1.18.0：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
