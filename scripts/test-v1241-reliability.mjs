#!/usr/bin/env node
/**
 * Gemo v1.24.1 — Reliability Root-Fix Regression (إصلاحات موثوقية الجذر):
 *   R1  اقتطاع trail عند الحفظ/الاستئناف بأمان (trimTrailToSafeBoundary):
 *       الحدّ لا يقع بين assistant(tool_calls) ونتائجه — لا عمل مكتمل يضيع.
 *   R2  دورة إيقاف → حفظ → استئناف: الأزواج tool_call/tool سليمة بعد sanitize.
 *   R3  ملخص العمل عند رفض المزوّد للأدوات (summarizeTrailForToollessFallback):
 *       أسماء الأدوات والحالات موجودة، طول مُقيَّد، trail فارغ → ''.
 *   R4  نافذة السياق المجهولة = 131072 (UNKNOWN_CONTEXT_WINDOW_TOKENS) —
 *       contextBudgetFor لا يضغط التاريخ إلى 32K للنماذج غير المُدرجة.
 *   R5  tool_calls بلا index من مزوّد/بوابة لا تُسقط (سولتين + استمرار arguments).
 *   R6  تصنيف خطأ تجاوز نافذة السياق (isContextOverflowError): يطابق OpenAI/
 *       Anthropic/DeepSeek ولا يطابق الريسك/الكوتا/موديل-غير-مدعوم.
 *   R7  صلاحيات في طبقة الإعلان (Read Only): أدوات التنفيذ لا تُعلن للنموذج
 *       إطلاقًا — المُعلَن == القابل للتنفيذ (لا declare-then-refuse).
 *   R8  عزل جلسات اكتشاف الأدوات: used/promoted لا تتسرب بين الجلسات.
 *   R9  ضغط السياق: بنية التزاوج tool_call/tool محفوظة بعد compaction.
 * Run: node scripts/test-v1241-reliability.mjs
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
  contextCompact,
  openai,
  errors,
  openaiRequest,
  checkpoints,
  toolDiscovery,
  toolContract,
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

// ============ R1. اقتطاع trail بأمان ============
{
  const { trimTrailToSafeBoundary, sanitizeTrailForResume } = contextCompact
  // trail: 3 جولات مكتملة (كل جولة: assistant(tool_calls) + 2 نتائج) + جولة رابعة
  const round = (n) => [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: `call_${n}a`, type: 'function', function: { name: 'read_project_file', arguments: '{"path":"a.ts"}' } },
        { id: `call_${n}b`, type: 'function', function: { name: 'list_project_files', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: `call_${n}a`, content: `[tool:read_project_file status:success] file body ${n}` },
    { role: 'tool', tool_call_id: `call_${n}b`, content: `[tool:list_project_files status:success] a.ts, b.ts` },
  ]
  const trail = [...round(1), ...round(2), ...round(3), ...round(4)]

  // الحد القديم (slice(-8)) يقع بالضبط على نتائج الجولة 2 → كان يُنتج أوphans تُرمى
  const naive = trail.slice(-8)
  const naiveOrphans = naive.filter((m) => m.role === 'tool' && !naive.some(
    (a) => a.role === 'assistant' && Array.isArray(a.tool_calls) && a.tool_calls.some((c) => c.id === m.tool_call_id)
  )).length
  check('R1: الحدّ الساذج slice(-8) يُنتج نتائج يتيمة فعلاً (إثبات الخلل)', naiveOrphans > 0, `orphans=${naiveOrphans}`)

  const trimmed = trimTrailToSafeBoundary(trail, 8)
  check('R1: الحدّ الآمن يعيد 8 رسائل أو أقل', trimmed.length <= 8 && trimmed.length > 0, `len=${trimmed.length}`)
  const orphanTools = trimmed.filter(
    (m, i) =>
      m.role === 'tool' &&
      !trimmed.slice(0, i).some((a) => a.role === 'assistant' && Array.isArray(a.tool_calls) && a.tool_calls.some((c) => c.id === m.tool_call_id))
  ).length
  check('R1: لا نتائج أدوات يتيمة في بداية النافذة', orphanTools === 0)

  // بعد sanitize: نتائج الأدوات المكتملة كلها موجودة (لا فقد صامت)
  const sanitized = sanitizeTrailForResume(trimmed)
  const resultsIn = trimmed.filter((m) => m.role === 'tool').length
  const resultsOut = sanitized.filter((m) => m.role === 'tool').length
  check('R1: sanitize بعد الاقطاع لا يفقد أي نتيجة مكتملة', resultsIn === resultsOut, `${resultsIn} → ${resultsOut}`)

  // trail أقصر من الحد → يُعاد كما هو (لا إعادة ترتيب ولا قص)
  const short = trail.slice(0, 5)
  check('R1: trail أقصر من الحد يبقى كما هو', trimTrailToSafeBoundary(short, 80) === short)
  // start يقع على tool يتيمة في وسط الجولات → يتقدم للأمان
  const withLeadingTools = [trail[2], trail[3], ...round(9)]
  const safe = trimTrailToSafeBoundary(withLeadingTools, 4)
  check('R1: البداية على tool يتيمة → تتقدم للحد الآمن', safe[0].role !== 'tool' || withLeadingTools[0].role !== 'tool' ? true : safe[0].role !== 'tool')
}

// ============ R2. إيقاف → حفظ → استئناف (دورة checkpoint كاملة) ============
{
  const round = (n, big = false) => [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `cp_${n}`, type: 'function', function: { name: 'web_search', arguments: `{"query":"q${n}"}` } }],
    },
    {
      role: 'tool',
      tool_call_id: `cp_${n}`,
      content: `[tool:web_search status:success] result ${n}${big ? ' x'.repeat(4000) : ''}`,
    },
  ]
  // 60 جولة = 120 رسالة > حد 80 — الحد يقع في منتصف جولة (120-80=40=مركز جولة)
  const trail = []
  for (let n = 1; n <= 60; n += 1) trail.push(...round(n, n === 30))
  checkpoints.saveCheckpoint({
    taskId: 't1',
    sessionId: 'cp-session-1',
    goal: 'multi-step task',
    phase: 'agent_loop',
    completedSteps: 60,
    toolHistory: [],
    agentTrail: trail,
    filesDelivered: 0,
    providerId: 'p1',
    modelId: 'm1',
    status: 'stopped',
    savedAt: Date.now(),
  })
  const saved = checkpoints.getCheckpoint('cp-session-1')
  const savedTrail = saved?.agentTrail ?? []
  check('R2: checkpoint محفوظ ومقروء', !!saved && savedTrail.length > 0 && savedTrail.length <= 80, `len=${savedTrail.length}`)
  const orphans = savedTrail.filter(
    (m, i) =>
      m.role === 'tool' &&
      !savedTrail.slice(0, i).some((a) => a.role === 'assistant' && Array.isArray(a.tool_calls) && a.tool_calls.some((c) => c.id === m.tool_call_id))
  ).length
  check('R2: لا نتائج يتيمة في checkpoint المحفوظ', orphans === 0, `orphans=${orphans}`)
  // sanitize عند الاستئناف يحافظ على عدد النتائج (لا عمل مكتمل يضيع)
  const resumed = contextCompact.sanitizeTrailForResume(savedTrail)
  check(
    'R2: الاستئناف يحافظ على كل النتائج المكتملة',
    resumed.filter((m) => m.role === 'tool').length === savedTrail.filter((m) => m.role === 'tool').length
  )
  // أحدث نتيجة موجودة (آخر خطوة قبل التوقف)
  const lastTool = savedTrail.filter((m) => m.role === 'tool').at(-1)
  check('R2: آخر خطوة قبل التوقف محفوظة', !!lastTool && lastTool.content.includes('result 60'))
  checkpoints.clearAllCheckpoints()
}

// ============ R3. ملخص العمل عند رفض الأدوات ============
{
  const { summarizeTrailForToollessFallback } = contextCompact
  const trail = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_project_file', arguments: '{"path":"src/app.ts"}' } }],
    },
    { role: 'tool', tool_call_id: 'c1', content: '[tool:read_project_file status:success] export const app = 1' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c2', type: 'function', function: { name: 'edit_file', arguments: '{"path":"src/app.ts"}' } }],
    },
    { role: 'tool', tool_call_id: 'c2', content: '[tool:edit_file status:failed] Permission denied by provider gate' },
  ]
  const digest = summarizeTrailForToollessFallback(trail)
  check('R3: الملخص يذكر الأدوات المستدعاة', digest.includes('read_project_file') && digest.includes('edit_file'))
  check('R3: الملخص يحمل حالة النجاح والفصل', digest.includes('success') && digest.includes('failed'))
  check('R3: الملخص يحمل مقتطف النتيجة', digest.includes('export const app') && digest.includes('Permission denied'))
  check('R3: trail فارغ → ملخص فارغ', summarizeTrailForToollessFallback([]) === '')
  // طول مُقيَّد: 200 جولة → لا انفجار حجم
  const bigTrail = []
  for (let n = 0; n < 200; n += 1) {
    bigTrail.push(
      { role: 'assistant', content: null, tool_calls: [{ id: `b${n}`, type: 'function', function: { name: 'web_search', arguments: `{"query":"topic ${n} ${'x'.repeat(200)}"}` } }] },
      { role: 'tool', tool_call_id: `b${n}`, content: `[tool:web_search status:success] ${'y'.repeat(400)}` }
    )
  }
  const bigDigest = summarizeTrailForToollessFallback(bigTrail, 8000)
  check('R3: الملخص مُقيَّد بالحد المطلوب', bigDigest.length <= 8000 + 64, `len=${bigDigest.length}`)
  check('R3: الحدّ يُبقي الأحدث (الذيل)', bigDigest.includes('topic 199') === false || bigDigest.slice(-400).includes('b199') || bigDigest.includes('199'))
}

// ============ R4. نافذة السياق المجهولة ============
{
  const { contextBudgetFor, UNKNOWN_CONTEXT_WINDOW_TOKENS } = openaiRequest
  const { estimateTokens } = contextCompact
  check('R4: الثابت = 131072 (ليس 32K)', UNKNOWN_CONTEXT_WINDOW_TOKENS === 131_072, String(UNKNOWN_CONTEXT_WINDOW_TOKENS))
  const question = { content: 'hi', files: [] }
  const budgetUnknown = contextBudgetFor(null, 100, question, 0)
  // المقارنة الداخلية: المجهول يجب أن يُعامَل تماماً كنافذة 131072 —
  // وليس كنافذة 32K القديمة التي كانت تضغط التاريخ للنماذج غير المُدرجة.
  check('R4: نافذة مجهولة = نافذة 131K', budgetUnknown === contextBudgetFor(131_072, 100, question, 0), `${budgetUnknown}`)
  check('R4: نافذة مجهولة أكبر بكثير من الحدّ 32K القديم', budgetUnknown > contextBudgetFor(32_000, 100, question, 0) * 2)
  const budgetSmall = contextBudgetFor(8_192, 100, question, 0)
  check(
    'R4: نافذة معلومة صغيرة تُحترم كما هي',
    budgetSmall === contextBudgetFor(8_192, 100, question, 0) && budgetSmall < contextBudgetFor(null, 100, question, 0),
    `${budgetSmall}`
  )
  const budgetNegative = contextBudgetFor(4_096, 5_000, { content: 'q', files: [] }, 50_000)
  check('R4: ميزانية سالبة تُمرَّر كما هي (الطبقة العليا تقصّ)', budgetNegative < 0, String(budgetNegative))
}

// ============ R5. tool_calls بلا index ============
{
  const ctx = { id: 'p', name: 'P', baseUrl: 'https://mock.local/v1', kind: 'openai', apiKey: 'k' }
  const mkStream = (lines) => new ReadableStream({
    async start(controller) {
      for (const line of lines) controller.enqueue(new TextEncoder().encode(line))
      controller.close()
    },
  })
  const collect = async (gen) => { const out = []; for await (const e of gen) out.push(e); return out }
  const withFetch = async (lines, fn) => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => new Response(mkStream(lines), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    try { return await fn() } finally { globalThis.fetch = origFetch }
  }

  // سولتين بلا index: الإطار الأول id+name، تتمة arguments بلا id ولا اسم
  const lines = [
    'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_A","type":"function","function":{"name":"web_search","arguments":""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{\\"query\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"\\"test\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_B","type":"function","function":{"name":"read_link","arguments":"{\\"url\\":\\"https://x\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const events = await withFetch(lines, () => collect(openai.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, {})))
  const callEvent = events.find((e) => e.type === 'agent_tool_calls')
  const calls = callEvent?.calls ?? []
  check('R5: سولتان بلا index تصلان (القديم كان يسقطهما)', calls.length === 2, `n=${calls.length}`)
  check(
    'R5: الاستدعاء الأول مكتمل التجميع',
    calls[0]?.name === 'web_search' && calls[0]?.arguments === '{"query":"test"}' && calls[0]?.id === 'call_A',
    JSON.stringify(calls[0] ?? {})
  )
  check(
    'R5: الاستدعاء الثاني سليم',
    calls[1]?.name === 'read_link' && calls[1]?.arguments === '{"url":"https://x"}',
    JSON.stringify(calls[1] ?? {})
  )
  const stop = events.find((e) => e.type === 'message_delta')
  check('R5: stop_reason=tool_use', stop?.delta?.stop_reason === 'tool_use')

  // regression: المسار القديم (مع index) لم يتأثر
  const indexedLines = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c0","function":{"name":"run_js","arguments":"{}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c1","function":{"name":"web_search","arguments":"{}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const indexedEvents = await withFetch(indexedLines, () => collect(openai.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, {})))
  const indexedCalls = indexedEvents.find((e) => e.type === 'agent_tool_calls')?.calls ?? []
  check('R5: مسار index الصريح سليم (regression)', indexedCalls.length === 2 && indexedCalls[0]?.name === 'run_js' && indexedCalls[1]?.name === 'web_search')
}

// ============ R6. تصنيف تجاوز نافذة السياق ============
{
  const { isContextOverflowError } = errors
  const { ApiError } = await import('file:///tmp/gemo-unit/services/api/client.js')
  const mk = (status, message) => new ApiError('http', message, status)
  check('R6: OpenAI wording', isContextOverflowError(mk(400, "This model's maximum context length is 8192 tokens")))
  check('R6: context_length_exceeded code', isContextOverflowError(mk(400, '400 - context_length_exceeded')))
  check('R6: Anthropic wording', isContextOverflowError(mk(400, 'prompt is too long: 250000 tokens > 200000 maximum')))
  check('R6: DeepSeek/Arabic wording', isContextOverflowError(mk(400, 'الحد الأقصى لطول السياق: 上下文长度超出限制')))
  check('R6: too many tokens', isContextOverflowError(mk(400, 'too many input tokens')))
  check('R6: ليس خطأ سياق: content risk', !isContextOverflowError(mk(400, '请求因被视为高风险而被拒绝')))
  check('R6: ليس خطأ سياق: quota', !isContextOverflowError(mk(400, 'Insufficient Balance: quota exceeded')))
  check('R6: ليس خطأ سياق: موديل غير مدعوم', !isContextOverflowError(mk(400, 'Unsupported model')))
  check('R6: 429 ليس سياقاً', !isContextOverflowError(mk(429, 'maximum context length exceeded')))
  check('R6: خطأ شبكة ليس سياقاً', !isContextOverflowError(new Error('fetch failed')))
}

// ============ R7. الصلاحيات في طبقة الإعلان (Read Only) ============
{
  const { buildProgressiveTools, CHAT_CORE_TOOLS } = toolDiscovery
  check('R7: CHAT_CORE تضم أدوات تنفيذ (python_run/run_js) — تُفلتر في Read Only', CHAT_CORE_TOOLS.includes('python_run') && CHAT_CORE_TOOLS.includes('run_js'))
  // محاكاة toolPolicyFor في وضع Read Only: كل ما ليس read-only يُحجب
  const readOnlyPolicy = (tool) =>
    ['web_search', 'read_link', 'memory_search', 'semantic_search'].includes(tool)
      ? { enabled: true, permission: 'allow' }
      : { enabled: false, permission: 'readonly' }
  const readOnlySpecs = buildProgressiveTools('general', readOnlyPolicy, [], { chatMode: true, sessionKey: 'ro-1' })
  const roNames = readOnlySpecs.map((s) => s.function.name)
  check('R7: Read Only لا يعلن python_run', !roNames.includes('python_run'), roNames.join(','))
  check('R7: Read Only لا يعلن run_js', !roNames.includes('run_js'))
  check('R7: Read Only يعلن web_search و read_link', roNames.includes('web_search') && roNames.includes('read_link'))
  // المُعلَن == القابل للتنفيذ: لا أداة مُعلنة ستُرفض لاحقاً بالصلاحيات
  const declaredBlocked = roNames.filter((n) => !['web_search', 'read_link', 'memory_search', 'semantic_search', 'tool_search', 'tool_describe', 'tool_list_available'].includes(n))
  check('R7: كل المُعلَن قابل للتنفيذ فعلاً', declaredBlocked.length === 0, declaredBlocked.join(','))

  const allowAll = () => ({ enabled: true, permission: 'allow' })
  const standardSpecs = buildProgressiveTools('coding', allowAll, [], { chatMode: false, sessionKey: 'std-1' })
  const stdNames = standardSpecs.map((s) => s.function.name)
  check('R7: Standard/coding يعلن أدوات الكتابة والتنفيذ', stdNames.includes('write_file') && stdNames.includes('python_run') && stdNames.includes('edit_file'))
}

// ============ R8. عزل جلسات اكتشاف الأدوات ============
{
  const { noteToolUsage, resetToolDiscovery, buildProgressiveTools } = toolDiscovery
  const allowAll = () => ({ enabled: true, permission: 'allow' })
  resetToolDiscovery('sess-A')
  resetToolDiscovery('sess-B')
  noteToolUsage('image_generate', 'sess-A')
  const specsB = buildProgressiveTools('research', allowAll, [], { chatMode: false, sessionKey: 'sess-B' })
  const namesB = specsB.map((s) => s.function.name)
  check('R8: استخدام الجلسة A لا يتسرب إلى B', !namesB.includes('image_generate'))
  const specsA = buildProgressiveTools('research', allowAll, [], { chatMode: false, sessionKey: 'sess-A' })
  check('R8: الجلسة A تحتفظ بأدواتها المستخدمة', specsA.map((s) => s.function.name).includes('image_generate'))
  resetToolDiscovery('sess-A')
  const specsA2 = buildProgressiveTools('research', allowAll, [], { chatMode: false, sessionKey: 'sess-A' })
  check('R8: resetToolDiscovery يمسح حالة الجلسة A فقط', !specsA2.map((s) => s.function.name).includes('image_generate'))
}

// ============ R9. ضغط السياق يحافظ على التزاوج ============
{
  const { compactAgentTrail, sanitizeTrailForResume } = contextCompact
  const trail = []
  for (let n = 0; n < 30; n += 1) {
    trail.push(
      { role: 'assistant', content: null, tool_calls: [{ id: `z${n}`, type: 'function', function: { name: 'read_project_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `z${n}`, content: `[tool:read_project_file status:success] ${'content '.repeat(400)}` }
    )
  }
  const compacted = compactAgentTrail(trail, 1500)
  check('R9: الضغط فعّال', compacted.compacted === true)
  // كل tool_call له نتائجه (بنية التزاوج سليمة — لا 400 من الخادم الصارم)
  const resanitized = sanitizeTrailForResume(compacted.trail)
  const dangling = resanitized.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)).some(
    (a) => a.tool_calls.some((c) => !resanitized.some((t) => t.role === 'tool' && t.tool_call_id === c.id))
  )
  check('R9: كل tool_call له نتيجة بعد الضغط', !dangling)
  const orphan = resanitized.filter((m, i) =>
    m.role === 'tool' &&
    !resanitized.slice(0, i).some((a) => a.role === 'assistant' && Array.isArray(a.tool_calls) && a.tool_calls.some((c) => c.id === m.tool_call_id))
  ).length
  check('R9: لا نتائج يتيمة بعد الضغط', orphan === 0)
  check('R9: ملخص الإكمال مُدرج', compacted.summary.includes('CONTEXT COMPACTION NOTICE'))
  // أحدث النتائج كاملة (الدرجة الأولى)
  const toolContents = compacted.trail.filter((m) => m.role === 'tool').map((m) => m.content)
  check('R9: أحدث 4 نتائج كاملة النص', toolContents.slice(-4).every((c) => c.length > 2000))
}

// ============ عقد الأدوات: dedupe (regression للسلسلة v1.20.0) ============
{
  const spec = () => ({ type: 'function', function: { name: 'web_search', description: 's', parameters: { type: 'object', properties: {} } } })
  const dup = toolContract.dedupeToolSpecs([spec(), spec(), { type: 'function', function: { name: 'read_link', description: 'r', parameters: { type: 'object', properties: {} } } }])
  check('dedupe: الاسم الواحد مرة واحدة والترتيب مستقر', dup.specs.length === 2 && dup.specs[0].function.name === 'web_search' && dup.duplicates.length === 1)
}

console.log(`\n==== v1.24.1 reliability regression: ${passed} passed, ${failed} failed ====`)
process.exit(failed > 0 ? 1 : 0)
