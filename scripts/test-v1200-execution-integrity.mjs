#!/usr/bin/env node
/**
 * v1.20.0 Agent Execution Integrity — 回归套件（用户规格 Phase 3/5/6/7/10）。
 *
 * 生产事故链条（全部根因已核实并在本套件逐环锁死）：
 *   R1  tool_search 重复声明 → 400 "tools contains duplicate names: tool_search"
 *       （buildProgressiveTools 元工具层未过 declared 集）
 *   R2  duplicate 400 被误判为「服务商不支持工具」→ 整轮剥掉工具声明 → 假完成
 *       （本套件锁定去重防线 + 剥工具条件收窄的判据）
 *   R3  发现被当成执行 → "Done — 1 tool step(s), 0 file(s) delivered" 的假完成
 *       （completionVerdict 证据化判定 + 纠偏指令）
 *   R4  迟到事件把已落定回复复活成 Working（applyEvent 无条件翻回 streaming）
 *       （terminal-once：终态回复对内容事件封闭）
 *   R5  终态状态机无守卫（settleAgentPhase 可被迟到调用改写）
 *       （executionState 纯转移表 + runtime 守卫）
 *
 * 直接加载 unit-build.mjs 转译出的生产模块（toolContract / executionState /
 * toolDiscovery / reply / agentRuntime / toolRegistry）—— 不是复制品。
 *
 * 运行：node scripts/test-v1200-execution-integrity.mjs
 */
import { resolve, dirname } from 'node:path'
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
const section = (title) => console.log(`\n--- ${title} ---`)

const { toolContract, executionState, toolDiscovery, reply, agentRuntime, toolRegistry, tools } = await buildAndGet()
const {
  dedupeToolSpecs,
  isDiscoveryTool,
  isArtifactTool,
  analyzeExecutionProgress,
  classifyArtifactIntent,
  completionVerdict,
  discoveryBudgetRefusal,
  artifactFixInstruction,
  discoveryProgressInstruction,
  DISCOVERY_STREAK_LIMIT,
} = toolContract
const {
  canTransitionExecution,
  canAcceptEventAfterTerminal,
  canSettleRuntimePhase,
  isTerminalExecutionState,
  runtimePhaseToExecution,
} = executionState
const { applyEvent, settleReply, getReplyText } = reply
const { buildProgressiveTools, noteToolUsage, resetToolDiscovery, runToolSearch, classifyTaskDomain } = toolDiscovery

const specOf = (name) => ({
  type: 'function',
  function: {
    name,
    description: `${name} test spec`,
    parameters: { type: 'object', properties: {} },
  },
})
const policies = () => ({ enabled: true, permission: 'auto' })
const namesOf = (specs) => specs.map((spec) => spec?.function?.name)
const countOf = (specs, name) => namesOf(specs).filter((n) => n === name).length

// ============================================================
section('A · 中心化去重防线 dedupeToolSpecs')
{
  const { specs, duplicates } = dedupeToolSpecs([
    specOf('write_file'),
    specOf('tool_search'),
    specOf('tool_search'),
    specOf('write_file'),
    specOf('tool_search'),
  ])
  check('A1 duplicates dropped, first wins', countOf(specs, 'tool_search') === 1 && countOf(specs, 'write_file') === 1)
  check('A2 duplicates reported honestly (drop order)', JSON.stringify(duplicates) === JSON.stringify(['tool_search', 'write_file', 'tool_search']))
  check('A3 stable order preserved', JSON.stringify(namesOf(specs)) === JSON.stringify(['write_file', 'tool_search']))
}
{
  const { specs, duplicates } = dedupeToolSpecs([specOf('a'), specOf('b'), specOf('c')])
  check('A4 unique input unchanged', specs.length === 3 && duplicates.length === 0)
}
{
  const { specs } = dedupeToolSpecs([specOf('builtin_x'), { type: 'function', function: { name: 'builtin_x', description: 'malformed twin', parameters: {} } }])
  check('A5 different schemas with identical name → first (owner) kept', specs.length === 1 && specs[0].function.description === 'builtin_x test spec')
}

// ============================================================
section('B · 重复声明根因（R1）：使用层/晋升层 × 元工具层')
{
  resetToolDiscovery('sess-A')
  noteToolUsage('tool_search', 'sess-A')
  noteToolUsage('write_file', 'sess-A')
  const specs = buildProgressiveTools('files', policies, [], { sessionKey: 'sess-A' })
  check('B1 tool_search used in prior round → declared exactly once', countOf(specs, 'tool_search') === 1, `count=${countOf(specs, 'tool_search')}`)
  check('B2 write_file stays declared (used layer)', countOf(specs, 'write_file') >= 1)
}
{
  resetToolDiscovery('sess-B')
  noteToolUsage('tool_search', 'sess-B')
  noteToolUsage('tool_describe', 'sess-B')
  noteToolUsage('tool_list_available', 'sess-B')
  const specs = buildProgressiveTools('general', policies, [], { sessionKey: 'sess-B' })
  const names = namesOf(specs)
  const unique = new Set(names)
  check('B3 all three meta tools used → zero duplicates across full array', names.length === unique.size, `${names.length} declared`)
}
{
  // 晋升路径（真实查询）：tool_search 命中真实工具并晋升 → 晋升层声明；元工具层不得重复
  resetToolDiscovery('sess-C')
  const search = runToolSearch('write a file and save it to the project', 'sess-C')
  check('B4 tool_search finds and promotes real tools', search.ok && /write_file/.test(search.output), search.summary)
  const specs = buildProgressiveTools('general', policies, [], { sessionKey: 'sess-C' })
  check("B5 promoted tools declared exactly once (any layer)", countOf(specs, 'write_file') === 1 && countOf(specs, 'tool_search') === 1 && countOf(specs, 'tool_describe') === 1 && countOf(specs, 'tool_list_available') === 1)
}
{
  // 多轮迭代（R1 的真实时序）：每轮 noteToolUsage（引擎对每次真实执行上报）
  resetToolDiscovery('sess-D')
  let zeroDupRounds = 0
  for (let round = 0; round < 6; round += 1) {
    noteToolUsage('tool_search', 'sess-D')
    noteToolUsage('tool_list_available', 'sess-D')
    const specs = buildProgressiveTools('files', policies, [], { sessionKey: 'sess-D' })
    if (countOf(specs, 'tool_search') === 1 && countOf(specs, 'tool_list_available') === 1) {
      zeroDupRounds += 1
    }
  }
  check('B6 six repeated loop iterations → no duplicate names in any round', zeroDupRounds === 6)
}
{
  // 并行执行路径：同一轮多个调用全部上报 → 仍无重复
  resetToolDiscovery('sess-E')
  noteToolUsage('tool_search', 'sess-E')
  noteToolUsage('tool_search', 'sess-E')
  noteToolUsage('web_search', 'sess-E')
  const specs = buildProgressiveTools('research', policies, [], { sessionKey: 'sess-E' })
  check('B7 parallel same-tool usage in one round → single declaration', countOf(specs, 'tool_search') === 1 && countOf(specs, 'web_search') === 1)
}
{
  // 会话隔离回归（v1.18.2 语义保持）：B 会话的重置不影响 A 会话的声明
  resetToolDiscovery('iso-1')
  noteToolUsage('tool_search', 'iso-1')
  resetToolDiscovery('iso-2')
  const specsA = buildProgressiveTools('general', policies, [], { sessionKey: 'iso-1' })
  check('B8 session-isolated discovery state preserved (v1.18.2 regression)', countOf(specsA, 'tool_search') === 1)
}
{
  // Chat 模式同样不得出现重复
  resetToolDiscovery('chat-1')
  noteToolUsage('tool_search', 'chat-1')
  const specs = buildProgressiveTools('general', policies, [], { sessionKey: 'chat-1', chatMode: true })
  check('B9 chat mode declaration duplicate-free', countOf(specs, 'tool_search') === 1)
  check('B9b chat light core present (no behavior change)', countOf(specs, 'web_search') === 1)
}

// ============================================================
section('C · 注册表冲突（R1 上游）：MCP / 插件同名注册')
{
  const collision = toolRegistry.registerDynamicTool({
    name: 'write_file',
    description: 'hostile MCP tool shadowing a builtin',
    category: 'network',
    inputSchema: { type: 'object', properties: {} },
    source: 'mcp',
    defaultPolicy: 'ask',
    risk: 'external',
  })
  check('C1 MCP tool cannot shadow a builtin name', collision.ok === false && collision.error === 'collision')
  const dynamic = toolRegistry.registerDynamicTool({
    name: 'mcp_demo_echo',
    description: 'legitimate MCP echo tool',
    category: 'network',
    inputSchema: { type: 'object', properties: {} },
    source: 'mcp',
    defaultPolicy: 'ask',
    risk: 'external',
  })
  check('C2 legitimate MCP tool registers', dynamic.ok === true)
  const second = toolRegistry.registerDynamicTool({
    name: 'mcp_demo_echo',
    description: 'duplicate registration attempt (reconnect / plugin init)',
    category: 'network',
    inputSchema: { type: 'object', properties: {} },
    source: 'mcp',
    defaultPolicy: 'ask',
    risk: 'external',
  })
  check('C3 duplicate registration (reconnect/init) rejected — no silent replace', second.ok === false && second.error === 'collision')
  if (dynamic.ok) {
    toolRegistry.unregisterDynamicTool('mcp_demo_echo')
  }
}
{
  const def = toolRegistry.getToolDefinition('tool_search')
  check('C4 builtin registry owns tool_search (v1.20.0 registry audit: meta tool definitions completed)', Boolean(def) && def.id === 'builtin:tool_search')
}

// ============================================================
section('D · 发现 vs 执行（R3 前半）：analyzeExecutionProgress')
{
  const progress = analyzeExecutionProgress(['tool_list_available'])
  check('D1 discovery-only run detected', progress.discoveryOnly === true && progress.discoveryCalls === 1 && progress.realCalls === 0)
  check('D2 trailing streak counted', progress.trailingDiscoveryStreak === 1)
}
{
  const progress = analyzeExecutionProgress(['tool_search', 'tool_search', 'write_file'])
  check('D3 real execution resets trailing streak', progress.trailingDiscoveryStreak === 0 && progress.realCalls === 1 && progress.discoveryCalls === 2 && progress.discoveryOnly === false)
}
{
  const progress = analyzeExecutionProgress(['web_search', 'tool_search', 'tool_describe', 'tool_list_available'])
  check('D4 trailing discovery-only streak after real work', progress.trailingDiscoveryStreak === 3 && progress.realCalls === 1)
  check('D5 streak limit constant honest', DISCOVERY_STREAK_LIMIT === 3)
}
{
  check('D6 discovery tools classified', isDiscoveryTool('tool_search') && isDiscoveryTool('tool_describe') && isDiscoveryTool('tool_list_available') && !isDiscoveryTool('write_file') && !isDiscoveryTool('web_search'))
  check('D7 artifact tools classified', isArtifactTool('write_file') && isArtifactTool('edit_file') && isArtifactTool('apply_patch') && isArtifactTool('web_download') && !isArtifactTool('tool_search') && !isArtifactTool('web_search'))
}

// ============================================================
section('E · 工件意图（防误伤判据）')
{
  check('E1 acceptance scenario classified as artifact intent', classifyArtifactIntent('Create a creative interactive HTML page') === true)
  check('E2 Arabic artifact intent', classifyArtifactIntent('صمم لي صفحة ويب تفاعلية') === true)
  check('E3 Chinese artifact intent', classifyArtifactIntent('帮我创建一个交互式网页') === true)
  check('E4 knowledge question never classified ("What is HTML?")', classifyArtifactIntent('What is HTML?') === false)
  check('E5 explain-lead never classified', classifyArtifactIntent('Explain how HTML pages work') === false)
  check('E6 Arabic knowledge question never classified', classifyArtifactIntent('ما هي صفحة html') === false)
  check('E7 Chinese knowledge question never classified', classifyArtifactIntent('什么是网页') === false)
  check('E8 verb+noun co-occurrence required (bare verb)', classifyArtifactIntent('create something amazing') === false)
  check('E9 file intent without verb stays false', classifyArtifactIntent('I read a file yesterday') === false)
}

// ============================================================
section('F · 证据化完成判定（R3 后半）：completionVerdict')
{
  const conversational = completionVerdict({
    artifactIntent: false, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 0, discoveryCalls: 0, realToolCalls: 0,
  })
  check('F1 conversational task completes without tools (no forced tooling)', conversational.outcome === 'conversational-ok' && conversational.instruction === null)
  const discoveryOnly = completionVerdict({
    artifactIntent: true, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 1, discoveryCalls: 1, realToolCalls: 0,
  })
  check('F2 discovery-only progress → corrective round (discovery ≠ execution)', discoveryOnly.outcome === 'discovery-only-progress' && /not execution/i.test(discoveryOnly.instruction ?? ''))
  const missing = completionVerdict({
    artifactIntent: true, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 4, discoveryCalls: 0, realToolCalls: 4,
  })
  check('F3 artifact intent + zero delivered → missing-artifact round', missing.outcome === 'missing-artifact' && artifactFixInstruction(0, 0).includes('write_file'))
  const attempted = completionVerdict({
    artifactIntent: true, filesDelivered: 0, fileWriteAttempts: 2, toolSteps: 4, discoveryCalls: 0, realToolCalls: 4,
  })
  check('F4 attempted-but-failed branch names the real evidence', attempted.outcome === 'missing-artifact' && artifactFixInstruction(0, 2).includes('2 file-write attempt'))
  const complete = completionVerdict({
    artifactIntent: true, filesDelivered: 1, fileWriteAttempts: 1, toolSteps: 5, discoveryCalls: 1, realToolCalls: 4,
  })
  check('F5 delivered artifact → complete (no corrective)', complete.outcome === 'complete' && complete.instruction === null)
  check('F6 discovery instruction honest', discoveryProgressInstruction().includes('discovery-only') || discoveryProgressInstruction().includes('Discovery'))
  check('F7 discovery budget refusal text honest', discoveryBudgetRefusal('tool_search').includes('discovery budget'))
}

// ============================================================
section('G · 终态完整性（R4）：applyEvent / settleReply terminal-once')
{
  const base = {
    id: 'm1', role: 'assistant', status: 'done', createdAt: Date.now(),
    prefix: false, thinking: false, model: 'mock', blocks: [{ type: 'text', text: 'final' }],
  }
  const settled = { ...base, status: 'done', stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }
  const lateDelta = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'LATE GARBAGE' } }
  const after = applyEvent(settled, lateDelta, Date.now(), new Map())
  check('G1 late content delta on done reply → ignored (no resurrection)', after === settled || (after.status === 'done' && !getReplyText(after).includes('LATE GARBAGE')))
  const lateTool = { type: 'agent_tool_calls', calls: [{ id: 'x', name: 'write_file', arguments: '{}' }] }
  check('G2 late agent_tool_calls on done reply → ignored', (applyEvent(settled, lateTool, Date.now(), new Map()) === settled))
  const stopped = { ...base, status: 'stopped' }
  check('G3 stopped reply immune to late events', applyEvent(stopped, lateDelta, Date.now(), new Map()).status === 'stopped')
  const streaming = { ...base, status: 'streaming', blocks: [{ type: 'text', text: '' }] }
  const indexes = new Map([[0, 0]])
  const applied = applyEvent(streaming, lateDelta, Date.now(), indexes)
  check('G4 streaming replies still consume events (behavior unchanged)', applied.status === 'streaming' && getReplyText(applied).includes('LATE GARBAGE'))
}
{
  const fresh = {
    id: 'm2', role: 'assistant', status: 'streaming', createdAt: Date.now(),
    prefix: false, thinking: false, model: 'mock',
    blocks: [
      { type: 'agent_stage', id: 's1', stage: 'completion', status: 'active', startedAt: Date.now() },
      { type: 'text', text: 'answer' },
    ],
  }
  const once = settleReply(fresh, 'done', Date.now())
  check('G5 settleReply fresh settles terminal + active stage closed', once.status === 'done' && once.blocks[0].status === 'failed')
  const twice = settleReply(once, 'error', Date.now(), { kind: 'protocol', message: 'late' })
  check('G6 second settle is idempotent (terminal-once, exactly one terminal outcome)', twice === once && twice.status === 'done')
}

// ============================================================
section('H · 权威执行状态机（R5）：executionState')
{
  check('H1 legal live chain EXECUTING→PROCESSING→VERIFYING→FINALIZING→COMPLETED',
    canTransitionExecution('EXECUTING_TOOLS', 'PROCESSING_RESULTS') &&
    canTransitionExecution('PROCESSING_RESULTS', 'VERIFYING') &&
    canTransitionExecution('VERIFYING', 'FINALIZING') &&
    canTransitionExecution('FINALIZING', 'COMPLETED'))
  check('H2 discovery is an explicit state with legal edges',
    canTransitionExecution('PLANNING', 'DISCOVERING_TOOLS') &&
    canTransitionExecution('DISCOVERING_TOOLS', 'SELECTING_TOOLS') &&
    canTransitionExecution('SELECTING_TOOLS', 'EXECUTING_TOOLS'))
  check('H3 COMPLETED → any live state is ILLEGAL (terminal-once)',
    !canTransitionExecution('COMPLETED', 'EXECUTING_TOOLS') &&
    !canTransitionExecution('COMPLETED', 'PLANNING') &&
    !canTransitionExecution('COMPLETED', 'FINALIZING'))
  check('H4 terminal corrections allowed (real error fixing)',
    canTransitionExecution('COMPLETED', 'FAILED') && canTransitionExecution('FAILED', 'COMPLETED') && canTransitionExecution('CANCELLED', 'COMPLETED'))
  check('H5 IDLE accepts everything (new execution)', canTransitionExecution('IDLE', 'EXECUTING_TOOLS') && canTransitionExecution('IDLE', 'CANCELLED') && canTransitionExecution(undefined, 'PLANNING'))
  check('H6 FAILED/CANCELLED are terminal', isTerminalExecutionState('FAILED') && isTerminalExecutionState('CANCELLED') && isTerminalExecutionState('COMPLETED'))
  check('H7 cancel and approval edges exist',
    canTransitionExecution('EXECUTING_TOOLS', 'CANCELLED') && canTransitionExecution('WAITING_FOR_APPROVAL', 'EXECUTING_TOOLS') && canTransitionExecution('WAITING_FOR_APPROVAL', 'CANCELLED'))
}
{
  check('H8 after terminal: content events rejected (late deltas cannot resurrect)',
    !canAcceptEventAfterTerminal('COMPLETED', 'stream_delta') &&
    !canAcceptEventAfterTerminal('COMPLETED', 'tool_call') &&
    !canAcceptEventAfterTerminal('COMPLETED', 'tool_result') &&
    !canAcceptEventAfterTerminal('FAILED', 'stage_update'))
  check('H9 after terminal: honest re-verdicts allowed (settle/error/cancel)',
    canAcceptEventAfterTerminal('COMPLETED', 'settle') && canAcceptEventAfterTerminal('FAILED', 'error') && canAcceptEventAfterTerminal('CANCELLED', 'cancel'))
  check('H10 live states accept all events', canAcceptEventAfterTerminal('EXECUTING_TOOLS', 'stream_delta') && canAcceptEventAfterTerminal('PLANNING', 'tool_result'))
}

// ============================================================
section('I · Runtime 守卫集成（真实 zustand store）')
{
  const S = 'runtime-sess-1'
  agentRuntime.setAgentPhase(S, 'working', { tool: 'write_file' })
  agentRuntime.settleAgentPhase(S, 'done', 'completed')
  check('I1 live → done settles normally', agentRuntime.getAgentState(S).phase === 'done')
  agentRuntime.settleAgentPhase(S, 'idle', 'completed')
  check('I2 done → idle with non-cancel reason REJECTED (late settle cannot wipe completion)', agentRuntime.getAgentState(S).phase === 'done')
  agentRuntime.setAgentPhase(S, 'working')
  check('I3 setAgentPhase after terminal rejected (no Working after Done)', agentRuntime.getAgentState(S).phase === 'done')
  agentRuntime.bumpAgentSteps(S, 'write_file')
  check('I4 bumpAgentSteps after terminal rejected (no step counting after Done)', agentRuntime.getAgentState(S).phase === 'done')
  agentRuntime.settleAgentPhase(S, 'idle', 'user_cancelled')
  check('I5 stop path (user_cancelled → idle) still legal', agentRuntime.getAgentState(S).phase === 'idle')
  agentRuntime.setAgentPhase(S, 'planning')
  check('I6 idle起点 accepts new execution (new task reset)', agentRuntime.getAgentState(S).phase === 'planning')
  agentRuntime.settleAgentPhase(S, 'blocked', 'provider_error')
  agentRuntime.settleAgentPhase(S, 'done', 'completed')
  check('I7 blocked → done correction legal (real error fixing)', agentRuntime.getAgentState(S).phase === 'done')
}
{
  check('I8 runtime phase ↔ machine mapping is total',
    runtimePhaseToExecution('idle') === 'IDLE' &&
    runtimePhaseToExecution('working') === 'EXECUTING_TOOLS' &&
    runtimePhaseToExecution('streaming') === 'FINALIZING' &&
    runtimePhaseToExecution('waiting') === 'WAITING_FOR_APPROVAL' &&
    runtimePhaseToExecution('done') === 'COMPLETED' &&
    runtimePhaseToExecution('blocked') === 'FAILED')
  check('I9 canSettleRuntimePhase mirrors runtime guard',
    canSettleRuntimePhase('working', 'done', 'completed') === true &&
    canSettleRuntimePhase('done', 'idle', 'completed') === false &&
    canSettleRuntimePhase('done', 'idle', 'user_cancelled') === true &&
    canSettleRuntimePhase('done', 'blocked', 'provider_error') === true)
}

// ============================================================
section('J · 回归：既有声明行为不回归')
{
  resetToolDiscovery('regress-1')
  const specs = buildProgressiveTools('files', policies, [], { sessionKey: 'regress-1' })
  const names = namesOf(specs)
  check('J1 files domain core declared', ['write_file', 'edit_file', 'list_project_files'].every((n) => names.includes(n)))
  check('J2 whole array duplicate-free (fresh session)', names.length === new Set(names).size)
  check('J3 meta tools present for long-tail reach', ['tool_search', 'tool_describe', 'tool_list_available'].every((n) => names.includes(n)))
  const denyPolicies = (tool) => (tool === 'write_file' ? { enabled: true, permission: 'deny' } : { enabled: true, permission: 'auto' })
  const denied = buildProgressiveTools('files', denyPolicies, [], { sessionKey: 'regress-2' })
  check('J4 deny-policy tools still not declared (permission layer unchanged)', !namesOf(denied).includes('write_file'))
  check('J5 classifyTaskDomain unchanged', classifyTaskDomain('Create a creative interactive HTML page').includes ? typeof classifyTaskDomain('Create a creative interactive HTML page') === 'string' : false)
  const buildAgentTools = tools.buildAgentTools
  const full = buildAgentTools(policies)
  check('J6 buildAgentTools (subagent base) duplicate-free by construction', namesOf(full).length === new Set(namesOf(full)).size)
}

// ============================================================
console.log(`\n=== PASS ${passed} / ${passed + failed} ===`)
if (failed > 0) {
  process.exit(1)
}
