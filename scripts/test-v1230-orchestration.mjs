#!/usr/bin/env node
/**
 * Gemo v1.23.0 — بوابة تنسيق التفويض (unit):
 * سجل التفويض الحقيقي (عمق/أوراق/ميزانية/تسوية) + كشف تعارض الملفات +
 * تطابق القواعد النصية مع الواجهة التنفيذية (كان التناقض الجذري v1.22).
 * 运行：node scripts/test-v1230-orchestration.mjs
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

const { hierarchy, taskGraph } = await buildAndGet()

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

const SESSION = 'test-session-orch'

// ---------- 1) العمق الحقيقي ----------
hierarchy.resetDelegationLedger(SESSION)
const leaderChild = hierarchy.beginDelegation(SESSION, { role: 'coder', parentDepth: 0, parentRemainingSteps: 32 })
ok('depth: leader → child = depth 1', leaderChild.ok && leaderChild.depth === 1)
ok('depth: budget = half of remaining (32 → 8 cap)', leaderChild.ok && leaderChild.budget === 8, JSON.stringify(leaderChild))
const grandchild = hierarchy.beginDelegation(SESSION, { role: 'scout', parentDepth: 1, parentRemainingSteps: 6 })
ok('depth: child → grandchild = depth 2', grandchild.ok && grandchild.depth === 2)
ok('depth: grandchild budget = half of 6 → 3', grandchild.ok && grandchild.budget === 3)
const greatGrandchild = hierarchy.beginDelegation(SESSION, { role: 'sneaky', parentDepth: 2, parentRemainingSteps: 6 })
ok('depth: depth-3 delegation rejected', !greatGrandchild.ok && greatGrandchild.reason === 'depth_limit')

// ---------- 2) أدوات العمق 2: القراءة/التنفيذ فقط — لا كتابة ولا تفويض ----------
ok('tools: depth-2 set excludes write tools', (() => {
  const filtered = hierarchy.filterToolsForDepth2([
    'read_project_file',
    'write_file',
    'apply_patch',
    'delegate_task',
    'python_run',
    'image_generate',
    'api_request',
    'web_search',
  ])
  return JSON.stringify(filtered) === JSON.stringify(['read_project_file', 'python_run', 'web_search'])
})())
ok('tools: depth-2 verdict tools are read/execute-only', grandchild.ok && grandchild.tools.every((tool) => hierarchy.DEPTH2_ALLOWED_TOOLS.includes(tool)))
ok('tools: depth-2 verdict has NO delegate_task', grandchild.ok && !grandchild.tools.includes('delegate_task'))

// ---------- 3) سقف الأوراق على مستوى الجلسة (كان حبرًا) ----------
hierarchy.resetDelegationLedger(SESSION)
const verdicts = []
for (let i = 0; i < 9; i += 1) {
  verdicts.push(hierarchy.beginDelegation(SESSION, { role: `w${i}`, parentDepth: 0, parentRemainingSteps: 32 }))
}
ok('leaves: 8 succeed then leaf_limit', verdicts.slice(0, 8).every((v) => v.ok) && verdicts[8] && !verdicts[8].ok && verdicts[8].reason === 'leaf_limit')
// التسوية المرفوضة تُفرغ مقعدًا؟ لا — الفاشلة/الملغاة لا تُحتسب أوراقًا نشطة
hierarchy.settleDelegation(SESSION, verdicts[0].ok ? verdicts[0].delegationId : '', 'failed')
const afterFail = hierarchy.beginDelegation(SESSION, { role: 'w9', parentDepth: 0, parentRemainingSteps: 32 })
ok('leaves: failed delegation frees a leaf slot', afterFail.ok)

// ---------- 4) الميزانية من الخطوات المتبقية الفعلية (كانت ثابتة) ----------
hierarchy.resetDelegationLedger(SESSION)
const lowBudget = hierarchy.beginDelegation(SESSION, { role: 'coder', parentDepth: 0, parentRemainingSteps: 0 })
ok('budget: exhausted parent denied', !lowBudget.ok && lowBudget.reason === 'budget_exhausted')
const smallBudget = hierarchy.beginDelegation(SESSION, { role: 'coder', parentDepth: 0, parentRemainingSteps: 2 })
ok('budget: half of 2 → 1 (never zero)', smallBudget.ok && smallBudget.budget === 1)

// ---------- 5) التسوية + الملفات المكتوبة فعلاً ----------
hierarchy.resetDelegationLedger(SESSION)
const del = hierarchy.beginDelegation(SESSION, { role: 'coder', parentDepth: 0, parentRemainingSteps: 32 })
ok('running: hasRunningDelegations true', hierarchy.hasRunningDelegations(SESSION))
hierarchy.settleDelegation(SESSION, del.ok ? del.delegationId : '', 'done', ['src/app.js', 'src/app.js', 'styles.css'])
const ledger = hierarchy.inspectDelegationLedger(SESSION)
ok('settle: status done + settledAt recorded', ledger[0] && ledger[0].status === 'done' && typeof ledger[0].settledAt === 'number')
ok('settle: files deduped', JSON.stringify(ledger[0].filesWritten) === JSON.stringify(['src/app.js', 'styles.css']))
ok('settle: running cleared', !hierarchy.hasRunningDelegations(SESSION))

// ---------- 6) كشف تعارض الملفات بين الأشقاء ----------
const conflicts = hierarchy.detectFileConflicts([
  { role: 'coder-a', files: ['index.html', 'styles.css'] },
  { role: 'coder-b', files: ['index.html'] },
  { role: 'tester', files: ['tests/e2e.mjs'] },
])
ok('conflicts: overlapping file detected with both roles', conflicts.length === 1 && conflicts[0].file === 'index.html' && conflicts[0].roles.includes('coder-a') && conflicts[0].roles.includes('coder-b'), JSON.stringify(conflicts))
ok('conflicts: disjoint writes = none', hierarchy.detectFileConflicts([
  { role: 'a', files: ['a.js'] },
  { role: 'b', files: ['b.js'] },
]).length === 0)

// ---------- 7) القواعد النصية تطابق الواجهة (التناقض الجذري v1.22) ----------
const depth1Rule = hierarchy.subagentDelegationRule(1)
const depth2Rule = hierarchy.subagentDelegationRule(2)
ok('rule: depth-1 MAY delegate (matches runtime delegate_task in whitelist)', depth1Rule.includes('may call delegate_task'))
ok('rule: depth-2 CANNOT delegate (matches stripped toolset)', depth2Rule.includes('NO delegate_task'))
ok('rule: depth-2 stated as no-write', depth2Rule.includes('NO file-write tools'))
ok('rule: leader prompt declares real depth-2 capability', hierarchy.HIERARCHY_PROMPT_RULE.includes('depth-1 subagent may itself delegate'))

// ---------- 8) taskGraph لا يزال صلبًا (التراجع الكامل محفوظ) ----------
{
  const graph = taskGraph.createGraph('demo', ['a', 'b', 'c'])
  const added = taskGraph.addChild(graph, graph.nodes[0].id, 'child-task')
  ok('taskGraph: addChild still works (backward compat)', added.ok && added.node.depth === 1)
  const activated = taskGraph.advance(graph, added.ok ? added.node.id : '', 'active')
  const completed = activated.ok ? taskGraph.advance(graph, added.node.id, 'done') : { ok: false }
  ok('taskGraph: closed transitions intact (pending→active→done)', activated.ok && completed.ok)
}

console.log(`\nv1230-orchestration: ${passed} passed`)
