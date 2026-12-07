#!/usr/bin/env node
/**
 * v1.21.0 Activity Timeline — unit suite (user spec Parts 2/3/5/6/7/8/9).
 *
 * Loads the REAL production modules (tsc-transpiled via unit-build.mjs — no
 * simplified mocks): stageGate.ts + activity.ts + view.ts.
 *
 * G1  Stage gate: internal orchestration (tool_selection / observation /
 *     evaluation / judgment / final_response / tool_execution) suppressed in
 *     BOTH modes; pipeline stages agent-only; recovery/permission always on.
 * A1  Event contract: every item derives from a real block with a stable id.
 * A2  File ops first-class: Creating index.html → Created index.html (+icons).
 * A3  Status truth: running+streaming=active, running+!streaming=failed,
 *     done=completed, failed=failed, user_cancelled=cancelled — never inferred
 *     from generated text.
 * A4  Discovery hidden: tool_search/tool_list_available/tool_describe dropped
 *     unless failed (honest budget exhaustion remains visible).
 * A5  Mechanism stages hidden: Choosing tool / Reading result / Checking /
 *     Review / Final answer / Tools rows never reach the timeline.
 * A6  Duplicate events collapse by stable id (Part 9).
 * A7  Smart grouping: ≥3 consecutive completed file ops → «Created N files» /
 *     «Updated N files» with children; a failed op breaks the group (never
 *     hidden) — agent variant only.
 * A8  Summary counts only real events (actions/files/searches/duration).
 * A9  Chat variant: no grouping; meaningful ops only; no empty container.
 * A10 Sensitive absolute paths are never displayed raw.
 * S1  Late/duplicate completion cannot resurrect anything: derivation is pure
 *     over block statuses (terminal-once at the data layer).
 *
 * Run: node scripts/test-v1210-activity.mjs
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
    this.store.removeItem(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
globalThis.window ??= { addEventListener() {}, removeEventListener() {} }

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

const built = await buildAndGet()
const stageGate = built.stageGate
const view = built.view
const activity = built.activity

const { shouldEmitAgentStage } = stageGate
const { deriveActivityTimeline, toolActivity, displayPath, fileIcon, HIDDEN_STAGES } = activity
const { buildReplyView } = view

const now = Date.now()

// ---------- block factories (REAL persisted block shapes — stream.ts writes these) ----------
const agentTool = (overrides = {}) => ({
  type: 'agent_step',
  id: `agent_${Math.random().toString(36).slice(2, 10)}`,
  tool: 'write_file',
  input: { path: 'index.html' },
  label: 'index.html',
  status: 'running',
  startedAt: now - 2000,
  ...overrides,
})
const agentStage = (stage, status = 'active', detail, overrides = {}) => ({
  type: 'agent_stage',
  id: `stage_${stage}_${Math.random().toString(36).slice(2, 8)}`,
  stage,
  status,
  detail,
  round: 1,
  startedAt: now - 4000,
  ...overrides,
})

const labelsOf = (timeline) => timeline.items.map((item) => (item.label.kind === 'text' ? item.label.text : item.label.key))
const operationsOf = (timeline) => timeline.items.map((item) => item.operation)

// ================= G1 — Stage Gate =================
console.log('\n── G1 Stage Gate (Part 2: no mechanism rows in any mode) ──')
for (const stage of ['tool_selection', 'observation', 'evaluation', 'judgment', 'final_response', 'tool_execution']) {
  check(
    `internal ${stage} suppressed in chat`,
    shouldEmitAgentStage(stage, { agentPipeline: false }) === false
  )
  check(
    `internal ${stage} suppressed in agent`,
    shouldEmitAgentStage(stage, { agentPipeline: true }) === false
  )
  check(`internal ${stage} in HIDDEN_STAGES view filter`, HIDDEN_STAGES.has(stage))
}
for (const stage of ['planning', 'delegation', 'verification', 'completion']) {
  check(
    `pipeline ${stage}: agent=true, chat=false`,
    shouldEmitAgentStage(stage, { agentPipeline: true }) === true &&
      shouldEmitAgentStage(stage, { agentPipeline: false }) === false
  )
}
for (const stage of ['permission_check', 'error_recovery']) {
  check(
    `engine-explaining ${stage}: always visible`,
    shouldEmitAgentStage(stage, { agentPipeline: false }) === true &&
      shouldEmitAgentStage(stage, { agentPipeline: true }) === true
  )
}

// ================= A1/A2 — File operations first-class =================
console.log('\n── A1/A2 File operations (Part 6) ──')
{
  const steps = [
    { type: 'agent_tool', key: 't1', block: agentTool({ tool: 'write_file', input: { path: 'index.html' }, label: 'index.html' }) },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: true, variant: 'agent' })
  check('running write_file → single active item', tl.items.length === 1 && tl.items[0].status === 'active')
  check('label = actCreatingFile with real file', tl.items[0].label.kind === 'key' && tl.items[0].label.key === 'actCreatingFile' && tl.items[0].label.params?.file === 'index.html')
  check('operation = file.create', tl.items[0].operation === 'file.create')
  check('icon = file-code for .html', tl.items[0].icon === 'file-code')
  check('header active = the file op itself', tl.active?.id === tl.items[0].id)
}
{
  const steps = [
    {
      type: 'agent_tool',
      key: 't2',
      block: agentTool({ status: 'done', endedAt: now - 500, result: { summary: 'index.html written (2.1 KB)' } }),
    },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  check('done write_file → completed «Created index.html»', tl.items[0].status === 'completed' && tl.items[0].label.key === 'actCreatedFile')
  check('result summary carried for details', tl.items[0].event?.result?.summary === 'index.html written (2.1 KB)')
  check('summary: 1 action · 1 file', tl.summary?.actions === 1 && tl.summary?.files === 1)
}
{
  const edit = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'e1', block: agentTool({ tool: 'edit_file', input: { path: 'src/App.tsx' }, label: 'src/App.tsx', status: 'running' }) }],
    { streaming: true, variant: 'agent' }
  )
  check('edit_file running → «Editing src/App.tsx»', edit.items[0].label.key === 'actEditingFile' && edit.items[0].label.params?.file === 'src/App.tsx')
  const editDone = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'e2', block: agentTool({ tool: 'edit_file', status: 'done', endedAt: now }) }],
    { streaming: false, variant: 'agent' }
  )
  check('edit_file done → «Updated src/App.tsx»', editDone.items[0].label.key === 'actEditedFile')
  check('tsx → file-code icon', editDone.items[0].icon === 'file-code')
}
{
  const png = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'p1', block: agentTool({ tool: 'write_file', input: { path: 'assets/logo.png' }, label: 'assets/logo.png', status: 'done', endedAt: now }) }],
    { streaming: false, variant: 'agent' }
  )
  check('png → file-image icon (Part 4)', png.items[0].icon === 'file-image')
  const pdf = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'p2', block: agentTool({ tool: 'write_file', input: { path: 'docs/report.pdf' }, status: 'done', endedAt: now }) }],
    { streaming: false, variant: 'agent' }
  )
  check('pdf → file-text icon', pdf.items[0].icon === 'file-text')
}

// ================= A3 — Status truth =================
console.log('\n── A3 Status truth (Part 3: never infer from text) ──')
{
  const failed = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'f1', block: agentTool({ status: 'failed', result: { summary: 'disk full' } }) }],
    { streaming: true, variant: 'agent' }
  )
  check('failed tool stays failed (even while streaming)', failed.items[0].status === 'failed')
  check('failed tool error captured', failed.items[0].event?.error === 'disk full')
  const cancelled = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'c1', block: agentTool({ status: 'user_cancelled' }) }],
    { streaming: false, variant: 'agent' }
  )
  check('user_cancelled → cancelled status', cancelled.items[0].status === 'cancelled')
  const orphanRunning = deriveActivityTimeline(
    [{ type: 'agent_tool', key: 'o1', block: agentTool({ status: 'running' }) }],
    { streaming: false, variant: 'agent' }
  )
  check('running block without streaming → failed (no zombie active rows)', orphanRunning.items[0].status === 'failed')
}

// ================= A4 — Discovery hidden =================
console.log('\n── A4 Discovery (Part 2: internal discovery is not a user event) ──')
{
  const steps = [
    { type: 'agent_tool', key: 'd1', block: agentTool({ tool: 'tool_search', input: { query: 'html' }, label: 'html', status: 'done', endedAt: now }) },
    { type: 'agent_tool', key: 'd2', block: agentTool({ tool: 'tool_list_available', label: '', status: 'done', endedAt: now }) },
    { type: 'agent_tool', key: 'w1', block: agentTool({ status: 'done', endedAt: now }) },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  check('completed discovery rows dropped', operationsOf(tl).every((op) => op !== 'discovery'))
  check('real tool row kept beside them', tl.items.length === 1 && tl.items[0].operation === 'file.create')
}
{
  const blocked = deriveActivityTimeline(
    [
      { type: 'agent_tool', key: 'd3', block: agentTool({ tool: 'tool_search', status: 'failed', result: { summary: 'discovery budget exhausted' } }) },
    ],
    { streaming: false, variant: 'agent' }
  )
  check('FAILED discovery stays visible (honest)', blocked.items.length === 1 && blocked.items[0].status === 'failed')
}

// ================= A5 — Mechanism stages hidden =================
console.log('\n── A5 Mechanism stages (Part 2: Choosing tool / Reading result gone) ──')
{
  const steps = [
    { type: 'execution', key: 'exec-1', items: [
      { stage: agentStage('tool_selection', 'done', 'write_file, web_search'), tools: [] },
      { stage: agentStage('tool_execution', 'done', 'write_file'), tools: [agentTool({ status: 'done', endedAt: now })] },
      { stage: agentStage('observation', 'done', 'index.html written'), tools: [] },
      { stage: agentStage('evaluation', 'done', 'output valid'), tools: [] },
      { stage: agentStage('final_response', 'done'), tools: [] },
    ] },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  const keys = labelsOf(tl)
  check('no tool_selection/observation/evaluation/final_response rows', keys.every((key) => !['stageToolSelection', 'stageObservation', 'stageEvaluation', 'stageFinalResponse', 'stageToolExecution'].includes(key)))
  check('only the REAL tool row remains', tl.items.length === 1 && tl.items[0].operation === 'file.create')
}
{
  const steps = [
    { type: 'execution', key: 'exec-2', items: [
      { stage: agentStage('planning', 'done', '5 steps'), tools: [] },
      { stage: agentStage('verification', 'done', 'checking 2 file(s)'), tools: [] },
      { stage: agentStage('completion', 'done', '2 tool step(s) · 1 file(s) delivered'), tools: [] },
    ] },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  const keys = labelsOf(tl)
  check('planning + verification kept in agent mode', keys.includes('actPlanning') && keys.includes('actVerifying'))
  check('completion row dropped (summary row replaces «Done»)', !keys.includes('stageCompletion') && !keys.includes('actCompleting'))
}

// ================= A6 — Duplicate events collapse =================
console.log('\n── A6 Duplicate events (Part 9) ──')
{
  const same = agentTool({ status: 'done', endedAt: now })
  const steps = [
    { type: 'agent_tool', key: same.id, block: same },
    { type: 'agent_tool', key: same.id, block: same },
    { type: 'agent_tool', key: same.id, block: same },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  check('3 identical event ids → 1 timeline entry', tl.items.length === 1)
}

// ================= A7 — Smart grouping =================
console.log('\n── A7 Grouping (Part 7) ──')
{
  const files = ['index.html', 'styles.css', 'app.js', 'assets/logo.svg']
  const steps = files.map((path, index) => ({
    type: 'agent_tool',
    key: `g${index}`,
    block: agentTool({ input: { path }, label: path, status: 'done', endedAt: now - index * 100 }),
  }))
  const agent = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  check('4 completed file ops → 1 group (agent)', agent.items.length === 1 && agent.items[0].children?.length === 4)
  check('mixed create group → «Updated N files»… created only → «Created N files»', agent.items[0].label.key === 'actGroupCreated' && agent.items[0].label.params?.count === '4')
  const chat = deriveActivityTimeline(steps, { streaming: false, variant: 'chat' })
  check('chat variant keeps individual compact rows (no grouping)', chat.items.length === 4)
}
{
  const steps = [
    { type: 'agent_tool', key: 'b1', block: agentTool({ input: { path: 'a.html' }, label: 'a.html', status: 'done', endedAt: now }) },
    { type: 'agent_tool', key: 'b2', block: agentTool({ input: { path: 'b.css' }, label: 'b.css', status: 'failed', result: { summary: 'permission denied' } }) },
    { type: 'agent_tool', key: 'b3', block: agentTool({ input: { path: 'c.js' }, label: 'c.js', status: 'done', endedAt: now }) },
    { type: 'agent_tool', key: 'b4', block: agentTool({ input: { path: 'd.js' }, label: 'd.js', status: 'done', endedAt: now }) },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  const ops = operationsOf(tl)
  check('failed file op is NEVER hidden inside a group', tl.items.some((item) => item.status === 'failed' && item.operation === 'file.create'))
  check('no group forms when a failure is present', !tl.items.some((item) => item.children))
  check('all four rows visible in order', ops.filter((op) => op === 'file.create').length === 4)
}

// ================= A8 — Summary from real events only =================
console.log('\n── A8 Summary (Part 7) ──')
{
  const started = now - 10_000
  const steps = [
    { type: 'agent_tool', key: 's1', block: agentTool({ tool: 'web_search', input: { query: 'q' }, label: 'q', status: 'done', endedAt: started + 3000, startedAt: started }) },
    { type: 'agent_tool', key: 's2', block: agentTool({ status: 'done', endedAt: started + 8000, startedAt: started + 4000 }) },
    { type: 'agent_tool', key: 's3', block: agentTool({ tool: 'edit_file', input: { path: 'x.css' }, label: 'x.css', status: 'done', endedAt: started + 9000, startedAt: started + 8200 }) },
    { type: 'thinking', key: 'th1', blocks: [{ thinking: 'deep thought', startedAt: started - 2000, endedAt: started - 1000 }] },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'agent' })
  check('actions = 3 external completed (thinking excluded)', tl.summary?.actions === 3)
  check('files = 2 (write + edit)', tl.summary?.files === 2)
  check('searches = 1', tl.summary?.searches === 1)
  check('duration from real timestamps (≈9s window, thinking excluded)', tl.summary.durationMs >= 8000 && tl.summary.durationMs <= 9500)
  check('doneCount = 3', tl.doneCount === 3)
}

// ================= A9 — Chat variant =================
console.log('\n── A9 Chat mode (Part 1A: clean conversation) ──')
{
  const tl = deriveActivityTimeline([], { streaming: true, variant: 'chat' })
  check('empty steps → empty timeline (no container)', tl.empty && tl.items.length === 0)
}
{
  // A greeting with thinking only: thinking row renders, zero external rows
  const steps = [
    { type: 'thinking', key: 'th', blocks: [{ thinking: 'hmm', startedAt: now - 1000, endedAt: now }] },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: true, variant: 'chat' })
  check('thinking-only chat → 1 thinking row, no external ops', tl.items.length === 1 && tl.items[0].operation === 'thinking')
  check('no summary for pure conversation', tl.summary === null)
}
{
  // Chat with a genuine web search → compact meaningful activity
  const steps = [
    {
      type: 'search',
      key: 'sr1',
      kind: 'web_search',
      queries: ['weather tokyo'],
      results: [{ url: 'https://example.com/1', title: 'Weather', siteName: 'example.com', publishedAt: null, snippet: null, siteIcon: null, index: 1 }],
      status: 'done',
    },
  ]
  const tl = deriveActivityTimeline(steps, { streaming: false, variant: 'chat' })
  check('chat web search → single web.search row', tl.items.length === 1 && tl.items[0].operation === 'web.search')
  check('completed search → «Found N sources» with real count', tl.items[0].label.key === 'actFoundSources' && tl.items[0].label.params?.count === '1')
}

// ================= A10 — Path hygiene =================
console.log('\n── A10 Path hygiene (Part 6) ──')
{
  check('absolute path trimmed to last two segments', displayPath('/Users/someone/secret/project/index.html') === 'project/index.html')
  check('windows path handled (backslashes normalized)', displayPath('C:\\Users\\n\\app\\src\\main.js') === 'src/main.js')
  check('relative path untouched', displayPath('src/App.tsx') === 'src/App.tsx')
  check('fileIcon: svg → file-image', fileIcon('assets/icon.svg') === 'file-image')
}

// ================= A11 — buildReplyView → timeline integration =================
console.log('\n── A11 Real view pipeline (blocks → steps → timeline) ──')
{
  const message = {
    id: 'm1',
    role: 'assistant',
    status: 'done',
    thinking: false,
    blocks: [
      agentStage('tool_execution', 'done', 'write_file'),
      { ...agentTool({ status: 'done', endedAt: now, result: { summary: 'written' } }) },
      { type: 'text', text: 'Done — your page is ready.' },
    ],
  }
  const replyView = buildReplyView(message, false)
  const tl = deriveActivityTimeline(replyView.steps, { streaming: false, variant: 'agent' })
  check('pipeline: real block → step → file.create completed item', tl.items.some((item) => item.operation === 'file.create' && item.status === 'completed'))
  check('pipeline: final answer is NOT a timeline row', !tl.items.some((item) => item.operation === 'narration' && item.status !== 'completed'))
}

// ================= S1 — Terminal-once semantics =================
console.log('\n── S1 Late events (Part 9) ──')
{
  const done = agentTool({ status: 'done', endedAt: now - 1000 })
  const stepsA = [{ type: 'agent_tool', key: done.id, block: done }]
  const tlA = deriveActivityTimeline(stepsA, { streaming: false, variant: 'agent' })
  const stepsB = [
    { type: 'agent_tool', key: done.id, block: done },
    { type: 'agent_tool', key: done.id, block: { ...done, status: 'running' } },
  ]
  const tlB = deriveActivityTimeline(stepsB, { streaming: true, variant: 'agent' })
  check('late duplicate running event cannot un-complete a done row', tlB.items.length === 1 && tlB.items[0].status === 'completed')
  check('derivation is pure: same input → same model', JSON.stringify(labelsOf(tlA)) === JSON.stringify(labelsOf(tlB)))
}

// ================= A7b — Verification collapse + bridged grouping =================
console.log('\n── A7b Verification collapse + bridged grouping (real engine shape) ──')
{
  // REAL engine shape: write → verify(per file) → write → verify → write → verify + verify summary
  const verify = (detail) => agentStage('verification', 'done', detail)
  const realSteps = [
    {
      type: 'execution',
      key: 'exec-real',
      items: [
        {
          stage: agentStage('tool_execution', 'done', 'write_file'),
          tools: [agentTool({ input: { path: 'index.html' }, label: 'index.html', status: 'done', endedAt: now - 60 })],
        },
        { stage: verify('write_file → verified on disk (index.html · 80 bytes)'), tools: [] },
        {
          stage: agentStage('tool_execution', 'done', 'write_file'),
          tools: [agentTool({ input: { path: 'styles.css' }, label: 'styles.css', status: 'done', endedAt: now - 40 })],
        },
        { stage: verify('write_file → verified on disk (styles.css · 14 bytes)'), tools: [] },
        {
          stage: agentStage('tool_execution', 'done', 'write_file'),
          tools: [agentTool({ input: { path: 'app.js' }, label: 'app.js', status: 'done', endedAt: now - 20 })],
        },
        { stage: verify('write_file → verified on disk (app.js · 14 bytes)'), tools: [] },
        { stage: verify('3 file(s) verified'), tools: [] },
      ],
    },
  ]
  const tl = deriveActivityTimeline(realSteps, { streaming: false, variant: 'agent' })
  const keys = labelsOf(tl)
  check('per-file verification rows collapsed into ONE honest row', keys.filter((key) => key === 'actVerifying').length === 1)
  check('bridged grouping still forms across verification stages', tl.items.some((item) => item.children?.length === 3))
  check('group label «Created 3 files»', tl.items.some((item) => item.label.kind === 'key' && item.label.key === 'actGroupCreated'))
  check('merged verification detail = the real cumulative fact', tl.items.some((item) => item.event?.resource === '3 file(s) verified'))
  check('summary counts the merged verification ONCE (3 files + 1 verify = 4)', tl.summary?.actions === 4 && tl.summary?.files === 3)
  const chat = deriveActivityTimeline(realSteps, { streaming: false, variant: 'chat' })
  check('chat variant: no group, individual rows kept', !chat.items.some((item) => item.children) && chat.items.filter((item) => item.operation === 'file.create').length === 3)
}

console.log(`\n${'═'.repeat(62)}`)
console.log(`v1.21.0 activity contract: ${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
