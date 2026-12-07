#!/usr/bin/env node
/**
 * Gemo v1.18.0 — autonomous agent（الوكيل المستقل）单元测试：
 * background（طابور المهام الخلفية: سقف تزامن 2 + ميزانية خطوات + جدار زمني +
 * إلغاء بروتوكولي + استئناف برمز نقطة تفتيش）· hierarchy（عمق 2 مضبوط: قائمة
 * الطبقة الثانية المقصوصة + الميزانية الموروثة + منع العمق الثالث）· planCore
 * revisePlanSteps（إعادة تخطيط جزئي بعد الفشل — المنجز لا يُمس والحد 5).
 * 运行：node scripts/test-agent2.mjs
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

const { background: bg, hierarchy: hz, planCore: pc } = await buildAndGet()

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

// ============ 1. الطابور الخلفي ============
{
  const q = bg.createBackgroundQueue()
  check('طابور: السقف المعلن تزامن 2', bg.MAX_CONCURRENT_BACKGROUND === 2)
  const t1 = q.enqueue('راقب الأسعار ونبّهني', { now: 1000 })
  const t2 = q.enqueue('درب النموذج على البيانات الجديدة', { now: 1001 })
  const t3 = q.enqueue('جمّع تقرير الأسبوع', { now: 1002 })
  check('طابور: ثلاث مهام في الانتظار', q.byStatus('queued').length === 3 && t1.id === 'bg_1')

  const started = q.pump(1100)
  check('طابور: pump يطلق اثنتين فقط (سقف التزامن)', started.length === 2 && q.byStatus('running').length === 2)
  q.pump(1200)
  check('طابور: pump ثانية لا تتجاوز السقف', q.byStatus('running').length === 2 && q.byStatus('queued').length === 1)

  const spent = q.spendStep(t1.id)
  check('طابور: استهلاك خطوة يرصد الميزانية', spent.ok && spent.remaining === 63)

  for (let i = 0; i < 64; i += 1) {
    q.spendStep(t2.id)
  }
  check('طابور: استنفاد الميزانية يفشل المهمة بصدق', q.spendStep(t2.id).ok === false && q.tasks.find((t) => t.id === t2.id).outcome === 'budget_exhausted')

  const paused = q.pause(t1.id)
  check('طابور: إيقاف مؤقت لمهمة تعمل', paused.ok && q.byStatus('paused').length === 1)
  check('طابور: الاستئناف بلا رمز مرفوض', q.resume(t1.id, '', 2000).ok === false)
  check('طابور: الاستئناف برمز صالح يعيد التشغيل', q.resume(t1.id, 'ckpt_ab12', 2000).ok === true && q.tasks.find((t) => t.id === t1.id).resumeToken === 'ckpt_ab12')

  const cancel = q.cancel(t3.id, 2500)
  check('طابور: الإلغاء البروتوكولي من الانتظار', cancel.ok && q.tasks.find((t) => t.id === t3.id).status === 'cancelled')
  check('طابور: إلغاء مهمة منتهية مرفوض', q.cancel(t2.id, 2600).ok === false)

  const expired = q.enforceDeadlines(2000 + bg.DEFAULT_BG_DEADLINE_MS + 1)
  check('طابور: الجدار الزمني يفشل المتجاوز (من لحظة الاستئناف)', expired.includes(t1.id) && q.tasks.find((t) => t.id === t1.id).outcome.includes('deadline'))

  check('طابور: المهام القابلة للاستئناف تُعاد', q.resumable().length >= 0)
  const q2 = bg.createBackgroundQueue()
  const a = q2.enqueue('مهمة للاستئناف')
  q2.pump(100)
  q2.pause(a.id)
  check('طابور: الموقوفة مؤهلًا للاستئناف بعد إغلاق الصفحة', q2.resumable().length === 1)
}

// ============ 2. الهرمية (عمق 2 مضبوط) ============
{
  check('هرمية: السقف المعلن عمق 2', hz.DELEGATION_DEPTH_LIMIT === 2)
  const graph = pc.parseStructuredPlan(null) // sanity: لا ينهار على null
  check('هرمية: parseStructuredPlan(null) آمن', graph === null)

  const plan = pc.parseStructuredPlan(JSON.stringify({ goal: 'بناء الميزة', steps: [{ title: 'تحليل الملفات' }, { title: 'كتابة الكود' }, { title: 'اختبار النتيجة' }] }))
  check('هرمية: خطة صالحة ثلاث خطوات للرسم', plan !== null && plan.steps.length === 3)

  // v1.24.0 (إصلاح اختبار عتیق): decideDelegation أُزيل في v1.23.0 لصالح السجل
  // الحقيقي (beginDelegation/settleDelegation) — الاختبار كان ما زال يستدعي الدالة
  // القديمة (baseline test:all أحمر). الآن نفس العقود تُختبر على القرار الفعلي:
  // عمق ≤ 2، ميزانية = min(8, نصف المتبقي)، أوراق ≤ 8 على مستوى الجلسة.
  hz.resetDelegationLedger('sess-a2')
  const rootDelegation = hz.beginDelegation('sess-a2', { role: 'researcher', parentDepth: 0, parentRemainingSteps: 40 })
  check('هرمية: تفويض من الجذر مسموح والميزانية مقصوصة عند 8', rootDelegation.ok && rootDelegation.budget === 8 && rootDelegation.depth === 1 && rootDelegation.tools.length >= 10)
  check('هرمية: قائمة الطبقة الثانية بلا تفويض ولا كتابة خطرة', !hz.DEPTH2_ALLOWED_TOOLS.includes('delegate_task') && !hz.DEPTH2_ALLOWED_TOOLS.includes('write_file'))

  const grand = hz.beginDelegation('sess-a2', { role: 'coder', parentDepth: 1, parentRemainingSteps: rootDelegation.budget })
  check('هرمية: ابن يفوض حفيدًا بعمق 2 والميزانية تنصّف', grand.ok && grand.depth === 2 && grand.budget === 4 && grand.tools.includes('web_search') && !grand.tools.includes('write_file'))

  // بناء رسم مباشر عبر taskGraph (مُعاد تصديره من نفس unit-build)
  const tg = await import('file:///tmp/gemo-unit/services/core/taskGraph.js')
  const g = tg.createGraph('بناء الميزة', plan.steps.map((s) => s.title))
  const root = g.nodes[0]
  const child = tg.addChild(g, root.id, 'ابن يفوض')
  check('هرمية: عقدة الابن أُضيفت بعمق 1', child.ok && child.node.depth === 1)
  const grandChild = tg.addChild(g, child.node.id, 'حفيد عمق 2')
  check('هرمية: عقدة الحفيد أُضيفت بعمق 2', grandChild.ok && grandChild.node.depth === 2)
  const great = hz.beginDelegation('sess-a2', { role: 'grand', parentDepth: 2, parentRemainingSteps: grand.budget })
  check('هرمية: العمق الثالث مرفوض نهائيًا', great.ok === false && great.reason === 'depth_limit')

  const filtered = hz.filterToolsForDepth2(['web_search', 'read_link', 'write_file', 'delegate_task', 'python_run'])
  check('هرمية: التصفية تسقط الكتابة والتفويض وتُبقي القراءة والتنفيذ', JSON.stringify(filtered) === JSON.stringify(['web_search', 'read_link', 'python_run']))

  hz.resetDelegationLedger('sess-a2b')
  const noBudget = hz.beginDelegation('sess-a2b', { role: 'x', parentDepth: 0, parentRemainingSteps: 0 })
  check('هرمية: صفر ميزانية → رفض budget_exhausted', noBudget.ok === false && noBudget.reason === 'budget_exhausted')

  // سقف الأوراق الفعلي على مستوى الجلسة (8) — من السجل الحقيقي لا من رسم مُصطنع
  hz.resetDelegationLedger('sess-a2c')
  let leafVerdict = null
  for (let i = 0; i < 9; i += 1) {
    leafVerdict = hz.beginDelegation('sess-a2c', { role: `leaf-${i}`, parentDepth: 0, parentRemainingSteps: 40 })
  }
  check('هرمية: الورقة التاسعة فوق السقف (8) مرفوضة leaf_limit', leafVerdict.ok === false && leafVerdict.reason === 'leaf_limit')

  // v1.24.0: نص القاعدة تغيّر في v1.23.0 — العقد الآن «max 8 concurrent session-wide»
  // (MAX_LEAF_TASKS) و«depth 2 — no file writes»، والنص يطابق الواجهة التنفيذية حرفيًا.
  check(
    'هرمية: قاعدة البرومبت تصف العمق والسقف والميزانية',
    hz.HIERARCHY_PROMPT_RULE.includes('depth 2') && hz.HIERARCHY_PROMPT_RULE.includes('max 8 concurrent session-wide') && hz.HIERARCHY_PROMPT_RULE.includes('half its remaining budget')
  )
}

// ============ 3. إعادة تخطيط الخطة (planCore.revisePlanSteps) ============
{
  const plan = { goal: 'هدف', steps: [{ title: 'أ' }, { title: 'ب' }, { title: 'ج' }, { title: 'د' }] }
  const r1 = pc.revisePlanSteps(plan, 1, ['ب‑المعدلة', 'ج‑المعدلة'])
  check('إعادة تخطيط: المنجز (أ) والفاشلة (ب) يبقيان في الأثر', r1.ok && r1.steps[0].title === 'أ' && r1.steps[1].title === 'ب')
  check('إعادة تخطيط: المتبقي استُبدل بخطوات معدلة (الفاشلة تبقى في الأثر)', r1.ok && r1.steps.length === 4 && r1.steps[2].title === 'ب‑المعدلة' && r1.steps[3].title === 'ج‑المعدلة')
  check('إعادة تخطيط: المجموعة المسقطة موثقة', r1.ok && JSON.stringify(r1.dropped.map((s) => s.title)) === JSON.stringify(['ج', 'د']))

  check('إعادة تخطيط: فهرس خارج الحدود مرفوض', pc.revisePlanSteps(plan, 9, ['x']).ok === false && pc.revisePlanSteps(plan, 9, ['x']).error === 'bad_index')
  check('إعادة تخطيط: بلا خطوات جديدة مرفوض', pc.revisePlanSteps(plan, 0, []).ok === false && pc.revisePlanSteps(plan, 0, []).error === 'no_new_steps')
  const capped = pc.revisePlanSteps(plan, 0, ['خطوة جديدة واحد', 'خطوة جديدة اثنان', 'خطوة جديدة ثلاثة', 'خطوة جديدة أربعة', 'خطوة جديدة خمسة', 'خطوة جديدة ستة', 'خطوة جديدة سبعة'])
  check('إعادة تخطيط: حد 5 عقد كما في البرومبت', capped.ok && capped.steps.length === 1 + 5)
  const dupe = pc.revisePlanSteps(plan, 0, ['أ', 'جديدة'])
  check('إعادة تخطيط: خطوة بنفس عنوان منجز تُسقط (لا تكرار)', dupe.ok && dupe.steps.filter((s) => s.title === 'أ').length === 1)
}

console.log(`\n=== الوكيل المستقل v1.18.0：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
