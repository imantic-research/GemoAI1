#!/usr/bin/env node
/**
 * Gemo v1.18.4 — PHASE D · Cloud Execution Foundation Gate:
 *   D1  عقد الواجهة الموحّدة: local يغلف القدرات الحقيقية (Pyodide/run_js)،
 *       يرفض terminal/git بصدق؛
 *   D2  Remote Sandbox Adapter: غير مهيأ → كل استدعاء "not configured" صريح
 *       (معطّل بأمان)؛ مهيأ → HTTP حقيقي (fetch mock) مع Idempotency-Key و
 *       استجابة كاملة؛
 *   D3  توجيه الاختيار: local للقدرات المحلية؛ remote لما يتجاوز المحلية
 *       (فقط عندما مهيأ)؛
 *   D4  حدود الأمان: متغيرات بيئة ممنوعة (KEYS/TOKENS/SECRETS) لا تمر؛
 *       مخرجات مقصوصة بإقرار؛ صلاحية التنفيذ عبر النظام الموحّد (Read Only يرفض)؛
 *   D5  Durable Job Store: انتقالات الحالة المسموحة فقط؛ Idempotency (طلب
 *       مكرر = نفس السجل)؛ Lease/نبضات؛ TTL؛ ملكية الجلسة؛ أحداث تسلسلية
 *       (Last Event ID) لاستعادة التقدم بعد إعادة الفتح.
 * Run: node scripts/test-v1184-cloudexec.mjs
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
const exec = await import('file:///tmp/gemo-unit/services/agent/execution/executors.js')
const jobs = await import('file:///tmp/gemo-unit/services/agent/execution/jobStore.js')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
globalThis.localStorage.removeItem('gemocode:durable-jobs')
globalThis.localStorage.removeItem('gemocode:durable-job-events')

console.log('\n── D1. المنفّذ المحلي (قدارات حقيقية فقط) ──')
{
  const local = exec.createLocalExecutor({
    runPython: async (code) => (code.includes('raise') ? { ok: false, output: '', error: 'ValueError' } : { ok: true, output: `py:${code.length}` }),
    runJs: async (code) => ({ ok: true, output: `js:${code.length}` }),
  })
  check('D1: isConfigured=true', local.isConfigured() === true)
  const desc = local.describe()
  check('D1: capabilities = python+node+file', JSON.stringify(desc.capabilities) === JSON.stringify(['python', 'node', 'file']))
  check('D1: python version = Pyodide honest', desc.python?.version === 'Pyodide (browser WASM)' && desc.python?.pip === false)
  check('D1: node honest (NOT Node.js)', desc.node?.version.includes('NOT Node.js'))

  const py = await local.execute({ kind: 'python', command: 'print(1)' })
  check('D1: python ينفّذ حقيقة', py.executed && py.ok && py.stdout === 'py:8', py.stdout)
  const js = await local.execute({ kind: 'node', command: '1+1' })
  check('D1: node (browser worker) ينفّذ', js.executed && js.stdout === 'js:3', js.stdout)
  const term = await local.execute({ kind: 'terminal', command: 'ls' })
  check('D1: terminal محليًا → رفض صادق (لا محاكاة)', !term.executed && /not available/i.test(term.stderr))
  const git = await local.execute({ kind: 'git', command: 'status' })
  check('D1: git محليًا → رفض صادق', !git.executed && /not available/i.test(git.stderr))
}

console.log('\n── D2. Remote Sandbox Adapter ──')
{
  // غير مهيأ: كل عمليات العقد ترد "not configured" صريحًا
  const unconfigured = exec.createRemoteExecutor(null)
  check('D2: غير مهيأ → isConfigured=false', unconfigured.isConfigured() === false)
  check('D2: غير مهيأ → capabilities فارغة', unconfigured.describe().capabilities.length === 0)
  const execRes = await unconfigured.execute({ kind: 'terminal', command: 'ls' })
  check('D2: تنفيذ غير مهيأ → executed=false + سبب صريح', !execRes.executed && /not configured/i.test(execRes.stderr) && execRes.refusal.includes('disabled safely'))
  const read = await unconfigured.readFile('x')
  check('D2: readFile غير مهيأ → error صريح', !read.ok && /not configured/.test(read.error))
  const write = await unconfigured.writeFile('x', 'y')
  check('D2: writeFile غير مهيأ → error صريح', !write.ok && /not configured/.test(write.error))
  const list = await unconfigured.listFiles()
  check('D2: listFiles غير مهيأ → error صريح', !list.ok && /not configured/.test(list.error))

  // مهيأ: HTTP حقيقي عبر fetch mock — Idempotency-Key يُرسل
  const captured = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    captured.push({ url, init })
    return new Response(JSON.stringify({ exitCode: 0, stdout: 'out', stderr: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const configured = exec.createRemoteExecutor({ baseUrl: 'https://sandbox.mock/api/', apiKey: 'sk-test', workspaceId: 'ws1' })
  check('D2: مهيأ → isConfigured=true', configured.isConfigured() === true)
  check('D2: مهيأ → capabilities كاملة', JSON.stringify(configured.describe().capabilities) === JSON.stringify(['terminal', 'python', 'node', 'git', 'file']))
  const result = await configured.execute({ kind: 'terminal', command: 'ls', idempotencyKey: 'idem-1' })
  globalThis.fetch = origFetch
  check('D2: تنفيذ مهيأ → executed=true exit=0', result.executed && result.exitCode === 0 && result.stdout === 'out')
  check('D2: endpoint = /executions', captured[0]?.url.endsWith('/api/executions'))
  check('D2: Idempotency-Key يُرسل', captured[0]?.init?.headers?.['Idempotency-Key'] === 'idem-1')
  check('D2: Authorization Bearer يُرسل', String(captured[0]?.init?.headers?.Authorization).includes('Bearer'))

  // فشل API → نتيجة فاشلة صادقة (لا نجء زائف)
  globalThis.fetch = async () => new Response('{"error":"boom"}', { status: 500 })
  const failRes = await configured.execute({ kind: 'python', command: 'x' })
  globalThis.fetch = origFetch
  check('D2: فشل API → executed=false + رسالة 500', !failRes.executed && /sandbox API 500/.test(failRes.stderr))
}

console.log('\n── D3. توجيه الاختيار (Local vs Remote) ──')
{
  const local = exec.createLocalExecutor({ runPython: async () => ({ ok: true, output: '' }) })
  const remoteOff = exec.createRemoteExecutor(null)
  // python متاح محليًا → local
  const pyChoice = exec.chooseExecutor(local, remoteOff, { kind: 'python', command: 'x' })
  check('D3: python → محلي (متاح محليًا)', pyChoice.executor.kind === 'local')
  // terminal ليس محليًا وremote غير مهيأ → local مع رفض صادق
  const termChoice = exec.chooseExecutor(local, remoteOff, { kind: 'terminal', command: 'x' })
  check('D3: terminal بلا remote مهيأ → محلي برفض صادق', termChoice.executor.kind === 'local' && /honest local refusal/i.test(termChoice.reason))
  // remote مهيأ → terminal يوجّه إليه
  const remoteOn = exec.createRemoteExecutor({ baseUrl: 'https://s', apiKey: 'k', workspaceId: 'w' })
  const termChoice2 = exec.chooseExecutor(local, remoteOn, { kind: 'terminal', command: 'x' })
  check('D3: terminal مع remote مهيأ → remote', termChoice2.executor.kind === 'remote' && /routed/.test(termChoice2.reason))
}

console.log('\n── D4. حدود الأمان ──')
{
  // متغيرات البيئة الحساسة لا تمر
  const env = exec.sanitizeEnv({ OPENAI_API_KEY: 'sk-x', API_KEY: 'k', MY_TOKEN: 't', GEMO_SECRET: 's', SAFE_VAR: 'ok', PATH_HOME: 'h' })
  check('D4: مفاتيح API/Token/Secret ممنوعة', !('OPENAI_API_KEY' in env) && !('API_KEY' in env) && !('MY_TOKEN' in env) && !('GEMO_SECRET' in env))
  check('D4: المتغيرات الآمنة تمر', env.SAFE_VAR === 'ok' && env.PATH_HOME === 'h')

  // قصّ المخرجات بإقرار صريح
  const big = 'x'.repeat(50_000)
  const capped = exec.capExecutionOutput(big, big)
  check('D4: مخرجات ضخمة مقصوصة بإقرار', capped.truncated === true && /output truncated/.test(capped.stdout))
  const small = exec.capExecutionOutput('a', 'b')
  check('D4: مخرجات صغيرة سليمة', small.truncated === false && small.stdout === 'a')

  // الصلاحية: Read Only يرفض التنفيذ (READONLY_TOOLS لا تضم أدوات التنفيذ)
  const perm = u.permissions
  const before = perm.getPermissionMode()
  perm.setPermissionMode('readonly')
  const decision = exec.checkExecutionPermission('remote_terminal')
  check('D4: Read Only يرفض terminal', decision.decision === 'refused' && /Read Only/.test(decision.reason))
  perm.setPermissionMode('standard')
  const stdDecision = exec.checkExecutionPermission('remote_terminal', { enabled: true, permission: 'allow' })
  check('D4: Standard مع allow → مسموح', stdDecision.decision === 'allowed')
  const deniedDecision = exec.checkExecutionPermission('remote_terminal', { enabled: false, permission: 'allow' })
  check('D4: أداة معطلة → مرفوض', deniedDecision.decision === 'refused')
  perm.setPermissionMode(before)
}

console.log('\n── D5. Durable Job Store ──')
{
  // إنشاء + Idempotency
  const job1 = jobs.createJob({
    sessionId: 'sess-1', taskId: 't1', workspaceId: 'ws1', permissionMode: 'standard',
    providerSnapshot: { providerId: 'p', modelId: 'm', thinking: true },
    goal: 'build the site', idempotencyKey: 'key-1',
  })
  check('D5: مهمة تُنشأ queued', job1.status === 'queued' && job1.schemaVersion === 1)
  const dup = jobs.createJob({
    sessionId: 'sess-1', taskId: 't1b', workspaceId: 'ws1', permissionMode: 'standard',
    providerSnapshot: { providerId: 'p', modelId: 'm', thinking: true },
    goal: 'duplicate', idempotencyKey: 'key-1',
  })
  check('D5: Idempotency — نفس المفتاح = نفس السجل', dup.jobId === job1.jobId)

  // انتقالات مسموحة
  check('D5: queued→provisioning مسموح', jobs.canTransition('queued', 'provisioning') === true)
  check('D5: queued→completed ممنوع (قفز)', jobs.canTransition('queued', 'completed') === false)
  check('D5: running→waiting_approval مسموح', jobs.canTransition('running', 'waiting_approval') === true)
  check('D5: completed→running ممنوع', jobs.canTransition('completed', 'running') === false)
  check('D5: running→cancelling→cancelled مسموح', jobs.canTransition('running', 'cancelling') === true && jobs.canTransition('cancelling', 'cancelled') === true)
  const bad = jobs.transitionJob(job1.jobId, 'completed')
  check('D5: انتقال غير قانوني يُرفض صراحة', bad.ok === false && /illegal/.test(bad.reason))
  jobs.transitionJob(job1.jobId, 'provisioning')
  jobs.transitionJob(job1.jobId, 'running')
  const running = jobs.getJob(job1.jobId)
  check('D5: running تسجّل startedAt', running?.startedAt !== null)
  const done = jobs.transitionJob(job1.jobId, 'completed')
  check('D5: completed يسجّل finishedAt', done.ok === true && done.job?.finishedAt !== null)

  // Lease: نبضة مشغّل، وسرقة ممنوعة قبل انتهاء
  const job2 = jobs.createJob({
    sessionId: 'sess-2', taskId: 't2', workspaceId: 'ws1', permissionMode: 'standard',
    providerSnapshot: { providerId: 'p', modelId: 'm', thinking: false },
    goal: 'job2', idempotencyKey: 'key-2',
  })
  jobs.transitionJob(job2.jobId, 'provisioning')
  jobs.transitionJob(job2.jobId, 'running')
  check('D5: نبضة Lease لمشغّلها', jobs.renewLease(job2.jobId, 'worker-1', 5000) === true)
  check('D5: سرقة Lease ممنوعة (مشغّل آخر قبل انتهاء)', jobs.renewLease(job2.jobId, 'worker-2', 5000) === false)
  check('D5: Lease سارية → غير منتهية', jobs.isLeaseExpired(jobs.getJob(job2.jobId)) === false)

  // الملكية: جلسة أخرى لا ترى مهام sess-1
  check('D5: ملكية الجلسة — لا ترى جلسة أخرى', jobs.listJobsForSession('sess-99').length === 0)
  check('D5: الجلسة المالكة ترى مهامها', jobs.listJobsForSession('sess-1').length >= 1)

  // أحداث المهمة (ترتيب + استعادة منذ آخر حدث)
  jobs.appendJobEvent({ jobId: job2.jobId, type: 'status', detail: 'running' })
  jobs.appendJobEvent({ jobId: job2.jobId, type: 'tool', detail: 'remote_terminal ls' })
  jobs.appendJobEvent({ jobId: job2.jobId, type: 'status', detail: 'completed' })
  const lastId = jobs.lastJobEventId(job2.jobId)
  check('D5: Last Event ID = أعلى seq', lastId === 3)
  const since = jobs.jobEventsSince(job2.jobId, 1)
  check('D5: استعادة الأحداث منذ seq=1 → حدثان بترتيب', since.length === 2 && since[0].seq === 2 && since[1].seq === 3)
  check('D5: الأحداث لا تحمل أسرارًا', !JSON.stringify(since).includes('sk-'))
}

console.log(`\n=== v1.18.4 Cloud Execution: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
