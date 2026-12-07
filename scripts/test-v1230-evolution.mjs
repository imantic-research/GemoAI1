#!/usr/bin/env node
/**
 * Gemo v1.23.0 — بوابة تطور الوكيل (unit):
 * سجل الأدلة (تنسيق حقيقي + لقطات قياس) + المقارنة العادلة + الاشتقاق من
 * المخازن الرسمية (مهارات / اقتراحات / موثوقية أدوات / مناطق ضعيفة).
 * 运行：node scripts/test-v1230-evolution.mjs
 */
import { resolve } from 'node:path'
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

const { agentEvolution, skills, toolMetrics, improvements, benchmarks } = await buildAndGet()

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

// ---------- 1) دليل التنسيق الحقيقي ----------
agentEvolution.recordOrchestrationEvidence({
  sessionId: 's-evo',
  role: 'coder',
  depth: 1,
  ok: true,
  steps: 6,
  filesWritten: ['index.html', 'index.html', 'styles.css'],
  conflicts: ['styles.css'],
})
const orch = agentEvolution.useAgentEvolution.getState().orchestration
ok('orch: recorded with deduped files', orch.length === 1 && JSON.stringify(orch[0].filesWritten) === JSON.stringify(['index.html', 'styles.css']))
ok('orch: conflicts captured', orch[0].conflicts && orch[0].conflicts[0] === 'styles.css')
ok('orch: persisted to localStorage', (globalThis.localStorage.getItem('gemocode:evolution-orchestration') ?? '').includes('styles.css'))

// ---------- 2) لقطات القياس + المقارنة العادلة ----------
const reportOf = (passCount, values) => ({
  results: values.map((value, i) => ({ label: `case-${i}`, kind: 'latency_ms', value, baseline: 2, pass: i < passCount, deltaPct: 0 })),
  pass: passCount === values.length,
  regressions: [],
  durationMs: 5,
})
agentEvolution.recordBenchmarkRun(reportOf(2, [3, 4, 5]), { browser: 'node-test' })
agentEvolution.recordBenchmarkRun(reportOf(3, [2, 3, 4]), { browser: 'node-test' })
const history = agentEvolution.useAgentEvolution.getState().benchmarks
ok('bench: two snapshots recorded', history.length === 2)
ok('bench: conditions documented', history[0].conditions.browser === 'node-test' && history[0].conditions.caseCount === 3)
const comparison = agentEvolution.compareBenchmarkRuns(history[1], history[0])
ok('bench: fair comparison computes deltas', comparison.length === 3 && comparison[0].before === 3 && comparison[0].after === 2)
const mismatched = agentEvolution.useAgentEvolution.getState().benchmarks.slice()
mismatched[1] = { ...mismatched[1], conditions: { ...mismatched[1].conditions, caseCount: 9 } }
ok('bench: mismatched conditions → empty comparison (never unfair)', agentEvolution.compareBenchmarkRuns(mismatched[1], mismatched[0]).length === 0)

// ---------- 3) الاشتقاق من المخازن الرسمية ----------
// مهارة حقيقية (Skill Bank)
const saved = skills.saveSkill(
  {
    name: 'Deliver responsive landing pages',
    description: 'Structure a responsive landing project, verify with preview_run before answering',
    triggers: ['landing page', 'responsive site'],
    steps: ['Plan sections and breakpoints', 'Write index.html + css + js', 'Run preview_run and fix errors', 'Deliver the project zip'],
    tools: ['write_file', 'preview_run'],
  },
  'agent'
)
ok('skills: real save via official store', saved.ok && saved.action === 'created')
const skillEvidence = agentEvolution.deriveSkillEvidence()
ok('skills: derived evidence includes the playbook', skillEvidence.some((s) => s.name.includes('landing')))
// إعادة حفظ مشابه → تحديث تفاضلي (نسخة +1 — لا تكرار)
const updated = skills.saveSkill(
  {
    name: 'Deliver responsive landing pages',
    description: 'Structure a responsive landing project, verify with preview_run before answering',
    steps: ['Plan sections and breakpoints', 'Write index.html + css + js', 'Run preview_run and fix errors', 'Deliver the project zip', 'Check mobile breakpoints'],
  },
  'agent'
)
ok('skills: differential update bumps version (no duplicate)', updated.ok && updated.action === 'updated' && updated.skill.version === 2)
ok('skills: evidence reflects version 2 (one entry)', agentEvolution.deriveSkillEvidence().filter((s) => s.name.includes('landing')).length === 1)

// اقتراح تحسين حقيقي (improvements — مسار المحرك نفسه)
improvements.recordImprovementObservation('loop-guard', 's-evo', 'Build a dashboard', 'Tool call "read_file" repeated 3 times with identical arguments (loop guard triggered).')
const proposals = agentEvolution.deriveProposalEvidence()
ok('proposals: pending proposal derived with evidence', proposals.some((p) => p.status === 'pending' && p.kind === 'loop-guard'))
// الاعتماد → VERIFIED (يُكتب قاعدة في الذاكرة الإجرائية)
const pendingProposal = proposals.find((p) => p.status === 'pending')
if (pendingProposal) {
  improvements.approveImprovement(pendingProposal.id)
  const approvedNow = agentEvolution.deriveProposalEvidence().find((p) => p.id === pendingProposal.id)
  ok('proposals: approval flips state to verified (never hidden as capability)', approvedNow && approvedNow.status === 'approved')
}

// موثوقية الأدوات + المناطق الضعيفة (أرقام حقيقية فقط)
for (let i = 0; i < 5; i += 1) {
  toolMetrics.toolMetrics.record({ tool: 'flaky_tool', ok: i < 1, ms: 100 + i, at: Date.now() })
}
for (let i = 0; i < 4; i += 1) {
  toolMetrics.toolMetrics.record({ tool: 'solid_tool', ok: true, ms: 12 + i, at: Date.now() })
}
const stats = agentEvolution.deriveToolReliability()
ok('reliability: real success rates sorted worst-first', stats[0].tool === 'flaky_tool' && Math.round(stats[0].successRate * 100) === 20)
const weak = agentEvolution.deriveWeakAreas()
ok('reliability: weak areas = success<70% with >=3 runs', weak.length === 1 && weak[0].tool === 'flaky_tool')
ok('reliability: solid tool NOT flagged', !weak.some((w) => w.tool === 'solid_tool'))

// ---------- 4) بوابة القياس الحية على حالات releaseMetrics ----------
{
  const { runAnalyzingBenchmarks } = await import('/tmp/gemo-unit/services/evolution/releaseMetrics.js')
  const report = await runAnalyzingBenchmarks()
  ok('live gate: 6 real cases run', report.results.length === 6, String(report.results.length))
  ok('live gate: all pass in healthy environment', report.pass, JSON.stringify(report.results.filter((r) => !r.pass).map((r) => r.label)))
}

console.log(`\nv1230-evolution: ${passed} passed`)
