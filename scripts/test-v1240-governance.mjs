#!/usr/bin/env node
/**
 * Gemo v1.24.0 — بوابة الحوكمة والأمن (unit):
 * PHASE 3/4/5/6/12 — تصنيف قدرات الإضافات (بديل allow الصامت)، إغلاق ثغرة
 * api_request (PUT/DELETE ليست قراءة)، إعادة التحقق بعد نافذة الموافقة،
 * إشارة الإلغاء للمنفّذ البعيد، fail-closed لحزام MCP، خطافات دورة الحياة
 * (ترتيب/عزل/مهلة/abort/عودية/رفض للتشديد فقط)، توصيل النية الحتمي، عزل
 * DEV_LOOP عن الشات، سقف ميزانية مهارات التكامل، حذف الإعداد الميت.
 * 运行：node scripts/test-v1240-governance.mjs
 */
import { readFileSync } from 'node:fs'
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

const src = (rel) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), 'utf8')
const streamSrc = src('services/chat/store/stream.ts')
const engineSrc = src('services/chat/store/engine.ts')
const mcpSrc = src('services/agent/mcpManager.ts')
const executorsSrc = src('services/agent/toolExecutors.ts')
const mainSrc = src('main.tsx')

const { pluginTools, permissions, integrationsStore, lifecycleHooks, engineSettings, intentClassifier, orchestrator } =
  await buildAndGet()

let passed = 0
const ok = (name, cond, detail = '') => {
  if (cond) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    process.exitCode = 1
  }
}

// ============================================================
// G1 — Plugin per-action capability classification (PHASE 4 / P0)
// ============================================================

// بلا اتصال: fail-closed (لا تنفيذ ولا إعلان صامت)
const disconnectedRead = pluginTools.getPluginToolPolicy('github_read_file')
ok('G1a disconnected plugin read tool fails closed', disconnectedRead.enabled === false && disconnectedRead.permission === 'deny', JSON.stringify(disconnectedRead))

const disconnectedWrite = pluginTools.getPluginToolPolicy('github_write_file')
ok('G1b disconnected plugin write tool fails closed', disconnectedWrite.enabled === false && disconnectedWrite.permission === 'deny')

ok('G1c unknown plugin name denies', pluginTools.getPluginToolPolicy('not_a_plugin_tool').permission === 'deny')

// خريطة القدرات تغطي كل أداة معلنة (لا فئة مفقودة)
const declaredNames = pluginTools.PLUGIN_TOOLS.map((tool) => tool.name)
const classifiedNames = Object.keys(pluginTools.PLUGIN_TOOL_CAPABILITY)
ok(
  'G1d capability map covers every declared plugin tool exactly',
  declaredNames.length === classifiedNames.length && declaredNames.every((name) => classifiedNames.includes(name)),
  `declared=${declaredNames.length} classified=${classifiedNames.length}`
)

// الاتصال الحقيقي: القراءة allow والكتابة الخارجية ask
integrationsStore.saveAppConnection('github', 'ghp_gemo_unit_test_token_not_a_real_secret')
const readPolicy = pluginTools.getPluginToolPolicy('github_read_file')
ok('G1e connected read tool → allow', readPolicy.enabled === true && readPolicy.permission === 'allow', JSON.stringify(readPolicy))
const writePolicy = pluginTools.getPluginToolPolicy('github_write_file')
ok('G1f external write (github_write_file) → ask (no more silent allow)', writePolicy.enabled === true && writePolicy.permission === 'ask', JSON.stringify(writePolicy))

// كل الأدوات الأخرى في خريطة القراءة فعلًا (التصنيف الصريح القابل للاختبار)
const readCapTools = classifiedNames.filter((name) => pluginTools.PLUGIN_TOOL_CAPABILITY[name] === 'read')
ok(
  'G1g read class = exactly the 10 read-only plugin tools',
  readCapTools.length === 10 && !readCapTools.includes('github_write_file') && readCapTools.includes('slack_search'),
  readCapTools.join(',')
)

// التكامل مع قرار الصلاحية الموحد (Standard الافتراضي)
permissions.setPermissionMode('standard')
ok('G1h standard + plugin write → approve (approval required)', permissions.resolvePermission('github_write_file', writePolicy).action === 'approve')
ok('G1i standard + plugin read → run', permissions.resolvePermission('github_read_file', readPolicy).action === 'run')

// Read Only يمنع الإضافات كلها (قراءة وكتابة)
permissions.setPermissionMode('readonly')
ok('G1j readonly blocks plugin read', permissions.resolvePermission('github_read_file', readPolicy).action === 'block')
ok('G1k readonly blocks plugin write', permissions.resolvePermission('github_write_file', writePolicy).action === 'block')

// Full Access يُنفّذ المعتاد مباشرة، والأرضية الصلبة (v1.25.0) تُبقي الكتابة
// الخارجية للإضافات موافقة (أثر خارجي لا يخطّه أي وضع) — وdeny يبقى مرفوضًا
permissions.setPermissionMode('full')
ok('G1l full access keeps approval for external-write plugin (hard floor)', permissions.resolvePermission('github_write_file', writePolicy).action === 'approve')
ok('G1l2 full access auto-runs non-sensitive ask policy (plugin read)', permissions.resolvePermission('github_read_file', { enabled: true, permission: 'ask' }).action === 'run')
ok('G1m full access never bypasses deny', permissions.resolvePermission('github_read_file', { enabled: false, permission: 'deny' }).action === 'block')

// تطبيق مُعطّل في الجلسة → enabled=false (أصدق من فشل HTTP لاحق)
permissions.setPermissionMode('standard')
integrationsStore.setPluginAppDisabled('github', true)
const disabledPolicy = pluginTools.getPluginToolPolicy('github_read_file')
ok('G1n session-disabled app → permission-layer block', disabledPolicy.enabled === false && disabledPolicy.permission === 'deny', JSON.stringify(disabledPolicy))
integrationsStore.setPluginAppDisabled('github', false)

// ============================================================
// G2 — api_request read-method gate (P0: PUT/DELETE are not reads)
// ============================================================

ok('G2a stream gates read-method to GET/HEAD only', streamSrc.includes("['GET', 'HEAD'].includes("))
ok('G2b old "anything-not-POST is a read" hole is gone', !streamSrc.includes(".toUpperCase() !== 'POST'"))
ok('G2c gate comment documents the root fix', streamSrc.includes('P0 安全根修'))

// ============================================================
// G3 — Permission re-validation after the approval window (P0)
// ============================================================

const approvalIdx = streamSrc.indexOf('await requestToolApproval(')
// v1.49.0: revalidation uses the unified gate signature (origin passed explicitly)
const revalidationIdx = streamSrc.indexOf("if (resolvePermission(name, policy, toolOrigin).action === 'block') {\n                  settleStage(permissionStageId, 'failed', 'permission revoked during approval window'")
ok('G3a post-approval revalidation exists', revalidationIdx > -1)
ok(
  'G3b revalidation runs AFTER the approval await (order matters)',
  approvalIdx > -1 && revalidationIdx > approvalIdx,
  `approval@${approvalIdx} reval@${revalidationIdx}`
)
ok('G3c revalidation pairs an honest blocked result', streamSrc.includes('was blocked after approval'))

// ============================================================
// G4 — Lifecycle hooks (PHASE 5)
// ============================================================

// G4a ترتيب حتمي: priority تصاعدي ثم seq (التعادل بترتيب التسجيل — sort مستقر)
{
  const reg = lifecycleHooks.createHookRegistry()
  const order = []
  reg.registerHook('afterToolCall', () => order.push('b'), { priority: 10, id: 'b' })
  reg.registerHook('afterToolCall', () => order.push('first'), { priority: 0, id: 'f1' })
  reg.registerHook('afterToolCall', () => order.push('second'), { priority: 0, id: 'f2' })
  const res = await reg.emitHook('afterToolCall', { sessionId: 's', tool: 't', ok: true, ms: 1, source: 'builtin' })
  ok('G4a deterministic order (priority then registration)', order.join(',') === 'first,second,b', order.join(','))
  ok('G4a2 all handlers ran', res.ran === 3 && res.errors.length === 0 && res.vetoes.length === 0)
}

// G4b عزل المشترك: استثناء لا يوقف البقية ولا يفشل العملية
{
  const reg = lifecycleHooks.createHookRegistry()
  reg.registerHook('afterToolCall', () => {
    throw new Error('boom')
  }, { id: 'bad' })
  let afterRan = false
  reg.registerHook('afterToolCall', () => {
    afterRan = true
  })
  const res = await reg.emitHook('afterToolCall', { sessionId: 's', tool: 't', ok: true, ms: 1, source: 'builtin' })
  ok('G4b handler exception is isolated and recorded', res.errors.length === 1 && res.errors[0].id === 'bad' && afterRan === true)
}

// G4b2 المهلة المحدودة: خطاف معلّق لا يعلّق emit
{
  const reg = lifecycleHooks.createHookRegistry()
  reg.registerHook('beforeToolCall', () => new Promise(() => {}), { timeoutMs: 40, id: 'hang' })
  const t0 = Date.now()
  const res = await reg.emitHook('beforeToolCall', { sessionId: 's', tool: 't', args: {}, permissionAction: 'run' })
  const elapsed = Date.now() - t0
  ok('G4b2 hanging hook bounded by timeout', res.errors.length === 1 && res.errors[0].message.includes('timed out') && elapsed < 1_500, `${elapsed}ms`)
}

// G4c الرفض للتشديد فقط: beforeToolCall وحده يجمع vetoes؛ النقاط الأخرى لا
{
  const reg = lifecycleHooks.createHookRegistry()
  reg.registerHook('afterToolCall', () => ({ veto: true, reason: 'cannot veto here' }))
  const res = await reg.emitHook('afterToolCall', { sessionId: 's', tool: 't', ok: false, ms: 2, source: 'mcp' })
  ok('G4c observational points cannot veto (no result mutation)', res.vetoes.length === 0)

  const reg2 = lifecycleHooks.createHookRegistry()
  reg2.registerHook('beforeToolCall', () => ({ veto: true, reason: 'deny by declared policy' }))
  const res2 = await reg2.emitHook('beforeToolCall', { sessionId: 's', tool: 't', args: {}, permissionAction: 'run' })
  ok('G4c2 beforeToolCall may reject (tighten-only direction)', res2.vetoes.length === 1 && res2.vetoes[0].reason === 'deny by declared policy')
}

// G4d العودية: emit لنفس النقطة داخل جولتها = مرفوض فورًا (لا تنفيذ مزدوج)
{
  const reg = lifecycleHooks.createHookRegistry()
  let innerSkip = null
  let outerRan = 0
  reg.registerHook('beforeToolCall', async () => {
    outerRan += 1
    const inner = await reg.emitHook('beforeToolCall', { sessionId: 's', tool: 't', args: {}, permissionAction: 'run' })
    innerSkip = inner.skipReason
  })
  await reg.emitHook('beforeToolCall', { sessionId: 's', tool: 't', args: {}, permissionAction: 'run' })
  ok('G4d reentrant emit for the same point is skipped', outerRan === 1 && innerSkip === 'reentrant', `outer=${outerRan} inner=${innerSkip}`)
}

// G4e الإلغاء: abort قبل البدء → skipped؛ abort أثناء الجولة يوقف البقية
{
  const reg = lifecycleHooks.createHookRegistry()
  const ctl = new AbortController()
  ctl.abort()
  const res = await reg.emitHook('afterToolCall', { sessionId: 's', tool: 't', ok: true, ms: 0, source: 'builtin' }, { signal: ctl.signal })
  ok('G4e aborted signal skips emit entirely', res.skipped === true && res.skipReason === 'aborted')

  const reg2 = lifecycleHooks.createHookRegistry()
  const ctl2 = new AbortController()
  let secondRan = false
  reg2.registerHook('afterToolCall', () => ctl2.abort())
  reg2.registerHook('afterToolCall', () => {
    secondRan = true
  })
  const res2 = await reg2.emitHook('afterToolCall', { sessionId: 's', tool: 't', ok: true, ms: 0, source: 'builtin' }, { signal: ctl2.signal })
  ok('G4e2 abort mid-round stops remaining handlers', secondRan === false && res2.skipReason === 'aborted')
}

// G4f بلا تسريب: إلغاء التسجيل يزيل فعليًا؛ السقف المطلق fail-closed
{
  const reg = lifecycleHooks.createHookRegistry()
  const un = reg.registerHook('afterToolCall', () => {})
  ok('G4f registered → count 1', reg.subscriberCount('afterToolCall') === 1)
  un()
  ok('G4f2 unregister removes the handler', reg.subscriberCount('afterToolCall') === 0 && reg.subscriberCount() === 0)

  const reg2 = lifecycleHooks.createHookRegistry()
  let threw = false
  try {
    for (let i = 0; i < 33; i += 1) {
      reg2.registerHook('afterToolCall', () => {})
    }
  } catch {
    threw = true
  }
  ok('G4f3 registration cap enforced (fail-closed, no silent replace)', threw && reg2.subscriberCount('afterToolCall') === 32)
}

// G4g المفرد الإنتاجي موجود بنقاطه التسع
{
  ok('G4g runtime singleton exposes the emit API', typeof lifecycleHooks.runtimeHooks.emitHook === 'function' && typeof lifecycleHooks.runtimeHooks.registerHook === 'function')
  const empty = await lifecycleHooks.runtimeHooks.emitHook('onApprovalRequired', { sessionId: 's', tool: 't' })
  ok('G4g2 emit with zero subscribers is a no-op success', empty.ran === 0 && empty.vetoes.length === 0 && empty.errors.length === 0)
}

// G4h المسار الحقيقي يبث النقاط التسع كلها (عقد الأسلاك — stream.ts؛ regex يسمح بسطر متعدد)
for (const point of ['onSessionStart', 'onSessionEnd', 'beforeModelRequest', 'afterModelResponse', 'beforeToolCall', 'afterToolCall', 'onApprovalRequired', 'beforeCompaction', 'afterCompaction']) {
  ok(`G4h stream.ts emits "${point}"`, new RegExp(`emitHook\\(\\s*'${point}'`).test(streamSrc), `emitHook('${point}'`)
}
ok('G4i main.tsx registers the first-party diagnostics bridge', mainSrc.includes("runtimeHooks.registerHook('afterModelResponse'") && mainSrc.includes('recordDiagnosticEvent'))

// ============================================================
// G5 — MCP harness fail-closed (P0)
// ============================================================

ok('G5a harness crash fails closed (no activation)', mcpSrc.includes('harnessOk = false') && (mcpSrc.split('harnessOk = true').length - 1) === 1, `trueCount=${mcpSrc.split('harnessOk = true').length - 1}`)
ok('G5b crash reason recorded honestly', mcpSrc.includes('harness crashed'))

// ============================================================
// G6 — Remote executor inherits the session abort signal (P0)
// ============================================================

ok('G6a buildExecutionRequest receives context.signal', executorsSrc.includes('buildExecutionRequest(kind, input, context.signal)'))
ok('G6b no more hardwired undefined signals', !executorsSrc.includes('undefined as AbortSignal | undefined'))

// ============================================================
// G7 — Deterministic preflight intent wired into chat routing (PHASE 2A)
// ============================================================

ok('G7a classifyMode receives the real intent (no more intent: null)', streamSrc.includes('intent: chatIntent') && !streamSrc.includes('intent: null,'))
ok('G7b chatSilentTools requires needTools && confidence >= 0.6', streamSrc.includes('chatIntent.needTools') && streamSrc.includes('chatIntent.confidence >= 0.6'))

{
  const greet = intentClassifier.classifyChatIntent('hello')
  ok('G7c greeting → no tools (tool-free chat)', greet.needTools === false)
  const code = intentClassifier.classifyChatIntent('write a python script that sorts a list')
  ok('G7c2 code intent detected with confidence >= 0.6', code.needTools === true && code.domain === 'code' && code.confidence >= 0.6)
  const web = intentClassifier.classifyChatIntent('search the web for the latest news')
  ok('G7c3 web intent detected', web.needTools === true && web.domain === 'web')
  const short = intentClassifier.classifyChatIntent('hi')
  ok('G7c4 sub-4-char input → null intent (chat_direct)', short.needTools === false && short.confidence === 0)
}

{
  const decision = orchestrator.classifyMode({ mode: 'chat', forceTools: false, intent: { needTools: true, domain: 'code', confidence: 0.8 }, adaptiveChatTools: true })
  ok('G7d confident intent → chat_augmented', decision.mode === 'chat_augmented')
  const direct = orchestrator.classifyMode({ mode: 'chat', forceTools: false, intent: { needTools: false, domain: null, confidence: 0 }, adaptiveChatTools: true })
  ok('G7d2 no intent → chat_direct (absence is the default)', direct.mode === 'chat_direct')
  const forced = orchestrator.classifyMode({ mode: 'chat', forceTools: true, intent: null, adaptiveChatTools: false })
  ok('G7d3 @tools force still wins', forced.mode === 'chat_augmented')
  const agent = orchestrator.classifyMode({ mode: 'agent', forceTools: false, intent: null, adaptiveChatTools: false })
  ok('G7d4 agent session unchanged', agent.mode === 'agent_loop')
}

// ============================================================
// G8 — Prompt isolation, budget, dead settings (PHASE 6 / 12)
// ============================================================

// G8a DEV_LOOP لا يدخل الشات ولا DeepSeek — فقط حلقة الأدوات الحقيقية
ok('G8a getSystemPrompt gates DEV_LOOP explicitly', engineSrc.includes('if (opts?.developmentLoop === true)'))
ok('G8b stream enables it only for agent sessions with tools', streamSrc.includes('developmentLoop: isAgentSession && toolsEnabled'))

// G8c عقد الأدوات الخفيفة يطابق CHAT_CORE_TOOLS الفعلي (بلا api_request ولا agent-only tools)
{
  const start = streamSrc.indexOf("'LIGHT TOOL CONTRACT'")
  const end = streamSrc.indexOf("].join('\\n')", start)
  // فقط أسطر النص الفعلي — تعليقات شرح الإصلاح مستبعدة
  const block = streamSrc.slice(start, end).split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')
  ok('G8c light contract block found', start > -1 && end > start)
  ok('G8c2 no undeclared api_request in chat contract', !block.includes('api_request'))
  ok('G8c3 no agent-only read_project_file/preview_run in chat contract', !block.includes('read_project_file') && !block.includes('preview_run'))
}

// G8d سقف ميزانية مهارات التكامل (سلوكي) — v1.25.0: السقفان من الإعدادات
// (4000 لكل مهارة / 24000 إجماليًا) بدل 2000/8000 الثابتة
{
  integrationsStore.addSkill({ name: 'long-skill', prompt: 'x'.repeat(5_000) })
  const one = integrationsStore.getSkillPrompt()
  ok('G8d oversized skill truncated honestly', one.includes('truncated to 4000 chars'))
  for (let i = 0; i < 16; i += 1) {
    integrationsStore.addSkill({ name: `bulk-${i}`, prompt: 'y'.repeat(1_500) })
  }
  const many = integrationsStore.getSkillPrompt()
  ok('G8d2 total budget enforced with omitted note', many.includes('omitted to keep the context budget') && many.length < 29_000, `len=${many.length}`)
}

// G8e الإعداد الميت autonomyLevel حُذف (لا حقل ولا افتراضي ولا قارئ)
{
  const settings = engineSettings.getEngineSettings()
  ok('G8e autonomyLevel removed from live state', !('autonomyLevel' in settings))
  ok('G8e2 no autonomyLevel anywhere in the settings module', !src('services/agent/engineSettings.ts').includes('autonomyLevel:'))
}

// G8f واجهة __gemoBus: تشخيص للقراءة فقط (بلا publish/subscribe/reset — PHASE 5 facade fidelity)
ok('G8f window.__gemoBus is a read-only diagnostic facade', mainSrc.includes('.__gemoBus = {') && mainSrc.includes('snapshot: cognitiveBus.snapshot') && mainSrc.includes('subscriberCount: cognitiveBus.subscriberCount'))
ok('G8f2 no publish/subscribe/reset leak on window', !mainSrc.includes('publish: cognitiveBus.publish') && !mainSrc.includes('subscribe: cognitiveBus.subscribe') && !mainSrc.includes('reset: cognitiveBus.reset'))

console.log(`\nv1240-governance: ${passed} checks passed${process.exitCode === 1 ? ' (WITH FAILURES)' : ''}`)
