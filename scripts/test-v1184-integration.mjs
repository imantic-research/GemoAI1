#!/usr/bin/env node
/**
 * Gemo v1.18.4 — Stage 6 · Unified Permissions & Observability Gate:
 *   S1  أدوات التنفيذ لا تظهر في READONLY_TOOLS أبدًا (تدقيق ثابت)؛
 *       Read Only يرفض remote_terminal/python/node/git عبر resolver الموحّد؛
 *       Standard مع deny يرفض؛ Full لا يرفع deny أبدًا؛
 *   S2  التشخيص الموحّد: أزمنة/عدّادات فقط — لا مفاتيح ولا محتوى؛
 *       أحداث التنفيذ (local/remote) + صحة البث + أسوأ الأدوات؛
 *   S3  استرجاع الذاكرة بعزل الجلسات (options.sessionId) — working layer لا يعبر؛
 *   S4  مخطط البيانات: AssistantMessage بلا requestSnapshot (بيانات 1.18.3)
 *       يُقرأ كما هو — deriveSnapshot بلا انفجار؛ Checkpoint القديم كذلك.
 * Run: node scripts/test-v1184-integration.mjs
 */
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const u = await buildAndGet()
const diagnostics = await import('file:///tmp/gemo-unit/services/core/diagnostics.js')
const snapshotModule = await import('file:///tmp/gemo-unit/services/chat/requestSnapshot.js')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

console.log('\n── S1. الصلاحيات الموحّدة على أدوات التنفيذ ──')
{
  const perms = u.permissions
  check('S1: أدوات التنفيذ ليست قرائية (تدقيق ثابت)', perms.executionToolsAreNonReadOnly() === true)
  // Read Only يرفض كل أدوات التنفيذ عبر resolver الموحّد
  const before = perms.getPermissionMode()
  perms.setPermissionMode('readonly')
  for (const tool of ['remote_terminal', 'remote_python', 'remote_node', 'git_command']) {
    const decision = perms.resolvePermission(tool, { enabled: true, permission: 'allow' })
    check(`S1: Read Only يرفض ${tool}`, decision.action === 'block')
  }
  // Standard: deny الأداة يرفض
  perms.setPermissionMode('standard')
  const denied = perms.resolvePermission('remote_terminal', { enabled: true, permission: 'deny' })
  check('S1: Standard مع deny يرفض', denied.action === 'block')
  // Full: الأرضية الصلبة (v1.25.0) تبقي أنظمة التنفيذ البعيدة موافقةً حتى مع
  // allow (نظام خارجي) — وdeny يظل مرفوضًا (الحاجز الصلب لا يسقط)
  perms.setPermissionMode('full')
  const fullDenied = perms.resolvePermission('remote_terminal', { enabled: true, permission: 'deny' })
  check('S1: Full لا يرفع deny أبدًا', fullDenied.action === 'block')
  const fullAllow = perms.resolvePermission('remote_terminal', { enabled: true, permission: 'allow' })
  check('S1: Full مع allow على نظام خارجي → موافقة (أرضية صلبة)', fullAllow.action === 'approve')
  const fullRegular = perms.resolvePermission('write_file', { enabled: true, permission: 'allow' })
  check('S1: Full مع allow على أداة عمل معتادة → تنفيذ مباشر', fullRegular.action === 'run')
  // disabled tool: مرفوض في كل الأوضاع
  perms.setPermissionMode('full')
  const disabled = perms.resolvePermission('remote_python', { enabled: false, permission: 'allow' })
  check('S1: أداة معطلة مرفوضة حتى في Full', disabled.action === 'block')
  perms.setPermissionMode(before)
}

console.log('\n── S2. التشخيص الموحّد (لا أسرار) ──')
{
  diagnostics.resetDiagnostics()
  // تغذية حقيقية: أدوات + بث + أحداث
  u.toolMetrics.toolMetrics.record({ tool: 'remote_terminal', ok: true, ms: 120, at: Date.now() })
  u.toolMetrics.toolMetrics.record({ tool: 'remote_terminal', ok: false, ms: 250, at: Date.now() })
  u.toolMetrics.toolMetrics.record({ tool: 'web_search', ok: true, ms: 40, at: Date.now() })
  diagnostics.recordExecutionDiagnostic({ executor: 'remote', kind: 'terminal', ok: true, durationMs: 120 })
  diagnostics.recordExecutionDiagnostic({ executor: 'local', kind: 'python', ok: false, durationMs: 30 })
  diagnostics.recordDiagnosticEvent('provider', 'rate_limited', '429 on provider X, retry scheduled')
  const snap = diagnostics.diagnosticsSnapshot()
  check('S2: لقطة التشخيص تحتوي أسوأ الأدوات', snap.tools.worst.length > 0 && snap.tools.worst[0].tool === 'remote_terminal')
  check('S2: successRate محسوب (1/2 = 0.5)', snap.tools.worst[0].successRate === 0.5)
  check('S2: عمليات التنفيذ موثقة local/remote', snap.executions.recent.length === 2 && snap.executions.recent[0].executor === 'local')
  check('S2: الأحداث الموحّدة موجودة', snap.events.length === 1 && snap.events[0].type === 'rate_limited')
  const serialized = JSON.stringify(snap)
  check('S2: لا مفاتيح ولا أسرار في اللقطة', !/apikey|bearer|sk-|token/i.test(serialized))
  check('S2: لا محتوى ملفات في اللقطة', !/content|filecontent/i.test(serialized))
}

console.log('\n── S3. عزل الجلسات في استرجاع الذاكرة (options.sessionId) ──')
{
  const store = u.memoryStore
  store.clearAllMemory()
  store.addMemory('The scratch dir for this one-off task is /tmp/abc123', 'summary', { source: 'user', baseScore: 0.9, sessionId: 'session-X' })
  store.addMemory('Our API base URL is https://api.example.com', 'project', { source: 'user', baseScore: 0.9 })
  // نفس الجلسة → يرى الذكرى العاملة
  const inSession = store.retrieveRelevantMemories('what is the scratch dir for the task', 8, { sessionId: 'session-X' })
  check('S3: داخل الجلسة يرى working memory', inSession.some((e) => e.content.includes('/tmp/abc123')))
  // جلسة أخرى → لا يراها
  const otherSession = store.retrieveRelevantMemories('what is the scratch dir for the task', 8, { sessionId: 'session-Y' })
  check('S3: جلسة أخرى لا ترى working memory', !otherSession.some((e) => e.content.includes('/tmp/abc123')))
  // بلا sessionId (سياق عام) → لا ترى أيضًا
  const noSession = store.retrieveRelevantMemories('what is the scratch dir for the task', 8)
  check('S3: استرجاع عام بلا sessionId يستثني working', !noSession.some((e) => e.content.includes('/tmp/abc123')))
  // الذكريات الدائمة (بلا sessionId) تُرى من الجميع — باستعلام يخصها
  const apiInOther = store.retrieveRelevantMemories('what is the api base url', 8, { sessionId: 'session-Y' })
  check('S3: الذكريات الدائمة تُرى عبر الجلسات', apiInOther.some((e) => e.content.includes('api.example.com')))
  store.clearAllMemory()
}

console.log('\n── S4. مخطط البيانات القديم (توافق 1.18.3) ──')
{
  // رسالة قديمة بلا requestSnapshot → derive بلا انفجار
  // (v1.44.0:Intern AI تُوقفت كمزوّد مدمج — الموديل المسجّل الدائم هو gemo-max لدى Gemo Cloud؛
  //  العقد نفسه: موديل مسجّل → مالك موجود legacy=false — سلوك صحيح)
  const derived = snapshotModule.deriveSnapshotFromMessage({ model: 'gemo-max', thinking: true, createdAt: 1000 })
  check('S4: رسالة 1.18.3 بموديل مسجّل → مالك يملك التفسير', derived.snapshot.modelId === 'gemo-max' && derived.legacy === false)
  const unknownDerived = snapshotModule.deriveSnapshotFromMessage({ model: 'legacy-unknown-model', thinking: false, createdAt: 999 })
  check('S4: موديل غير مسجّل → legacy=true صريح', unknownDerived.legacy === true)
  // checkpoint قديم بلا thinking
  const cpTarget = snapshotModule.snapshotFromCheckpoint({ providerId: 'p', modelId: 'm', savedAt: Date.now() })
  check('S4: checkpoint قديم بلا thinking → legacy=true', cpTarget.legacy === true)
  // الرسالة الحية الجديدة تحمل العقد (createReply من core.ts عبر store) — نفحص العقد مباشرة
  const snap = snapshotModule.captureRequestSnapshot({ thinking: true, effort: 'high' })
  const snapJson = JSON.stringify(snap)
  check('S4: العقد الجديد schemaVersion=1 + لا أسرار', snap.schemaVersion === 1 && !/apikey|bearer|sk-|clientsecret|password|"token":/i.test(snapJson))
}

console.log(`\n=== v1.18.4 Integration & Permissions: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
