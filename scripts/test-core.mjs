#!/usr/bin/env node
/**
 * Gemo v1.18.0 — Super Intelligence Core（نواة الذكاء الموحدة）单元测试：
 * cognitiveBus（ناقل الإدراك: عزل المشتركين + سجل حلقي）· taskGraph（رسم حي:
 * انتقالات مغلقة + إعادة تخطيط جزئي + هرمية وميزانيات）· orchestrator（تصنيف
 * النمط الرباعي الحتمي）· modelRouter（توجيه شفاف بوضع مراقبة）· policyKeeper
 * （البوابة الواحدة: صلاحية → سور زمني → تحقق نتيجي）。
 * 运行：node scripts/test-core.mjs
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

const { cognitiveBus: cb, taskGraph: tg, orchestrator: or, modelRouter: mr, policyKeeper: pk } = await buildAndGet()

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

// ============ 1. Cognitive Bus（ناقل الإدراك） ============
{
  const bus = cb.createCognitiveBus()
  const seen = []
  bus.subscribe('tool', (e) => seen.push(e))
  bus.publish({ kind: 'tool', name: 'web_search', ok: true, ms: 12, sessionId: 's1', at: 100 })
  check('ناقل: التوصيل بنوع صحيح + ختم seq/at', seen.length === 1 && seen[0].name === 'web_search' && seen[0].seq === 1)

  const others = []
  bus.subscribe('task', (e) => others.push(e))
  bus.publish({ kind: 'task', phase: 'working', sessionId: 's1', at: 101 })
  check('ناقل: فلتر النوع (مشترك task لا يرى tool)', seen.length === 1 && others.length === 1)

  let wild = 0
  bus.subscribe('*', () => {
    wild += 1
  })
  bus.publish({ kind: 'judge', verdict: 'pass', score: 90, sessionId: 's1', at: 102 })
  check('ناقل: البطاقة البرية ترى كل الأنواع', wild === 1 && others.length === 1 && seen.length === 1)

  const unsub = bus.subscribe('tool', () => {
    throw new Error('boom')
  })
  let mirrored = null
  const bus2 = cb.createCognitiveBus({ onError: (err) => (mirrored = err) })
  bus2.subscribe('tool', () => {
    throw new Error('boom')
  })
  let afterThrow = 0
  bus2.subscribe('tool', () => {
    afterThrow += 1
  })
  bus2.publish({ kind: 'tool', name: 'x', ok: true, ms: 1, sessionId: 's', at: 1 })
  check('ناقل: عزل المشترك المتعطل — النشر لا يرمي والبقية تصل', afterThrow === 1)
  check('ناقل: مرآة الأخطاء تلتقط الاستثناء', mirrored instanceof Error)
  unsub()

  for (let i = 0; i < 520; i += 1) {
    bus.publish({ kind: 'custom', label: `n${i}`, at: i })
  }
  check('ناقل: السجل الحلقي 500 سقفًا (أقدمه يسقط)', bus.size() === 500 && bus.snapshot({ limit: 500 })[0].label === 'n519')

  // بعد الإخلاء: حدث tool جديد مع جلسة — فلتر النوع والجلسة على ما بقي فعليًا
  bus.publish({ kind: 'tool', name: 'late_tool', ok: false, ms: 3, sessionId: 'late-session', at: 999 })
  check('ناقل: snapshot بفلتر نوع وحد', bus.snapshot({ kind: 'tool', limit: 5 }).length === 1 && bus.snapshot({ kind: 'tool' })[0].name === 'late_tool')
  check('ناقل: snapshot بفلتر جلسة', bus.snapshot({ sessionId: 'late-session' }).length === 1)

  bus.reset()
  check('ناقل: reset يفرغ السجل والمشتركين', bus.size() === 0 && bus.subscriberCount() === 0)
}

// ============ 2. Task Graph（رسم المهام الحي） ============
{
  const graph = tg.createGraph('هدف الاختبار', ['خطوة أ', 'خطوة ب', 'خطوة ج', 'خطوة د'])
  check('رسم: بناء بعقد pending ومعرفات حتمية', graph.nodes.length === 4 && graph.nodes[0].id === 't1' && graph.nodes.every((n) => n.status === 'pending'))

  const a = graph.nodes[0]
  check('رسم: pending→active→done مسموح', tg.advance(graph, a.id, 'active').ok && tg.advance(graph, a.id, 'done').ok && a.status === 'done')

  const skip = tg.advance(graph, graph.nodes[1].id, 'done')
  check('رسم: الانتقال المغلق يرفض pending→done', skip.ok === false && skip.error === 'bad_transition')

  check('رسم: عقدة مجهولة مرفوضة', tg.advance(graph, 't999', 'active').ok === false && tg.advance(graph, 't999', 'active').error === 'unknown_node')

  tg.advance(graph, graph.nodes[1].id, 'active')
  tg.advance(graph, graph.nodes[1].id, 'failed')
  check('رسم: الفشل يزيد عداد المحاولات', graph.nodes[1].retries === 1)

  const badRevise = tg.revise(graph, graph.nodes[2].id, ['بديل'])
  check('رسم: مراجعة عقدة غير فاشلة مرفوضة', badRevise.ok === false && badRevise.error === 'bad_transition')

  const revised = tg.revise(graph, graph.nodes[1].id, ['بديل ١', 'بديل ٢'])
  check('رسم: مراجعة جزئية — عقدتان revised بعد الفاشلة', revised.ok && revised.revised.length === 2 && revised.revised.every((n) => n.status === 'revised'))
  check('رسم: المنجز لا يُمس بالمراجعة', graph.nodes[0].status === 'done')

  const g2 = tg.createGraph('x', ['و'])
  tg.advance(g2, g2.nodes[0].id, 'active')
  tg.advance(g2, g2.nodes[0].id, 'failed')
  check('رسم: مراجعة بلا متبقٍ وبلا عناوين → no_pending', tg.revise(g2, g2.nodes[0].id, []).ok === false)

  const g3 = tg.createGraph('y', ['جذر'])
  const d1 = tg.addChild(g3, 't1', 'ابن عمق 1')
  check('هرمية: عمق 1 مسموح من الجذر', d1.ok && d1.node.depth === 1)
  const d2 = tg.addChild(g3, d1.node.id, 'حفيد عمق 2')
  check('هرمية: عمق 2 مسموح من ابن', d2.ok && d2.node.depth === 2)
  const d3 = tg.addChild(g3, d2.node.id, 'ثالث ممنوع')
  check('هرمية: العمق الثالث ممنوع', d3.ok === false && d3.error === 'depth_limit')

  const g4 = tg.createGraph('z', ['جذر'])
  for (let i = 0; i < 8; i += 1) {
    tg.addChild(g4, 't1', `ورقة ${i}`)
  }
  const overflow = tg.addChild(g4, 't1', 'ورقة 9')
  check('هرمية: سقف 8 أوراق', overflow.ok === false && overflow.error === 'leaf_limit')

  check('ميزانية: الابن = min(نصف المتبقي، 8)', tg.childBudget(20) === 8 && tg.childBudget(6) === 3 && tg.childBudget(1) === 1)

  const chain = tg.lineage(g3, d2.node.id)
  check('النسب: سلسلة جذر→ابن→حفيد', chain.length === 3 && chain[0].depth === 0 && chain[2].depth === 2)
}

// ============ 3. Orchestrator（التصنيف الرباعي الحتمي） ============
{
  check('منسق: جلسة وكيل → agent_loop دائمًا', or.classifyMode({ mode: 'agent', forceTools: false, intent: null, adaptiveChatTools: false }).mode === 'agent_loop')
  check('منسق: @tools في شات → chat_augmented', or.classifyMode({ mode: 'chat', forceTools: true, intent: null, adaptiveChatTools: false }).mode === 'chat_augmented')
  check('منسق: شات بلا نية وإعداد مغلق → chat_direct (مسار v1.17)', or.classifyMode({ mode: 'chat', forceTools: false, intent: null, adaptiveChatTools: false }).mode === 'chat_direct')
  check('منسق: نية واثقة + إعداد مفتوح → chat_augmented', or.classifyMode({ mode: 'chat', forceTools: false, intent: { needTools: true, domain: 'web', confidence: 0.85 }, adaptiveChatTools: true }).mode === 'chat_augmented')
  check('منسق: نية ضعيفة (0.5 < 0.6) → chat_direct', or.classifyMode({ mode: 'chat', forceTools: false, intent: { needTools: true, domain: 'code', confidence: 0.5 }, adaptiveChatTools: true }).mode === 'chat_direct')
  check('منسق: خلفية مطلوبة معطلة → يسقط للمسار العادي', or.classifyMode({ mode: 'chat', forceTools: false, intent: null, adaptiveChatTools: false, backgroundRequested: true, backgroundEnabled: false }).mode === 'chat_direct')
  check('منسق: خلفية مطلوبة ومفعلة → background_task', or.classifyMode({ mode: 'chat', forceTools: false, intent: null, adaptiveChatTools: false, backgroundRequested: true, backgroundEnabled: true }).mode === 'background_task')

  const planned = or.planExecution('هدف', ['خطوة 1', 'خطوة 2'])
  check('منسق: خطوات جاهزة تدخل الرسم كما هي', planned.nodes.length === 2)
  const split = or.planExecution('أول جملة طويلة كفاية هنا. ثانية واضحة أيضًا هنا. ثالثة موجودة بعد.')
  check('منسق: تقسيم حتمي بلا تخمين (≤3 عقد)', split.nodes.length === 3)
  check('نواة الأدوات الخفيفة: سبع أدوات موجودة كلها في v1.17', or.CHAT_CORE_TOOLS.length === 7)
}

// ============ 4. Model Router（التوجيه الشفاف بوضع مراقبة） ============
{
  const cands = [
    { providerId: 'p1', modelId: 'big', effortSupport: new Set(['low', 'medium', 'high']), estCostPer1k: 0.01, qualityTier: 0.95 },
    { providerId: 'p2', modelId: 'small', effortSupport: null, estCostPer1k: 0.001, qualityTier: 0.6 },
  ]
  const lat = mr.createLatencyTable()

  const q = mr.routeFor({ taskId: 't', kind: 'reasoning', complexity: 3, estTokens: 2000 }, cands, 'quality', lat)
  check('توجيه: quality يختار النموذج الأقوى بجهد high', q.modelId === 'big' && q.effort === 'high' && q.applied === false)
  check('توجيه: وضع المراقبة افتراضي — لا تبديل صامت', q.applied === false)
  const applied = mr.routeFor({ taskId: 't', kind: 'reasoning', complexity: 3, estTokens: 2000 }, cands, 'quality', lat, { apply: true })
  check('توجيه: التنفيذ يحتاج براية صريحة (apply:true)', applied.applied === true)

  const cheap = mr.routeFor({ taskId: 't2', kind: 'chat', complexity: 1, estTokens: 500 }, cands, 'cheap', lat)
  check('توجيه: cheap يقلب إلى الأرخص', cheap.modelId === 'small' && cheap.effort === null)

  mr.recordLatency(lat, 'big', 9000)
  mr.recordLatency(lat, 'small', 200)
  const bal = mr.routeFor({ taskId: 't3', kind: 'chat', complexity: 2, estTokens: 800 }, cands, 'balanced', lat)
  check('توجيه: زمن الاستجابة EWMA يؤثر في balanced', bal.modelId === 'small')

  check('توجيه: قائمة فارغة → null', mr.routeFor({ taskId: 'x', kind: 'chat', complexity: 1, estTokens: 1 }, [], 'quality', lat) === null)
  // خريطة الجهد بجدول زمني نظيف (النموذج القوي يفوز فيدعم low/medium/high)
  const freshLat = mr.createLatencyTable()
  check('توجيه: خريطة الجهد 1/2/3', mr.routeFor({ taskId: 'a', kind: 'chat', complexity: 1, estTokens: 1 }, cands, 'quality', freshLat).effort === 'low' && mr.routeFor({ taskId: 'b', kind: 'chat', complexity: 2, estTokens: 1 }, cands, 'quality', freshLat).effort === 'medium')
  // نموذج بلا دعم تفكير (effortSupport: null) يفوز → الجهد null بصدق (عقد الملحق ب)
  check('توجيه: نموذج بلا reasoning → effort null بصدق', cheap.effort === null)

  const deterministic1 = mr.routeFor({ taskId: 'd', kind: 'coding', complexity: 2, estTokens: 100 }, cands, 'quality', lat)
  const deterministic2 = mr.routeFor({ taskId: 'd', kind: 'coding', complexity: 2, estTokens: 100 }, cands, 'quality', lat)
  check('توجيه: حتمي بالكامل (نفس المدخل → نفس القرار)', deterministic1.modelId === deterministic2.modelId && deterministic1.score === deterministic2.score)
}

// ============ 5. Policy Keeper（البوابة الواحدة） ============
{
  const toolResult = (ok, extra = {}) => ({ ok, summary: 's', output: 'o', ...extra })
  let executed = 0
  const startSpy = async () => {
    executed += 1
    return toolResult(true)
  }
  const run = (name, policy, start, extra = {}) => pk.guardToolCall({ name, policy, args: {}, timeoutMs: 500, start, ...extra })

  const blocked = await run('write_file', { enabled: false, permission: 'allow' }, startSpy)
  check('بوابة: أداة معطلة → block قبل التنفيذ (الجاسوس لم يعمل)', blocked.stage === 'permission' && blocked.blocked === true && executed === 0)

  const denied = await run('delete_file', { enabled: true, permission: 'deny' }, startSpy)
  check('بوابة: deny يفوز دائمًا', denied.stage === 'permission' && denied.decision.action === 'block')

  const ask = await run('edit_file', { enabled: true, permission: 'ask' }, startSpy)
  check('بوابة: ask في الوضع القياسي → approval (لا تنفيذ صامت)', ask.stage === 'approval' && ask.blocked === true && executed === 0)

  const ok = await run('web_search', { enabled: true, permission: 'auto' }, startSpy)
  check('بوابة: run → تنفيذ + تحقق نظيف', ok.stage === 'execute' && ok.validation.ok === true && executed === 1)

  const ghost = await run('write_file', { enabled: true, permission: 'allow' }, async () => toolResult(true))
  check('بوابة: الوجود لا يساوي نجاح — write_file بلا fileBlock يكشف مشكلة', ghost.stage === 'execute' && ghost.validation.ok === false && ghost.validation.issues.length > 0)

  let capturedSignal = null
  const slow = await run('python_run', { enabled: true, permission: 'auto' }, async (signal) => {
    capturedSignal = signal
    await new Promise((r) => setTimeout(r, 120))
    return toolResult(true)
  }, { timeoutMs: 30 })
  check('بوابة: السور الزمني يقطع المتجاوز', slow.stage === 'timeout' && slow.blocked === true)
  await new Promise((r) => setTimeout(r, 10))
  check('بوابة: abort حقيقي للتنفيذ المتجاوز (لا احتراق خلفي)', capturedSignal.aborted === true)

  const cancelled = await run('read_link', { enabled: true, permission: 'auto' }, async () => toolResult(false, { reason: 'cancelled' }))
  check('بوابة: الإلغاء البروتوكولي يصل كفشل موثق', cancelled.stage === 'execute' && cancelled.validation.ok === false)
}

console.log(`\n=== نواة الذكاء الموحدة v1.18.0：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
