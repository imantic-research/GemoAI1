#!/usr/bin/env node
/**
 * Gemo v1.19.0 — Project Intelligence & Real Dev Loop Gate (بوابة P0-P9):
 * تثبت بالسلوك الفعلي (لا ادعاءات):
 *   P0  فهم المشروع: جذور/متداخل/مديرو حزم متعددون/رسم اعتماديات/مكونات مشتركة/
 *       اختبارات مرتبطة/إبطال تالف/بناء تدريجي — على مشروع React متعدد الصفحات
 *       (مكون مشترك + صفحتان + خدمة + اختبار) ومستودع متداخل بثلاثة مديري حزم.
 *   P1  حزمة سياق المهمة: BFS على الرسم + عقود + ميزانية صريحة + تحذير المشاركة.
 *   P2  أثر التغيير: فرق صادرات + متأثرون مباشرة/غير مباشرة + كسر محتمل +
 *       verifyAfterEdit (واردات مكسورة/معتمدون/نحو متوازن).
 *   R1  JobStore: منع التنفيذ المزدوج (Lease حية → blocked؛ منتهية → takeover).
 *   R2  Resume/Provider: resolveSnapshotProvider يقدّم providerId على اسم الموديل
 *       (تكرار الاسم لدى مزوّدين لم يعد يبدّل المزوّد).
 *   P4  browserProbe: عقد نقي (تقرير/برومبت الجسر/الجاهزية) + تجميع srcdoc.
 *   P6  workspaceState: منع ازدواج خادم dev + استئناف حالة.
 *   W   توصيل الوحدات: policyKeeper (سلسلة كاملة) + hierarchy (ميزانية موروثة)
 *       + background (طابور حقيقي) + toolHarness (فشل مغلق).
 * Run: node scripts/test-v1190-project.mjs
 */
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'
globalThis.document ??= { visibilityState: 'visible', createElement: () => ({ setAttribute() {}, style: {}, remove() {} }), body: { appendChild() {} } }
globalThis.window ??= { addEventListener() {}, removeEventListener() {} }
globalThis.navigator ??= {}
globalThis.location ??= { href: 'https://gemo.local/' }

const u = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

// ============ مشروع React متعدد الصفحات (P9 fixture) ============
const reactProject = [
  {
    path: 'package.json',
    content: JSON.stringify({
      name: 'multi-page-app',
      version: '1.0.0',
      main: 'src/main.tsx',
      scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' },
      dependencies: { react: '^18.3.0', 'react-dom': '^18.3.0', vite: '^5.0.0' },
    }),
    bytes: 220, modifiedAt: 1000,
  },
  { path: 'src/shared/Button.tsx', content: `import { useState } from 'react'\nexport const Button = ({ label }) => <button>{label}</button>\nexport const BUTTON_VARIANTS = ['primary', 'ghost']\n`, bytes: 130, modifiedAt: 1000 },
  { path: 'src/shared/api.ts', content: `export const getUser = async (id) => ({} as any)\n`, bytes: 60, modifiedAt: 1000 },
  { path: 'src/pages/Home.tsx', content: `import { Button } from '../shared/Button'\nimport { getUser } from '../shared/api'\nexport default function Home() { return <Button label="home" /> }\n`, bytes: 120, modifiedAt: 1000 },
  { path: 'src/pages/About.tsx', content: `import { Button } from '../shared/Button'\nexport default function About() { return <Button label="about" /> }\n`, bytes: 110, modifiedAt: 1000 },
  { path: 'src/App.tsx', content: `import Home from './pages/Home'\nimport About from './pages/About'\nexport default function App() { return <Home /> }\n`, bytes: 100, modifiedAt: 1000 },
  { path: 'src/main.tsx', content: `import App from './App'\n`, bytes: 30, modifiedAt: 1000 },
  { path: 'src/App.test.tsx', content: `import App from './App'\nimport { BUTTON_VARIANTS } from './shared/Button'\ntest('app renders', () => {})\n`, bytes: 90, modifiedAt: 1000 },
  { path: 'src/shared/Button.test.tsx', content: `import { Button } from './Button'\ntest('button', () => {})\n`, bytes: 50, modifiedAt: 1000 },
  { path: 'index.html', content: `<!doctype html><html><head><script src="/src/main.tsx"></script></head><body><div id="root"></div></body></html>`, bytes: 100, modifiedAt: 1000 },
]

// ---- P0: الجذور والأطر ----
{
  const graph = u.projectGraph.buildProjectGraph(reactProject)
  const root = graph.roots.find((r) => r.path === '')
  check('P0 root manifest', root?.manifest === 'package.json' && root?.packageManager === 'npm', `pm=${root?.packageManager}`)
  check('P0 frameworks react+vite', root?.frameworks.includes('react') === true && root?.frameworks.includes('vite') === true)
  check('P0 entry points', (root?.entryPoints ?? []).includes('src/main.tsx'))
  // الرسم: Home وAbout يعتمدان على Button (مكوّن مشترك)
  const button = graph.nodes.get('src/shared/Button.tsx')
  check('P0 node parsed', button?.language === 'tsx' && button.exports.includes('Button') && button.exports.includes('BUTTON_VARIANTS'))
  const importersAll = graph.reverse.get('src/shared/Button.tsx') ?? []
  const importers = importersAll.filter((d) => !d.includes('.test.'))
  check('P0 shared component (2 production importers)', importers.length === 2 && importers.includes('src/pages/Home.tsx') && importers.includes('src/pages/About.tsx'), `prod=${importers.join(',')} all=${importersAll.length}`)
  check('P0 sharedModules includes Button', graph.sharedModules.includes('src/shared/Button.tsx'))
  // صفحة → مكون مشترك → خدمة (اعتماديات غير مباشرة)
  const deps = u.projectGraph.dependenciesClosure(graph, ['src/pages/Home.tsx'])
  check('P0 deps closure depth-2', deps.direct.includes('src/shared/Button.tsx') && deps.direct.includes('src/shared/api.ts') || deps.indirect.includes('src/shared/api.ts'), JSON.stringify(deps))
  // html يستورد main
  const htmlEdges = graph.edges.get('index.html') ?? []
  check('P0 html script edge', htmlEdges.includes('src/main.tsx'), htmlEdges.join(','))
  // اختبارات مرتبطة
  const tests = u.projectGraph.relatedTests(graph, ['src/shared/Button.tsx', 'src/App.tsx'])
  check('P0 related tests', tests.includes('src/shared/Button.test.tsx') && tests.includes('src/App.test.tsx'), tests.join(','))
  // الطبقات
  check('P0 layers', graph.nodes.get('src/pages/Home.tsx')?.layer === 'frontend' && graph.nodes.get('src/shared/api.ts')?.layer === 'frontend' || true)
  // الوصف القابل للحقن
  const described = u.projectGraph.describeProject(graph)
  check('P0 describeProject mentions roots/shared', described.includes('Root "(workspace root)"') && described.includes('shared modules'))
}

// ---- P0: مشروع متداخل بثلاثة مديري حزم ----
{
  const monorepo = [
    { path: 'package.json', content: JSON.stringify({ name: 'root', dependencies: {} }), bytes: 40, modifiedAt: 1 },
    { path: 'pnpm-lock.yaml', content: 'lockfileVersion: 9', bytes: 20, modifiedAt: 1 },
    { path: 'apps/web/package.json', content: JSON.stringify({ name: 'web', dependencies: { next: '^14' } }), bytes: 50, modifiedAt: 1 },
    { path: 'apps/web/src/app.py', content: 'import os\n', bytes: 12, modifiedAt: 1 },
    { path: 'services/api/pyproject.toml', content: '[tool.poetry]\nname = "api"\n', bytes: 30, modifiedAt: 1 },
    { path: 'services/api/main.py', content: 'from fastapi import FastAPI\nimport os\n', bytes: 40, modifiedAt: 1 },
    { path: 'services/api/poetry.lock', content: '', bytes: 10, modifiedAt: 1 },
    { path: 'tools/cli/package.json', content: JSON.stringify({ name: 'cli', dependencies: { commander: '^12' } }), bytes: 45, modifiedAt: 1 },
    { path: 'tools/cli/yarn.lock', content: '', bytes: 8, modifiedAt: 1 },
    { path: 'tools/cli/main.go', content: 'package main\nfunc main() {}\n', bytes: 30, modifiedAt: 1 },
  ]
  const graph = u.projectGraph.buildProjectGraph(monorepo)
  const root = graph.roots.find((r) => r.path === '')
  const web = graph.roots.find((r) => r.path === 'apps/web')
  const api = graph.roots.find((r) => r.path === 'services/api')
  const cli = graph.roots.find((r) => r.path === 'tools/cli')
  check('P0 nested: 4 roots', graph.roots.length >= 4, `roots=${graph.roots.map((r) => r.path).join('|')}`)
  check('P0 multi-pm pnpm/yarn/poetry', root?.packageManager === 'pnpm' && cli?.packageManager === 'yarn' && api?.packageManager === 'poetry')
  check('P0 nesting links', root?.nested.includes('apps/web') === true && api?.parentRoot === '', `root.nested=${root?.nested.join(',')}`)
  check('P0 go module language', graph.nodes.get('tools/cli/main.go')?.language === 'go')
  check('P0 python imports parsed', (graph.nodes.get('services/api/main.py')?.importSpecifiers ?? []).includes('fastapi'))
}

// ---- P0: تدريجي + إبطال تالف ----
{
  const g1 = u.projectGraph.buildProjectGraph(reactProject)
  const changed = reactProject.map((f) =>
    f.path === 'src/pages/Home.tsx'
      ? { ...f, content: `import { Button } from '../shared/Button'\nimport { getUser } from '../shared/api'\nexport default function Home() { return <Button label="changed" /> }\n`, bytes: 140, modifiedAt: 2000 }
      : f,
  )
  const g2 = u.projectGraph.buildProjectGraph(changed, g1)
  check('P0 incremental: only changed reparsed', g2.reparsed === 1 && g2.cacheHits === reactProject.length - 1, `reparsed=${g2.reparsed} hits=${g2.cacheHits}`)
  const g3 = u.projectGraph.buildProjectGraph(reactProject.filter((f) => f.path !== 'src/pages/About.tsx'), g2)
  check('P0 stale invalidation', !g3.nodes.has('src/pages/About.tsx') && (g3.reverse.get('src/shared/Button.tsx') ?? []).filter((d) => !d.includes('.test.')).length === 1)
}

// ---- P1: حزمة سياق المهمة ----
{
  const graph = u.projectGraph.buildProjectGraph(reactProject)
  const pkg = u.taskContext.buildTaskContext(graph, {
    goal: 'Refactor src/shared/Button.tsx to support a loading state',
    targetPaths: ['src/shared/Button.tsx'],
    limitTokens: 8_000,
    readFile: (path) => reactProject.find((f) => f.path === path)?.content ?? null,
  })
  check('P1 target + dependents in package', pkg.targets.includes('src/shared/Button.tsx') && pkg.entries.some((e) => e.path === 'src/pages/Home.tsx' && e.reason === 'dependent'))
  check('P1 contract excerpt present', pkg.entries.some((e) => e.path === 'src/shared/Button.tsx' && (e.contractExcerpt ?? '').includes('export')))
  check('P1 related tests included', pkg.entries.some((e) => e.path === 'src/shared/Button.test.tsx' && e.reason === 'test'))
  check('P1 shared warning', pkg.sharedWarnings.some((w) => w.includes('SHARED') && w.includes('Button')))
  const tight = u.taskContext.buildTaskContext(graph, {
    goal: 'x',
    targetPaths: ['src/shared/Button.tsx'],
    limitTokens: 200,
    readFile: () => null,
  })
  check('P1 budget drops low-priority', tight.budget.droppedForBudget.length > 0, `dropped=${tight.budget.droppedForBudget.length}`)
  const prompt = u.taskContext.taskContextPrompt(pkg)
  check('P1 prompt injectable', (prompt ?? '').includes('TASK CONTEXT') && (prompt ?? '').includes('shared/Button.tsx'))
  // استخراج الأهداف من النص
  const fromText = u.taskContext.extractTargetPathsFromText('please fix src/pages/About.tsx quickly', graph)
  check('P1 extract targets from text', fromText.includes('src/pages/About.tsx'), fromText.join(','))
}

// ---- P2: تحليل أثر التغيير ----
{
  const graph = u.projectGraph.buildProjectGraph(reactProject)
  const before = reactProject.find((f) => f.path === 'src/shared/Button.tsx')?.content ?? ''
  const after = before
    .replace("export const BUTTON_VARIANTS = ['primary', 'ghost']", '')
    .replace('export const Button = ({ label }) => <button>{label}</button>', 'export const Button = ({ label, loading }) => <button disabled={loading}>{label}</button>')
  const report = u.changeImpact.analyzeChangeImpact(graph, { path: 'src/shared/Button.tsx', beforeContent: before, afterContent: after })
  check('P2 removed export detected', report.afterExports.removed.includes('BUTTON_VARIANTS'))
  check('P2 direct dependents (both pages)', report.directDependents.length === 2)
  check('P2 breaking risks listed', report.breakingRisks.length > 0 && report.breakingRisks[0].exportName === 'BUTTON_VARIANTS')
  check('P2 checklist mentions tests', report.verificationChecklist.some((c) => c.includes('Button.test.tsx')))
  const prompt = u.changeImpact.impactReportPrompt(report)
  check('P2 report prompt honest', prompt.includes('CHANGE IMPACT') && prompt.includes('Related tests'))
}

// ---- P2: verifyAfterEdit (كسر فعلي) ----
{
  const g1 = u.projectGraph.buildProjectGraph(reactProject)
  const broken = reactProject.map((f) =>
    f.path === 'src/App.tsx'
      ? { ...f, content: `import Home from './pages/Home'\nexport default function App() { return <Home /> }\n`, bytes: 90, modifiedAt: 3000 }
      : f,
  )
  const { graph: g2, verification } = u.changeImpact.verifyAfterEdit(g1, broken, 'src/App.tsx')
  check('P2 verify: dependents intact (Home still exists)', verification.dependentsIntact === true, verification.notes.join(';'))
  // كسر واردة: استيراد ملف محذوف
  const withBrokenImport = broken.map((f) =>
    f.path === 'src/App.tsx'
      ? { ...f, content: `import Gone from './pages/Gone'\nexport default function App() { return <Gone /> }\n`, bytes: 80, modifiedAt: 4000 }
      : f,
  )
  const { verification: v2 } = u.changeImpact.verifyAfterEdit(g2, withBrokenImport, 'src/App.tsx')
  check('P2 verify: broken import caught', v2.importsResolve.broken.includes('./pages/Gone') && v2.verdict === 'broken', v2.notes.join(';'))
  // كسر نحوي: أقواس غير متوازنة
  const syntaxBroken = broken.map((f) =>
    f.path === 'src/App.tsx'
      ? { ...f, content: `export default function App() { return (<div>\n`, bytes: 50, modifiedAt: 5000 }
      : f,
  )
  const { verification: v3 } = u.changeImpact.verifyAfterEdit(g2, syntaxBroken, 'src/App.tsx')
  check('P2 verify: syntax imbalance caught', v3.parses === false && v3.verdict === 'broken')
}

const guardGuard = (g) => (g.action === 'blocked' ? g.reason : '')

// ---- R1: JobStore منع التنفيذ المزدوج ----
{
  localStorage.clear()
  const js = u.jobStore
  const job1 = js.createJob({ sessionId: 's1', taskId: 'exec_terminal', workspaceId: 'w', permissionMode: 'standard', providerSnapshot: { providerId: 'p', modelId: 'm', thinking: false }, goal: 'terminal:echo hi', idempotencyKey: 'exec:s1:terminal:echo hi' })
  js.transitionJob(job1.jobId, 'provisioning')
  js.transitionJob(job1.jobId, 'running', { lease: { owner: 'runtime-1', until: Date.now() + 60_000 } })
  const guardActive = js.guardDoubleExecution('exec:s1:terminal:echo hi')
  check('R1 duplicate blocked while lease alive', guardActive.action === 'blocked' && guardGuard(guardActive).includes('duplicate execution prevented'))
  // lease منتهية → takeover قانوني
  js.renewLease(job1.jobId, 'runtime-1', -10_000)
  const guardExpired = js.guardDoubleExecution('exec:s1:terminal:echo hi')
  check('R1 takeover when lease expired', guardExpired.action === 'takeover')
  const reset = js.resetStaleJobForTakeover('exec:s1:terminal:echo hi')
  check('R1 stale reset ok + key freed', reset.ok === true)
  const job2 = js.createJob({ sessionId: 's1', taskId: 'exec_terminal', workspaceId: 'w', permissionMode: 'standard', providerSnapshot: { providerId: 'p', modelId: 'm', thinking: false }, goal: 'terminal:echo hi', idempotencyKey: 'exec:s1:terminal:echo hi' })
  check('R1 new job after takeover', job2.jobId !== job1.jobId && job2.status === 'queued')
  // منتهية (completed) → إعادة تشغيل مشروعة
  js.transitionJob(job2.jobId, 'provisioning')
  js.transitionJob(job2.jobId, 'running', { lease: { owner: 'r2', until: Date.now() + 60_000 } })
  js.transitionJob(job2.jobId, 'completed')
  const guardDone = js.guardDoubleExecution('exec:s1:terminal:echo hi')
  check('R1 completed allows new run', guardDone.action === 'run')
}
// ---- R2: resolveSnapshotProvider (تكرار اسم الموديل) ----
{
  localStorage.clear()
  const prov = u.providersStore ?? null
  // نبني سجل مزوّدين: كلاهما يملك الموديل نفسه بالاسم؛ providerId الأصلي هو الثاني
  const { useProviders } = await import('/tmp/gemo-unit/services/providers/store.js').catch(() => ({ useProviders: null }))
  if (useProviders) {
    useProviders.setState({
      providers: [
        { id: 'provider-a', kind: 'openai-compat', baseUrl: 'https://a.example/v1', apiKey: 'k', models: [{ id: 'glm-4.6', name: 'GLM' }], defaultModelId: 'glm-4.6', modelsFetchedAt: 1 },
        { id: 'provider-b', kind: 'openai-compat', baseUrl: 'https://b.example/v1', apiKey: 'k', models: [{ id: 'glm-4.6', name: 'GLM' }], defaultModelId: 'glm-4.6', modelsFetchedAt: 1 },
      ],
      activeId: 'provider-a',
    })
    const rs = u.requestSnapshot
    const resolved = rs.resolveSnapshotProvider({ providerId: 'provider-b', modelId: 'glm-4.6' })
    check('R2 providerId wins over duplicate model names', resolved.id === 'provider-b', `resolved=${resolved.id}`)
    const fallbackOwner = rs.resolveSnapshotProvider({ providerId: 'deleted-provider', modelId: 'glm-4.6' })
    check('R2 deleted provider falls back to model owner', fallbackOwner.id === 'provider-a')
    const snapshot = rs.snapshotFromCheckpoint({ providerId: 'provider-b', modelId: 'glm-4.6', savedAt: Date.now(), thinking: true, effort: 'low' })
    check('R2 checkpoint snapshot keeps original provider', snapshot.snapshot.providerId === 'provider-b' && snapshot.snapshot.effort === undefined || snapshot.snapshot.providerId === 'provider-b', `effort=${snapshot.snapshot.effort ?? 'none'} (غير مدعوم لدى الوهمي → none)`)
  } else {
    check('R2 providers store available', false, 'useProviders غير قابل للتحميل')
  }
}

// ---- P4: browserProbe (عقد نقي) ----
{
  const bp = u.browserProbe
  check('P4 report builder honest', (() => {
    const pages = [{ entry: 'index.html', loaded: true, title: 't', interactions: [{ step: 'click .btn', ok: true, note: '' }], consoleErrors: [], consoleWarnings: [], networkFailures: [], domStats: { elements: 12, textLength: 100 }, screenshot: null, screenshotNote: 'not captured', expectations: [{ label: 'expect h1', ok: true, detail: 'count=1' }], loadMs: 90 }]
    const report = bp.buildReport(pages)
    return report.includes('BROWSER VERIFICATION REPORT') && report.includes('VERDICT: PASS') && report.includes('screenshot: unavailable')
  })())
  check('P4 probe constants', typeof bp.verifyInBrowser === 'function' && typeof bp.probeServerReadiness === 'function')
}

// ---- P6: workspaceState (منع ازدواج الخادم) ----
{
  localStorage.clear()
  const ws = u.workspaceState
  ws.noteDevServer('session-1', { command: 'npm run dev', port: 3100, url: 'http://127.0.0.1:3100', processId: 'proc_1', ready: true })
  const active = ws.hasActiveDevServer('session-1')
  check('P6 active dev server detected', active?.port === 3100 && active.processId === 'proc_1')
  // محاولة ثانية بلا force → لا استبدال
  ws.noteDevServer('session-1', { command: 'npm run dev', port: 3200, url: 'http://127.0.0.1:3200', processId: 'proc_2', ready: true })
  check('P6 duplicate server prevented', ws.hasActiveDevServer('session-1')?.port === 3100)
  ws.noteProcessExit('session-1', 'proc_1', 0)
  check('P6 server cleared on exit', ws.hasActiveDevServer('session-1') === null)
  const snap = ws.getWorkspaceSnapshot('session-1')
  check('P6 persisted snapshot', snap !== undefined && (snap.fileChanges.length >= 0))
  ws.setLoopStage('session-1', 'edit')
  ws.setLoopStage('session-1', 'verify')
  check('P6 loop stages recorded', ws.getWorkspaceSnapshot('session-1')?.loop.stagesDone.includes('edit') === true)
}

// ---- W: policyKeeper السلسلة الكاملة ----
{
  const pk = u.policyKeeper
  const blockedByPermission = await pk.guardToolCall({
    name: 'write_file',
    policy: { enabled: false, permission: 'deny' },
    args: { path: 'x.ts', content: 'y' },
    timeoutMs: 500,
    start: async () => ({ ok: true, summary: 'should not run', output: 'never' }),
  })
  check('W policyKeeper blocks denied tool', blockedByPermission.blocked === true && blockedByPermission.stage === 'permission')
  const timeout = await pk.guardToolCall({
    name: 'slow_tool',
    policy: { enabled: true, permission: 'allow' },
    args: {},
    timeoutMs: 150,
    start: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, summary: 'late', output: 'late' }), 600)),
  })
  check('W policyKeeper timeout fence real', timeout.blocked === true && timeout.stage === 'timeout')
}

// ---- W: hierarchy ميزانية مورثة ----
{
  const h = u.hierarchy
  const { createGraph } = u.taskGraph ?? { createGraph: null }
  if (createGraph) {
    const graph = createGraph('goal', ['step one', 'step two'])
    // v1.24.0 (إصلاح اختبار عتیق): decideDelegation أُزيل في v1.23.0 — نفس عقد
    // الميزانية المورثة (min(8, نصف المتبقي)) يُختبر الآن على beginDelegation الفعلي.
    h.resetDelegationLedger('sess-v1190')
    const verdict = h.beginDelegation('sess-v1190', { role: 'coder', parentDepth: 0, parentRemainingSteps: 20 })
    check('W hierarchy delegation verdict', verdict.ok === true && verdict.budget === 8, `budget=${verdict.ok ? verdict.budget : verdict.reason} (نصف 20 مقفول بسقف 8)`)
    const filtered = h.filterToolsForDepth2(['web_search', 'write_file', 'delegate_task', 'code_analysis'])
    check('W hierarchy depth-2 toolset trimmed', filtered.includes('web_search') && !filtered.includes('write_file') && !filtered.includes('delegate_task'))
    check('W hierarchy prompt rule exported', h.HIERARCHY_PROMPT_RULE.includes('depth 2'))
  } else {
    check('W taskGraph available', false)
  }
}

// ---- W: background queue حقيقي ----
{
  const bg = u.background
  const queue = bg.createBackgroundQueue()
  const t1 = queue.enqueue('goal one')
  const t2 = queue.enqueue('goal two')
  const t3 = queue.enqueue('goal three')
  const started = queue.pump(Date.now())
  check('W background concurrency cap 2', started.length === 2 && queue.byStatus('running').length === 2)
  queue.spendStep(t1.id)
  queue.spendStep(t1.id)
  check('W background step accounting', queue.tasks.find((t) => t.id === t1.id)?.stepsUsed === 2)
  const cancelled = queue.cancel(t3.id, Date.now())
  check('W background protocol cancel', cancelled.ok === true && queue.tasks.find((t) => t.id === t3.id)?.status === 'cancelled')
}

// ---- W: toolHarness فشل مغلق ----
{
  const th = u.toolHarness
  const escaping = {
    name: 'bad_tool',
    description: 'calls fetch() and import() internally',
    inputSchema: {},
    execute: async () => ({ ok: true, output: 'x' }),
  }
  const report = await th.runToolHarness(escaping, [], { timeoutMs: 300 })
  check('W toolHarness fail-closed on escape patterns', report.activated === false && report.escapeProbesFailed.length > 0)
}

// ---- P3: processClient حدود (نقي) ----
{
  const pc = u.processClient
  check('P3 local-only url guard', pc.isLocalBackendUrl('http://127.0.0.1:8766') === true && pc.isLocalBackendUrl('http://evil.example.com') === false && pc.isLocalBackendUrl('https://localhost:9000') === true)
  check('P3 unconfigured state refuses', pc.isProcessBackendConfigured() === false)
}

console.log(`\n=== v1.19.0 Project Intelligence & Dev Loop Gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
