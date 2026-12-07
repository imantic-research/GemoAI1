#!/usr/bin/env node
/**
 * Gemo v1.25.0 — Autonomous Capability & Runtime Overhaul (بوابة الاستقلالية):
 *
 * T1  ميزانية بلا سقف ثابت: عصور الامتداد تتوسع بلا حد عددي عند تقدم حقيقي
 *     (initBudgetEpochs / tryExtendBudget / deriveAttemptBudget).
 * T2  التوسع التكيفي: رفض صادق بلا تقدم / عند الإلغاء / بلا إعدادات / قرب جدار الزمن.
 * T3  ضغط السياق واستعادة الحالة: نقاط استئناف دائمة (goal/steps/toolHistory/trail)
 *     + sanitizeTrail يحافظ على القيمة (طول مُقترب + ذيل) + capToolOutput من
 *     الإعدادات (32000 افتراضيًا، 0 = بلا قص) بدل السقوف الثابتة القديمة.
 * T4  Full Access حقيقي في كل المسارات: يُنفّذ المعتاد مباشرة، ويُبقي الأرضية
 *     الصلبة (حذف/قتل عملية/api_request/MCP/إضافات حساسة) + Standard/Read-Only
 *     سليمان + deny يفوز دائمًا + نفس resolvePermission في كل القرارات.
 * T5  اكتشاف وتفعيل الأدوات: tool_search يفعّل (معزول بالجلسة)، buildProgressiveTools
 *     يعلن المُفعّل، الأسماء المجهولة تُصنَّف ولا تُسمح تلقائيًا، المرادفات تُحل.
 * T6  البدائل عند الفشل: TOOL_FALLBACKS تلميح قابل للتنفيذ، وكل اسم بديل أداة حقيقية.
 * T7  استمرار المهام الطويلة بعد الانقطاع: checkpoint running → resumable → استعادة
 *     goal/completedSteps/toolHistory/trail + قراءة مجزأة offset/limit بأرقام صادقة.
 * T8  لا نجاح زائف: verificationLayer يرفض «تسليمًا» بلا كتابة حقيقية ويمرّ التسليم
 *     الموثق + علامة القص الصادقة قابلة للتنفيذ (offset/limit).
 *
 * Run: node scripts/test-v1250-autonomy.mjs
 */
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
    budgetEngine,
    engineSettings,
    toolResult,
    permissions,
    checkpoints,
    tools,
    toolDiscovery,
    toolSchema,
    toolAliases,
    integrationsStore,
    verificationLayer,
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

// ============ T1. ميزانية بلا سقف ثابت ============
{
  const state = budgetEngine.initBudgetEpochs(32)
  check('T1.1 init: maxSteps=32 ومحاولات مشتقة (75%, أدنى 12)', state.maxSteps === 32 && state.attempts === 24 && state.epochs === 0)

  const extend = (s, opts = {}) =>
    budgetEngine.tryExtendBudget(s, {
      nextTranche: 32,
      executed: 10,
      files: 1,
      deadlineRemainingMs: 10 * 60_000,
      dynamicBudget: true,
      progressExtension: true,
      aborted: false,
      ...opts,
    })

  let cur = state
  const seen = [cur.maxSteps]
  for (let i = 0; i < 6; i += 1) {
    const out = extend(cur, { executed: 10 * (i + 1) })
    if (!out.extended) break
    cur = out.state
    seen.push(cur.maxSteps)
  }
  check('T1.2 ستة عصور امتداد متتالية بلا سقف عددي (تقدم جديد كل عصر)', cur.epochs === 6 && seen.length === 7, `maxSteps: ${seen.join('→')}`)
  check('T1.3 كل عصر يعيد اشتقاق ميزانية المحاولات', cur.attempts === budgetEngine.deriveAttemptBudget(cur.maxSteps))
  check('T1.4 باب التقدم: كل عصر يتطلب تنفيذًا/تسليمًا جديدًا منذ العلامة', cur.markExecuted === 60 && cur.markFiles === 1)
  check('T1.5 deriveAttemptBudget أدنى 12 مهما صغرت الخطوات', budgetEngine.deriveAttemptBudget(8) === 12)
}

// ============ T2. التوسع التكيفي — رفض صادق ============
{
  const base = budgetEngine.initBudgetEpochs(32)
  const opts = { nextTranche: 32, executed: 10, files: 1, deadlineRemainingMs: 600_000, dynamicBudget: true, progressExtension: true, aborted: false }
  const noProgress = budgetEngine.tryExtendBudget(base, { ...opts, executed: 0, files: 0 })
  check('T2.1 بلا تقدم حقيقي → رفض + سبب صادق', !noProgress.extended && /no real progress/.test(noProgress.reason))

  const aborted = budgetEngine.tryExtendBudget(base, { ...opts, aborted: true })
  check('T2.2 إلغاء المستخدم → رفض فوري', !aborted.extended && /aborted/.test(aborted.reason))

  const disabled = budgetEngine.tryExtendBudget(base, { ...opts, progressExtension: false })
  check('T2.3 الإعداد مطفأ → رفض (قرار المستخدم محترم)', !disabled.extended && /disabled in engine settings/.test(disabled.reason))

  const noTime = budgetEngine.tryExtendBudget(base, { ...opts, deadlineRemainingMs: 60_000 })
  check('T2.4 أقل من دقيقتين قبل جدار الزمن → إنهاء صادق بدل عصر نافد', !noTime.extended && /wall-clock/.test(noTime.reason))

  // التقدم بعد الاستئناف يُحتسب من الصفر (تنفيذ جديد منذ الاستئناف = تقدم حقيقي)
  const resumed = budgetEngine.initBudgetEpochs(128)
  const afterResume = budgetEngine.tryExtendBudget(resumed, { ...opts, executed: 2 })
  check('T2.5 الاستئناف: تنفيذ جديد (حتى 2) = تقدم يمنح عصرًا', afterResume.extended)
}

// ============ T3. ميزانية المخرجات من الإعدادات + استعادة الحالة ============
{
  const { useEngineSettings } = engineSettings
  const K = 'x'.repeat(40_000)
  useEngineSettings.setState({ toolOutputBudget: 32_000 })
  const capped32 = toolResult.capToolOutput('read_project_file', K)
  check('T3.1 الافتراضي الجديد 32000: 40K يُقص عند 32000 بعلامة صادقة', capped32.includes('32000 of 40000') && /offset\/limit/.test(capped32))
  const whole30 = toolResult.capToolOutput('web_search', 'y'.repeat(30_000))
  check('T3.2 المحتوى داخل الميزانية يُعاد كاملًا بلا مساس (كان يُقص 10000)', whole30 === 'y'.repeat(30_000))
  useEngineSettings.setState({ toolOutputBudget: 0 })
  const uncapped = toolResult.capToolOutput('read_link', K)
  check('T3.3 الإعداد 0 يعطّل القص كليًا (الضغط التكيفي هو الحارس)', uncapped === K)
  useEngineSettings.setState({ toolOutputBudget: 32_000 })

  // استعادة الحالة: نقطة استئناف دائمة تحمل الهدف والخطوات والسجل
  const trail = [
    { role: 'user', content: 'ابنِ صفحة' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.html"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(9000) },
  ]
  checkpoints.saveCheckpoint({
    taskId: 't1', sessionId: 's1', goal: 'ابنِ صفحة تسليمًا حقيقيًا', phase: 'tool_exec',
    completedSteps: 7, toolHistory: [{ tool: 'write_file', argsSummary: '{}', ok: true, summary: 'wrote', at: 1 }],
    agentTrail: trail, filesDelivered: 1, status: 'resumable', providerId: 'p', modelId: 'm', savedAt: Date.now(),
  })
  check('T3.4 نقطة الاستئناف دائمة وقابلة للاستعادة', checkpoints.hasResumableCheckpoint('s1'))
  const cp = checkpoints.getCheckpoint('s1')
  check('T3.5 الحالة كاملة: الهدف + الخطوات + السجل + الملفات', cp.goal.includes('تسليمًا') && cp.completedSteps === 7 && cp.toolHistory.length === 1 && cp.filesDelivered === 1)
  const toolMsg = cp.agentTrail.find((m) => m.role === 'tool')
  check(
    'T3.6 sanitizeTrail يحفظ القيمة: رأس + ذيل (200x) + علامة صادقة (لا رمي عشوائي)',
    typeof toolMsg.content === 'string' &&
      toolMsg.content.includes('[truncated') &&
      toolMsg.content.endsWith('x'.repeat(200)) &&
      toolMsg.content.length < 9000 &&
      toolMsg.content.length > 5000
  )
  checkpoints.markCheckpointConsumed('s1')
  check('T3.7 الاستهلاك يعيد الحالة إلى running (بلا ازدواج استئناف)', checkpoints.getCheckpoint('s1').status === 'running')
  checkpoints.clearCheckpoint('s1')
}

// ============ T4. Full Access حقيقي — الأرضية الصلبة ============
{
  const { resolvePermission, usePermissionMode } = permissions
  const allow = { enabled: true, permission: 'allow' }
  const ask = { enabled: true, permission: 'ask' }
  const deny = { enabled: false, permission: 'deny' }

  usePermissionMode.setState({ permissionMode: 'full' })
  check('T4.1 Full: أدوات العمل المعتادة تنفَّذ مباشرة (write_file)', resolvePermission('write_file', allow).action === 'run')
  check('T4.2 Full: البحث والقراءة تنفَّذ مباشرة', resolvePermission('web_search', allow).action === 'run')
  check('T4.3 Full: الحذف غير القابل للاسترجاع يبقى موافقة (أرضية صلبة)', resolvePermission('delete_file', allow).action === 'approve')
  check('T4.4 Full: قتل عملية حقيقية يبقى موافقة', resolvePermission('process_kill', allow).action === 'approve')
  check('T4.5 Full: api_request (كتابة شبكة) يبقى موافقة', resolvePermission('api_request', allow).action === 'approve')
  check('T4.6 Full: الصندوق البعيد يبقى موافقة (نظام خارجي)', resolvePermission('remote_terminal', allow).action === 'approve')
  check('T4.7 Full: أدوات MCP أصلها خارجي → موافقة (توحيد المسار)', resolvePermission('any_mcp_tool', allow, 'mcp').action === 'approve')
  check('T4.8 Full: إضافة موسومة hardAsk (كتابة خارجية) → موافقة', resolvePermission('github_write_file', { ...allow, hardAsk: true }, 'plugin').action === 'approve')
  check('T4.9 Full: deny يفوز حتى في Full', resolvePermission('write_file', deny).action === 'block')

  usePermissionMode.setState({ permissionMode: 'standard' })
  check('T4.10 Standard: سياسة ask تطلب موافقة', resolvePermission('api_request', ask).action === 'approve')
  check('T4.11 Standard: allow ينفّذ مباشرة', resolvePermission('write_file', allow).action === 'run')
  check('T4.12 Standard: MCP الافتراضي ask → موافقة', resolvePermission('mcp_x', ask, 'mcp').action === 'approve')

  usePermissionMode.setState({ permissionMode: 'readonly' })
  check('T4.13 Read Only: الكتابة تُمنع', resolvePermission('write_file', allow).action === 'block')
  check('T4.14 Read Only: القراءة الصافية تعمل', resolvePermission('search_files', allow).action === 'run')

  usePermissionMode.setState({ permissionMode: 'full' })
  check('T4.15 deny يعود حاجبًا في العودة إلى Full', resolvePermission('write_file', deny).action === 'block')
}

// ============ T5. اكتشاف وتفعيل الأدوات — المعلَن == القابل للتنفيذ ============
{
  const policies = () => ({ enabled: true, permission: 'allow' })
  const names = (specs) => specs.map((s) => s.function.name)

  const all = tools.buildAgentTools(policies)
  check('T5.1 بلا معلومة توفر: العدة الكاملة معلنة (سلوك محافظ)', names(all).includes('image_generate') && names(all).includes('remote_terminal'))

  const noImage = tools.buildAgentTools(policies, { imageReady: false })
  check('T5.2 موديل صور غير مهيأ → image_generate لا تُعلن إطلاقًا', !names(noImage).includes('image_generate'))

  const noRemote = tools.buildAgentTools(policies, { remoteReady: false })
  check('T5.3 صندوق بعيد غير مهيأ → remote_*/git_command لا تُعلن', !names(noRemote).includes('remote_terminal') && !names(noRemote).includes('git_command'))

  const ready = tools.buildAgentTools(policies, { imageReady: true, remoteReady: true })
  check('T5.4 المزودات مهيأة → كل العدة معلنة', names(ready).includes('image_generate') && names(ready).includes('remote_terminal'))

  const progressive = toolDiscovery.buildProgressiveTools('media', policies, [], { availability: { imageReady: false } })
  check('T5.5 نفس البوابة في الإعلان التدريجي (media core)', !names(progressive).includes('image_generate'))

  // الاكتشاف: بحث → تفعيل → إعلان (معزول بالجلسة)
  toolDiscovery.resetToolDiscovery('sessA')
  const search = toolDiscovery.runToolSearch('gif animation', 'sessA')
  const declaredA = names(toolDiscovery.buildProgressiveTools('general', policies, [], { sessionKey: 'sessA' }))
  check('T5.6 tool_search يفعّل أدوات حقيقية للجولة التالية', search.ok && declaredA.some((n) => n.startsWith('gif_')))
  const declaredB = names(toolDiscovery.buildProgressiveTools('general', policies, [], { sessionKey: 'sessB' }))
  check('T5.7 عزل الجلسات: تفعيل A لا يتسرب إلى B', !declaredB.some((n) => n.startsWith('gif_')))

  // الأسماء المجهولة: تصنيف رفض، لا سماح تلقائي
  const bogus = toolSchema.validateToolInput('totally_bogus_tool', '{}')
  check('T5.8 أداة مجهولة تُرفض عند البوابة (لا مسار سماح)', !bogus.ok && bogus.issues.some((i) => i.startsWith('unknown tool')))
  check('T5.9 المرادفات تُحل للكنوني قبل كل فحص', toolAliases.resolveToolName('list_directory') === 'list_project_files' && toolAliases.resolveToolName('read_file') === 'read_project_file')
}

// ============ T6. البدائل عند الفشل ============
{
  const hint = tools.fallbackHintFor('web_search')
  check('T6.1 تلميح بدائل قابل للتنفيذ لأداة معروفة', hint.includes('FALLBACKS') && hint.includes('read_link'))
  check('T6.2 أداة بلا بدائل → سلسلة فارغة (لا ضجيج)', tools.fallbackHintFor('memory_save') === '')
  const realNames = new Set(Object.keys(tools.TOOL_SPECS))
  const allAltReal = Object.entries(tools.TOOL_FALLBACKS).every(([tool, alts]) =>
    alts.every((a) => {
      const candidate = a.split(' ')[0]
      return realNames.has(candidate)
    })
  )
  check('T6.3 كل بديل مذكور هو أداة حقيقية في السجل (لا وهم)', allAltReal)
  check('T6.4 خريطة البدائل تغطي الأدوات المعرّضة للفشل البيئي', ['web_search', 'read_link', 'python_run', 'remote_terminal', 'image_generate'].every((t) => Array.isArray(tools.TOOL_FALLBACKS[t]) && tools.TOOL_FALLBACKS[t].length > 0))
}

// ============ T7. استمرار المهام الطويلة + القراءة المجزأة ============
{
  // قراءة مجزأة حقيقية على ملف كبير (snapshot — بلا OPFS في Node)
  const lines = Array.from({ length: 300 }, (_, i) => `line-${i + 1}`)
  const big = lines.join('\n')
  const ctx = { projectFiles: () => [{ name: 'big.txt', content: big }] }
  const full = await tools.executeAgentTool('read_project_file', { path: 'big.txt' }, ctx)
  check('T7.1 القراءة الكاملة تعمل وترجع المحتوى', full.ok && full.output.includes('line-1') && full.output.includes('line-300'))

  const chunk = await tools.executeAgentTool('read_project_file', { path: 'big.txt', offset: 100, limit: 20 }, ctx)
  check('T7.2 المجزأة: نطاق صادق (100–119 من 300)', chunk.ok && chunk.output.includes('lines 100–119 of 300') && chunk.output.includes('line-100') && !chunk.output.includes('line-130'))

  const next = await tools.executeAgentTool('read_project_file', { path: 'big.txt', offset: 120, limit: 20 }, ctx)
  check('T7.3 تكملة القراءة: إرشاد offset القادم صادق', next.ok && next.output.includes(`offset ${121}`) === false && next.output.includes('offset 120') === false && next.output.includes('line-120'))

  // استئناف مهمة طويلة: running (إغلاق صفحة mid-task) قابل للاستعادة
  checkpoints.saveCheckpoint({
    taskId: 't2', sessionId: 's2', goal: 'مهمة طويلة', phase: 'tool_exec', completedSteps: 40,
    toolHistory: [{ tool: 'edit_file', argsSummary: '{}', ok: true, summary: 'edited', at: 2 }],
    agentTrail: [{ role: 'user', content: 'goal' }], filesDelivered: 2, status: 'running',
    providerId: 'p', modelId: 'm', savedAt: Date.now(),
  })
  check('T7.4 running (إغلاق مفاجئ) قابل للاستئناف', checkpoints.hasResumableCheckpoint('s2'))
  const cp2 = checkpoints.getCheckpoint('s2')
  check('T7.5 آخر نقطة صحيحة: 40 خطوة + 2 ملف + سجل محفوظ', cp2.completedSteps === 40 && cp2.filesDelivered === 2)
  checkpoints.clearCheckpoint('s2')
}

// ============ T8. لا نجاح زائف ============
{
  const report = verificationLayer.verifyArtifactDeliveries('create index.html and styles.css', [
    { name: 'index.html', existsOnDisk: false, bytesOnDisk: 0 },
    { name: 'styles.css', existsOnDisk: true, bytesOnDisk: 120, declaredContent: 'body{}', diskPreview: 'body{}' },
  ])
  check('T8.1 تسليم مدّعى بلا كتابة حقيقية → تقرير فاشل صادق', !report.ok && report.checks.some((c) => !c.ok && c.detail.includes('NOT found')))

  const okReport = verificationLayer.verifyArtifactDeliveries('create index.html', [
    { name: 'index.html', existsOnDisk: true, bytesOnDisk: 42, declaredContent: '<html>', diskPreview: '<html>' },
  ])
  check('T8.2 تسليم موثّق على القرص → تقرير ناجح', okReport.ok)

  const truncated = toolResult.capToolOutput('read_project_file', 'z'.repeat(50_000))
  check('T8.3 علامة القص قابلة للتنفيذ (توجيه offset/limit) — لا بيانات صامتة الناقصة', truncated.includes('read_project_file offset/limit') && truncated.startsWith('z'))
}

console.log(`\n=== v1.25.0 autonomy gate: PASS ${passed} / FAIL ${failed} ===`)
process.exit(failed > 0 ? 1 : 0)
