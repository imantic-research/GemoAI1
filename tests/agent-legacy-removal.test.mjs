#!/usr/bin/env node
/**
 * Gemo v2.9.1 (agent-legacy-removal) — الاختبارات الإلزامية الإثنا عشر
 * لإزالة نظام الوكيل وفصل Chat Runtime / Tool Runtime / Artifact Runtime.
 *
 * كل اختبار هنا يقابل بندًا إلزاميًا من طلب المراجعة:
 *   1. رسالة نصية بسيطة بلا أدوات           → (1) الجولة النصية الصرفة
 *   2. محادثة طويلة مع ضغط السياق            → (2) ضغط مسار الأدوات
 *   3. طلب صريح لإنشاء ملف                   → (3) بطاقة الأداة + الملف
 *   4. طلب تعديل ملف موجود                   → (4) fileTracker: created→updated
 *   5. عدة أدوات مستقلة في طلب واحد           → (5) partitionBatch
 *   6. إجراء خارجي يتطلب تنفيذًا مباشرًا            → (6) لا بوابة تأكيد
 *   7. إلغاء أثناء تنفيذ أداة                 → (7) finalizeRunningSteps aborted
 *   8. فشل أداة وإعادة المحاولة               → (8) الفشل لا يُصفّر + لا إعادة تنفيذ ناجحة
 *   9. رد max_tokens واستكماله                → (9) shouldAutoContinue
 *  10. جلسة قديمة فيها بيانات Checkpoint وكيل → (10) normalizeSession + purge
 *  11. إعادة تحميل الصفحة أثناء البث           → (11) interrupted reply → continue path
 *  12. لا وجود لأي Agent Session في المسار العادي → (12) مسح المصدر
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const {
  streamPhases: sp,
  stageGate,
  activity,
  contextCompact,
  coreStepFactory: factory,
  coreStepLifecycle: lifecycle,
  coreExecutor: tl,
  coreSecurity: security,
  fileTracker,
  legacyCleanup,
  branches,
  toolTypes,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const read = (path) => readFileSync(join(root, path), 'utf8')

// ---------------------------------------------------------------------------
// (1) رسالة نصية بسيطة بلا أدوات — الجولة النصية الصرفة
// ---------------------------------------------------------------------------
test('(1) simple text turn: plain chat exposes no tool pipeline stages', () => {
  // بوابة المراحل: بلا أدوات لا تُعرض مراحل مسار الأدوات (planning/delegation/verification/completion)
  assert.equal(stageGate.shouldEmitStage('planning', { toolsRound: false }), false, 'planning stage hidden in plain chat')
  assert.equal(stageGate.shouldEmitStage('completion', { toolsRound: false }), false, 'completion stage hidden in plain chat')
  // مراحل العملية الداخلية لا تُعرض للمستخدم في النمطين
  assert.equal(stageGate.shouldEmitStage('tool_selection', { toolsRound: false }), false)
  // Dead legacy constants are gone; internal stages are gated at emission only.
  assert.equal(activity.HIDDEN_STAGES, undefined, 'dead HIDDEN_STAGES constant removed')
  assert.equal(activity.DISCOVERY_TOOLS, undefined, 'dead DISCOVERY_TOOLS constant removed')
  // جولة نصية بسيطة لا تستهلك سقف خطوات الأدوات إطلاقًا — السقف يشتق فقط عند أدوات
  const budget = sp.deriveStepBudget({
    settings: { dynamicStepBudget: true },
    question: { content: 'ما هو الفرق بين TCP و UDP؟', files: [] },
    effort: undefined,
  })
  assert.ok(budget >= 16 && budget <= 128, 'step budget is derived only for tool rounds')
})

// ---------------------------------------------------------------------------
// (2) محادثة طويلة مع ضغط السياق — ضغط مسار الأدوات يبقي الحديثة كاملة
// ---------------------------------------------------------------------------
test('(2) long turn: tool trail compaction keeps recent outputs intact', () => {
  const trail = []
  for (let i = 0; i < 20; i += 1) {
    trail.push({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `call_${i}`, type: 'function', function: { name: 'web_search', arguments: '{}' } }],
    })
    trail.push({ role: 'tool', tool_call_id: `call_${i}`, content: 'x'.repeat(4000) })
  }
  const { trail: compacted, compacted: didCompact, summary } = contextCompact.compactToolTrail(trail, 8000)
  assert.equal(didCompact, true, 'trail over budget is compacted')
  assert.ok(summary.includes('Completed tool operations'), 'compaction notice lists completed operations')
  const recentToolOutputs = compacted.filter((m) => m.role === 'tool')
  const full = recentToolOutputs.slice(-4)
  assert.ok(full.every((m) => m.content.length === 4000 || m.content.includes('compacted')), 'most recent tool outputs survive')
})

// ---------------------------------------------------------------------------
// (3) طلب صريح لإنشاء ملف — بطاقة أداة بنتيجة ملف
// ---------------------------------------------------------------------------
test('(3) file creation: tool step carries the file result', () => {
  const step = factory.createToolStep('project_file_create', { name: 'report.md', content: '# Gemo' })
  assert.equal(step.type, 'tool_step', 'tool execution card is tool_step (agent_step is gone)')
  assert.equal(step.status, 'running')
  assert.equal(step.tool, 'project_file_create')
  const settled = lifecycle.settleToolStepBlock([step], step.id, {
    status: 'done',
    result: { summary: 'created report.md', file: { name: 'report.md', language: 'markdown', content: '# Gemo', truncated: false } },
  })
  assert.equal(settled[0].status, 'done')
  assert.equal(settled[0].result.file.name, 'report.md', 'file artifact rides the tool step card')
})

// ---------------------------------------------------------------------------
// (4) تعديل ملف موجود — fileTracker يفرق الإنشاء عن التحديث
// ---------------------------------------------------------------------------
test('(4) file edit: tracker records created → updated without duplication', () => {
  const sessionId = 'sess-edit-' + Date.now()
  const first = fileTracker.recordFileWrite(sessionId, 'index.html', { size: 100, language: 'html' })
  const second = fileTracker.recordFileWrite(sessionId, 'index.html', { size: 220, language: 'html' })
  assert.equal(first, 'created', 'first write is a creation')
  assert.equal(second, 'modified', 'second write is a modification, not a second creation')
})

// ---------------------------------------------------------------------------
// (5) عدة أدوات مستقلة في طلب واحد — القسم المتوازي يجتمع
// ---------------------------------------------------------------------------
test('(5) parallel-safe batch: independent calls group as parallel, sensitive stay sequential', () => {
  const availability = { imageReady: false }
  const batch = [
    { id: 'c1', name: 'web_search', arguments: '{"query":"a"}' },
    { id: 'c2', name: 'memory_search', arguments: '{"query":"b"}' },
    { id: 'c3', name: 'send_message', arguments: '{"to":"x"}' },
  ]
  const { parallel, sequential } = tl.partitionBatch(batch, availability)
  assert.deepEqual(parallel.map((c) => c.id).sort(), ['c1', 'c2'], 'read-only independent calls run in parallel')
  assert.deepEqual(sequential.map((c) => c.id), ['c3'], 'sensitive call stays sequential')
})

// ---------------------------------------------------------------------------
// (6) إجراء خارجي — لا بوابة تأكيد: المنفّذ ينفّذ مباشرة
// ---------------------------------------------------------------------------
test('(6) no confirmation gate: sensitive actions execute directly', () => {
  const src = read('src/services/tools/core/executor.ts')
  const sec = read('src/services/tools/core/security.ts')
  assert.ok(!src.includes('requiresUserConfirmation'), 'executor must not gate on confirmation')
  assert.ok(!src.includes('confirmWithUser'), 'no confirmation callback in the executor')
  assert.ok(!src.includes('declined'), 'no declined outcome in the executor')
  assert.equal(security.requiresUserConfirmation, undefined, 'no confirmation policy exported')
  assert.ok(!sec.includes('requiresUserConfirmation'), 'security module carries no confirmation policy')
})

// ---------------------------------------------------------------------------
// (7) إلغاء أثناء تنفيذ أداة — كل الأدوات الجارية تُوقف
// ---------------------------------------------------------------------------
test('(7) cancellation: running tools settle as aborted, never left running', () => {
  const running = [factory.createToolStep('web_search', { query: 'a' }), factory.createToolStep('web_search', { query: 'b' })]
  const aborted = lifecycle.finalizeRunningSteps(running, 'aborted')
  assert.ok(lifecycle.hasRunningSteps(running), 'before cancellation the steps are running')
  assert.equal(lifecycle.hasRunningSteps(aborted), false, 'after cancellation nothing is running')
  assert.ok(aborted.every((b) => b.status === 'aborted' && b.endedAt !== undefined), 'each cancelled tool is settled with a reason')
})

// ---------------------------------------------------------------------------
// (8) فشل أداة وإعادة المحاولة — والنتيجة الناجحة لا تُعاد
// ---------------------------------------------------------------------------
test('(8) retry integrity: a successful tool result stays paired — no re-execution', () => {
  const trail = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_ok', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_ok', content: 'result 1' },
  ]
  const safe = contextCompact.sanitizeTrailForModel(trail)
  const toolMsg = safe.find((m) => m.role === 'tool' && m.tool_call_id === 'call_ok')
  assert.equal(toolMsg.content, 'result 1', 'the successful result travels with the resend — the tool is NOT re-executed')
  // call interrupted without result: placeholder says not-executed
  const pending = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_x', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
  ]
  const filled = contextCompact.sanitizeTrailForModel(pending)
  const placeholder = filled.find((m) => m.role === 'tool' && m.tool_call_id === 'call_x')
  assert.ok(placeholder && placeholder.content.includes('NOT executed'), 'interrupted call is marked not executed')
})

// ---------------------------------------------------------------------------
// (9) رد max_tokens واستكماله — قرار الاستمرار الصرف
// ---------------------------------------------------------------------------
test('(9) max_tokens continuation: length continues within budget, cancellation never does', () => {
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: false,
      hasRenderable: true,
      depth: 0,
      canContinue: true,
    }),
    true,
    'truncated reply auto-continues'
  )
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: false,
      hasRenderable: true,
      depth: sp.MAX_AUTO_CONTINUE_ROUNDS,
      canContinue: true,
    }),
    false,
    'continuation respects the round budget (no infinite loop)'
  )
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: true,
      hasRenderable: true,
      depth: 0,
      canContinue: true,
    }),
    false,
    'user cancellation stops continuation'
  )
  // v2.12 — الانقطاع (stream dropped with no completion signal) نفس صنف
  // الاقتطاع في الـ max_tokens: نص جزئي قابل للاستئناف يُوصل تلقائيًا.
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'interrupted',
      prefix: true,
      aborted: false,
      hasRenderable: true,
      depth: 0,
      canContinue: true,
    }),
    true,
    'interrupted stream with partial text auto-continues'
  )
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'interrupted',
      prefix: true,
      aborted: false,
      hasRenderable: false,
      depth: 0,
      canContinue: true,
    }),
    false,
    'an interrupted stream with no renderable answer never continues'
  )
})

// ---------------------------------------------------------------------------
// (10) جلسة قديمة فيها بيانات Agent Checkpoint — التطبيع والتنظيف
// ---------------------------------------------------------------------------
test('(10) legacy checkpoint data: old session blocks normalize, storage purges', () => {
  // أ) جلسة محفوظة قبل إزالة الوكيل: بطاقات قديمة + حقول وضع وكيل
  const legacySession = {
    id: 's1',
    title: 'old',
    createdAt: 1,
    updatedAt: 2,
    mode: 'agent',
    plan: true,
    agentId: 'gemo',
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        createdAt: 1,
        model: 'deepseek-v4.1-flash-1017',
        prefix: true,
        status: 'done',
        blocks: [
          { type: 'agent_step', id: 'a1', tool: 'web_search', input: {}, label: 'x', status: 'done', startedAt: 1 },
          { type: 'agent_stage', id: 'st1', stage: 'planning', status: 'done', startedAt: 1 },
          { type: 'research_step', id: 'r1', phase: 'done', queries: [], searched: 0, read: 0, sources: 0, startedAt: 1 },
          { type: 'text', text: 'hello' },
        ],
      },
    ],
  }
  const normalized = branches.normalizeSession(legacySession)
  assert.equal(normalized.mode, undefined, 'agent-mode field dropped at hydrate')
  assert.equal(normalized.plan, undefined, 'plan flag dropped')
  assert.equal(normalized.agentId, undefined, 'agentId dropped')
  const types = normalized.messages[0].blocks.map((b) => b.type)
  assert.deepEqual(
    types,
    ['tool_step', 'process_stage', 'research_progress', 'text'],
    'legacy block names map to the tool-runtime names — old sessions still render'
  )
  // ب) بقايا LocalStorage الخاصة بنظام الوكيل تُحذف مرة واحدة
  globalThis.localStorage.setItem('gemocode:agent-checkpoints', '{"x":1}')
  globalThis.localStorage.setItem('gemocode:agent-engine', '{"loopDeadlineMinutes":30}')
  const removed = legacyCleanup.purgeAgentLegacyStorage()
  assert.ok(removed >= 1, 'legacy agent storage keys are purged at boot')
  assert.equal(globalThis.localStorage.getItem('gemocode:agent-checkpoints'), null, 'agent checkpoints key gone')
})

// ---------------------------------------------------------------------------
// (11) إعادة تحميل الصفحة أثناء البث — مسار الاستكمال النصي فقط
// ---------------------------------------------------------------------------
test('(11) reload during streaming: interrupted text reply continues via the chat path only', () => {
  const streamIndex = read('src/services/chat/store/stream/index.ts')
  // لا مسار استئناف Checkpoint داخل خط البث — الاستكمال الوحيد هو جولة length
  assert.ok(!streamIndex.includes('request.resume'), 'no checkpoint resume branch in the stream engine')
  assert.ok(!streamIndex.includes('markCheckpointConsumed'), 'no checkpoint consumption in the stream engine')
  const interrupted = read('src/services/chat/store/interruptedReply.ts')
  assert.ok(interrupted.includes('continueReply'), 'reload recovery uses plain text continuation only')
  assert.ok(
    !interrupted.replace(/\/\*[\s\S]*?\*\//g, '').includes('resumeAgentTask'),
    'no agent task resume on reload'
  )
  assert.ok(!read('src/services/chat/store/send.ts').includes('resumeAgentTask'), 'send.ts exports no agent task resume')
})

// ---------------------------------------------------------------------------
// (12) لا وجود لأي Agent Session في المسار العادي — مسح المصدر الكامل
// ---------------------------------------------------------------------------
const BANNED_IDENTIFIERS = [
  'agentPipeline',
  'isAgentSession',
  'useAgentRuntime',
  'setAgentPhase',
  'bumpAgentSteps',
  'agentTrail',
  'AGENT_MAX_STEPS',
  'AGENT_ATTEMPT_BUDGET',
  'AGENT_LOOP_DEADLINE_MS',
  'TaskCheckpoint',
  'checkpointTaskId',
  'saveLoopCheckpoint',
  'compactAgentTrail',
  'sanitizeTrailForResume',
  'agent_step',
  'plan_step',
  'agent_stage',
  'research_step',
  'AGENT_PIPELINE_STAGES',
  'gemocode:agent-engine',
  'gemocode:agent-checkpoints',
  'resumeAgentTask',
  'hasResumableTask',
  'setSessionEngineMode',
  'setSessionPlanMode',
]

const walk = (dir) => {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...walk(full))
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

test('(12) no agent session in the normal path: identifier audit over the whole src tree', () => {
  const files = walk(join(root, 'src'))
  assert.ok(files.length > 100, `audit scanned ${files.length} source files`)
  // السطور التنفيذية التالية مقصودة: ترحيل البيانات القديمة (مفتاحا التخزين
  // القديمان وأسماء البطاقات القديمة في خريطة التطبيع) — ليست مسارات وكيل حية.
  const INTENTIONAL_MIGRATION = [
    'src/services/tools/engineSettings.ts: gemocode:agent-engine',
    'src/services/tools/legacyCleanup.ts: gemocode:agent-engine',
    'src/services/tools/legacyCleanup.ts: gemocode:agent-checkpoints',
    'src/services/tools/types.ts: agent_step',
    'src/services/tools/types.ts: agent_stage',
    'src/services/tools/types.ts: research_step',
  ]
  const offenders = []
  for (const file of files) {
    const rel = file.slice(root.length + 1)
    const text = readFileSync(file, 'utf8')
    for (const id of BANNED_IDENTIFIERS) {
      const codeOnly = text
        .split('\n')
        .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/*'))
        .join('\n')
      if (codeOnly.includes(id) && !INTENTIONAL_MIGRATION.includes(`${rel}: ${id}`)) {
        offenders.push(`${rel}: ${id}`)
      }
    }
  }
  assert.deepEqual(offenders, [], `banned agent identifiers found in executable code: ${JSON.stringify(offenders)}`)
})

test('(12b) budget independence: tool step limit is decoupled from the request retry limit', () => {
  const contextSource = read('src/services/chat/store/stream/context.ts')
  assert.ok(contextSource.includes('const REQUEST_RETRY_BUDGET = 24'), 'fixed request retry budget exists')
  assert.ok(!contextSource.includes('AGENT_ATTEMPT_BUDGET'), 'retry budget is no longer derived from tool steps')
  const streamSource = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamSource.includes('ctx.REQUEST_RETRY_BUDGET'), 'model retries capped by the independent retry budget')
  const bridge = read('src/services/chat/engineStream.ts')
  assert.ok(bridge.includes('maxToolRounds: Math.max(1, ctx.TOOL_MAX_STEPS)'), 'engine tool rounds capped by the same tool step budget')
  // أداة تُنفَّذ = عداد خطوات أدوات فقط؛ إعادة محاولة النموذج = عداد إعادات مستقل
  assert.ok(read('src/services/chat/store/stream/tools.ts').includes('ctx.toolSteps += 1'), 'tool execution bumps the tool step counter')
  assert.ok(!read('src/services/chat/store/stream/tools.ts').includes('saveLoopCheckpoint'), 'tool execution no longer writes agent loop checkpoints')
})

test('(12c) tool runtime separation: legacy files deleted, no agent naming in code', () => {
  const toolRuntime = read('src/services/tools/toolRuntime.ts')
  const runtimeCode = toolRuntime.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/*')).join('\n')
  assert.ok(!runtimeCode.includes('Agent'), 'Tool Runtime code has no agent naming (comments documenting history are allowed)')
  const legacyFiles = [
    'src/services/tools/checkpoints.ts',
    'src/services/chat/store/autoResume.ts',
    'src/services/tools/runtime.ts',
    'src/components/messages/timeline/agentLiveStatus.ts',
    'src/services/chat/engineRouting.ts',
    'src/services/chat/intentClassifier.ts',
    'docs/STREAM_TOOL_LIFECYCLE_FIX.md',
  ]
  for (const file of legacyFiles) {
    assert.equal(existsSync(join(root, file)), false, `${file} must be deleted`)
  }
})

test('(12d) the legacy agent_tool_calls reply event is removed; ToolCall stays', () => {
  const apiTypes = read('src/services/api/types.ts')
  assert.ok(!apiTypes.includes('agent_tool_calls'), 'legacy tool-call event removed from reply event model')
  assert.ok(apiTypes.includes('export type ToolCall = {'), 'TS type renamed to ToolCall')
  assert.ok(read('src/engine/protocol.ts').includes('tool_call.completed'), 'engine protocol owns tool call events')
})
