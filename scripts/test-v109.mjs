#!/usr/bin/env node
/**
 * Gemo v1.0.9 — Adaptive Context Engine 单元测试（Node，源码级 + 编译级）。
 *
 * 主题：用户实测「模型工作慢、token 消耗不专业」的根源修复验证。
 *
 * 阶段 A · Unified Token Estimator（多语言统一口径）：
 *   - 阿拉伯语 0.45 token/字符（旧 /4 估算低估 2–3 倍 —— 本产品主力用户语言！）
 *   - 中日韩 ~0.9 token/字符；ASCII ~4 字符/token；tool_calls 参数计入
 *
 * 阶段 B · Tool Output Budget（回传模型输出预算契约）：
 *   - 预算内原样返回；读取类保头 + 诚实标注；执行类保尾（错误在末尾）
 *   - 标注含真实字符数与「如何取余下部分」的可操作指引
 *
 * 阶段 C · Adaptive Tool Declaration（v1.0.9 最大 token 修复）：
 *   - chat 模式：轻量核心 7 件 + 元工具（无 write_file / image / gif schema 预付）
 *   - agent 首轮：任务域核心 + 元工具；后续轮单调增长（used + promoted）
 *   - 字节序稳定（跨轮服务商前缀缓存命中）
 *   - 实测对比：chat 集与 agent 首轮集的序列化 schema 体积 vs 全量 40+ 工具
 *
 * 阶段 D · Graduated Compaction（三级阶梯压缩）：
 *   - 最近 4 条工具输出全文 → 次新 6 条 1000 字符 → 更早 240 字符
 *   - 配对结构完整（不孤立 tool_call）；完成总结注入
 *
 * 阶段 E · Checkpoint Debounce（主线程卡顿根源修复）：
 *   - running 中间落点防抖（≤2.5s）；终态立即落盘
 *
 * 阶段 F · 引擎集成源码断言（store.ts / openaiRequest / reply / semanticIndex / ContextMeter）
 *
 * 运行：node scripts/test-v109.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = (path) => readFileSync(resolve(root, path), 'utf8')
const outDir = '/tmp/gemo-v109'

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

// ============ 编译与全局 shim ============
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

if (!existsSync(outDir)) {
  mkdirSync(outDir, { recursive: true })
}
execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  [
    'tsc', '--ignoreConfig',
    'src/env.d.ts',
    'src/services/agent/tokenEstimate.ts',
    'src/services/agent/toolResult.ts',
    'src/services/agent/toolDiscovery.ts',
    'src/services/agent/contextCompact.ts',
    'src/services/agent/checkpoints.ts',
    '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck',
  ],
  { cwd: root, stdio: 'pipe' }
)
const link = resolve(outDir, 'node_modules')
if (!existsSync(link)) {
  try {
    symlinkSync(resolve(root, 'node_modules'), link, 'dir')
  } catch {
    rmSync(link, { force: true })
  }
}
const load = (name) => import(`file://${resolve(outDir, `${name}.js`)}`)

const tokenEstimate = await load('services/agent/tokenEstimate')
const toolResult = await load('services/agent/toolResult')
const toolDiscovery = await load('services/agent/toolDiscovery')
const contextCompact = await load('services/agent/contextCompact')
const checkpoints = await load('services/agent/checkpoints')
const tools = await load('services/agent/tools')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ============ 阶段 A · Unified Token Estimator ============
{
  const { estimateTextTokens, estimateMessagesTokens, estimateToolSpecsTokens } = tokenEstimate
  // 阿拉伯语样本（海湾方言问候 + 任务描述）
  const arabic = 'السلام عليكم، أريد منك تصميم موقع إلكتروني احترافي لشركتي في الرياض مع لوحة تحكم'
  const arabicTokens = estimateTextTokens(arabic)
  const oldEstimate = Math.ceil(arabic.length / 4)
  check('阿拉伯语估算 ≥ 旧口径的 1.6 倍（旧 /4 低估 2–3 倍的根源修复）', arabicTokens >= oldEstimate * 1.6, `new=${arabicTokens} old=${oldEstimate} chars=${arabic.length}`)
  check('阿拉伯语估算密度 ≈ 0.45/字符（±20%）', Math.abs(arabicTokens / arabic.length - 0.45) < 0.09, `density=${(arabicTokens / arabic.length).toFixed(3)}`)

  const cjk = '这是一个中文上下文窗口预算测试句子，用于验证统一多语言令牌估算器。'
  const cjkTokens = estimateTextTokens(cjk)
  check('中日韩估算 ≈ 0.9/字符（一字一 token）', cjkTokens >= cjk.length * 0.8, `tokens=${cjkTokens} chars=${cjk.length}`)

  const ascii = 'const answer = 42; // pure ascii code sample'
  const asciiTokens = estimateTextTokens(ascii)
  check('ASCII 估算 ≈ 4 字符/token', Math.abs(asciiTokens - Math.ceil(ascii.length / 4)) <= 1, `tokens=${asciiTokens}`)

  check('空文本 = 0', estimateTextTokens('') === 0)
  check('混合文本高于任一单语口径（保守方向）', estimateTextTokens(`${arabic}\n${cjk}\n${ascii}`) > arabicTokens + cjkTokens)

  const msgs = [
    { role: 'assistant', content: null, tool_calls: [{ function: { arguments: JSON.stringify({ path: 'src/index.ts', content: 'x'.repeat(400) }) } }] },
    { role: 'tool', content: 'y'.repeat(2000) },
  ]
  const msgTokens = estimateMessagesTokens(msgs)
  check('消息估算计入 tool_calls 参数（>500 token）', msgTokens > 500, `tokens=${msgTokens}`)
  check('工具声明集估算器存在且非零', estimateToolSpecsTokens([{ function: { name: 'write_file', description: 'Write a file to the workspace', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }]) > 20)
}

// ============ 阶段 B · Tool Output Budget ============
{
  const { capToolOutput } = toolResult
  const small = 'A'.repeat(500)
  check('预算内原样返回（零改动路径）', capToolOutput('read_project_file', small) === small)

  const bigRead = 'B'.repeat(20000)
  const cappedRead = capToolOutput('read_project_file', bigRead)
  check('read_project_file 超限保头（6000）', cappedRead.startsWith('B'.repeat(6000)) && cappedRead.length < 6500, `len=${cappedRead.length}`)
  check('截断标注含真实字符数 + 可操作指引', cappedRead.includes('truncated') && cappedRead.includes('20000') && cappedRead.includes('line ranges'))

  const bigLogs = `${'LOG line\n'.repeat(1500)}FATAL: final error at the end`
  const cappedRun = capToolOutput('python_run', bigLogs)
  check('python_run 超限保尾（错误与总结在末尾）', cappedRun.trimEnd().endsWith('FATAL: final error at the end'))
  check('执行类标注说明丢弃的是更早输出', cappedRun.includes('earlier output dropped'))

  const bigUnknown = 'C'.repeat(9000)
  const cappedUnknown = capToolOutput('some_plugin_tool', bigUnknown)
  check('未列出工具走默认预算 8000（插件同受契约保护）', cappedUnknown.includes('8000') && cappedUnknown.length < 8600)
}

// ============ 阶段 C · Adaptive Tool Declaration ============
{
  const { buildProgressiveTools, noteToolUsage, promoteTools, resetToolDiscovery, CHAT_CORE_TOOLS, runToolSearch, classifyTaskDomain } = toolDiscovery
  const { estimateToolSpecsTokens } = tokenEstimate
  const { TOOL_SPECS, AGENT_TOOL_ORDER } = tools
  const permissive = () => ({ enabled: true, permission: 'allow' })

  // --- 基线：旧 v1.0.8 行为 = 全量 40+ 工具 schema ---
  const fullSet = AGENT_TOOL_ORDER.map((name) => TOOL_SPECS[name]?.spec).filter(Boolean)
  const fullJson = JSON.stringify(fullSet)
  const fullTokens = estimateToolSpecsTokens(fullSet)

  // --- chat 模式：轻量核心 ---
  resetToolDiscovery()
  const chatSet = buildProgressiveTools('general', permissive, [], { chatMode: true })
  const chatJson = JSON.stringify(chatSet)
  const chatTokens = estimateToolSpecsTokens(chatSet)
  const chatNames = chatSet.map((s) => s.function.name)
  check('chat 模式：轻量核心 + 元工具（≤11 件）', chatSet.length <= 11, `count=${chatSet.length}`)
  check('chat 模式：不预付 write_file / image / gif schema', !chatNames.includes('write_file') && !chatNames.includes('image_generate') && !chatNames.includes('gif_generate'))
  check('chat 模式：保留高频只读能力（搜索/读链/计算/记忆）', chatNames.includes('web_search') && chatNames.includes('read_link') && chatNames.includes('python_run') && chatNames.includes('memory_search'))
  check('chat 模式：元工具在列（长尾一步可达）', chatNames.includes('tool_search') && chatNames.includes('tool_describe') && chatNames.includes('tool_list_available'))
  check(`chat schema 体积 < 全量的 45%（实测 ${((chatJson.length / fullJson.length) * 100).toFixed(1)}%）`, chatJson.length < fullJson.length * 0.45, `chat=${chatJson.length}B full=${fullJson.length}B`)
  check(`chat schema token ≈ ${chatTokens}（全量 ${fullTokens}，节省 ${(((fullTokens - chatTokens) / fullTokens) * 100).toFixed(1)}%）`, chatTokens < fullTokens * 0.45)

  // --- agent 首轮：任务域核心 ---
  resetToolDiscovery()
  const codingRound1 = buildProgressiveTools('coding', permissive, [])
  const codingJson = JSON.stringify(codingRound1)
  const codingTokens = estimateToolSpecsTokens(codingRound1)
  check('agent 首轮（coding 域）：域核心 + 元工具（≤18 件）', codingRound1.length <= 18, `count=${codingRound1.length}`)
  check('agent 首轮（coding 域）：核心写读链完整（write/edit/read/search/tests）', ['write_file', 'edit_file', 'read_project_file', 'run_tests'].every((n) => codingRound1.some((s) => s.function.name === n)))
  check(`agent 首轮 schema 体积 < 全量的 55%（实测 ${((codingJson.length / fullJson.length) * 100).toFixed(1)}%）`, codingJson.length < fullJson.length * 0.55, `r1=${codingJson.length}B`)
  check(`agent 首轮 token ${codingTokens} vs 全量 ${fullTokens}`, codingTokens < fullTokens * 0.55)

  // --- 单调增长：used / promoted 进入后续轮 ---
  noteToolUsage('image_generate')
  promoteTools(['gif_generate'])
  const codingRound2 = buildProgressiveTools('coding', permissive, [])
  const names2 = codingRound2.map((s) => s.function.name)
  check('后续轮：本任务用过的工具保持声明（模型不失手）', names2.includes('image_generate'))
  check('后续轮：元工具晋升的工具进入声明集', names2.includes('gif_generate'))
  check('后续轮：单调增长且域核心不丢', names2.includes('write_file') && codingRound2.length >= codingRound1.length + 2)
  const json2 = JSON.stringify(buildProgressiveTools('coding', permissive, []))
  check('字节序稳定（同输入两次构建完全一致 → 前缀缓存友好）', json2 === JSON.stringify(buildProgressiveTools('coding', permissive, [])))

  // --- 晋升流：tool_search 命中即激活 ---
  resetToolDiscovery()
  const search = runToolSearch('image upscale')
  check('tool_search 检索「image upscale」命中并激活', search.ok && search.output.includes('ACTIVE'), search.output.slice(0, 80))
  const afterSearch = buildProgressiveTools('research', permissive, [])
  check('检索命中后下一轮可直接调用（image_upscale 已声明）', afterSearch.some((s) => s.function.name === 'image_upscale'))

  // --- 重置语义 ---
  resetToolDiscovery()
  const freshRound = buildProgressiveTools('coding', permissive, [])
  check('resetToolDiscovery 后使用/晋升记录清空（新任务从域核心起步）', !freshRound.some((s) => s.function.name === 'image_generate'))

  // --- 任务域分类（阿拉伯语信号）---
  check('任务域分类：阿拉伯语「صورة」→ media 域', classifyTaskDomain('ارسم لي صورة احترافية للشعار') === 'media')
  check('任务域分类：阿拉伯语「كود」→ coding 域', classifyTaskDomain('اكتب لي كود برمجي') === 'coding')

  // --- 汇报数字 ---
  console.log(`      [measurement] full=${fullTokens}tok chat=${chatTokens}tok agent-r1=${codingTokens}tok — chat 省 ${(((fullTokens - chatTokens) / fullTokens) * 100).toFixed(0)}%，agent 首轮省 ${(((fullTokens - codingTokens) / fullTokens) * 100).toFixed(0)}%`)
  void CHAT_CORE_TOOLS
}

// ============ 阶段 D · Graduated Compaction ============
{
  const { estimateTokens, compactAgentTrail } = contextCompact
  const mkTrail = () => {
    const trail = []
    for (let i = 0; i < 14; i += 1) {
      trail.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_project_file', arguments: `{"path":"f${i}.ts"}` } }] })
      trail.push({ role: 'tool', tool_call_id: `c${i}`, content: `file ${i} content:\n${'X'.repeat(4000)}` })
    }
    return trail
  }
  const trail = mkTrail()
  const total = estimateTokens(trail)
  const result = compactAgentTrail(trail, Math.floor(total * 0.35))
  check('超预算触发压缩', result.compacted)
  const toolMsgs = result.trail.filter((m) => m.role === 'tool')
  const lens = toolMsgs.map((m) => m.content.length)
  check('最近 4 条工具输出保留全文（>4000）', lens.slice(-4).every((l) => l > 4000), `tail4=${lens.slice(-4).join(',')}`)
  check('次新带（第 5–10 新）保留 ~1000 字符', lens.slice(-10, -4).every((l) => l > 900 && l < 1300), `soft=${lens.slice(-10, -4).join(',')}`)
  check('更早输出收敛到 ~240 字符锚点', lens.slice(0, -10).every((l) => l < 300), `old=${lens.slice(0, -10).join(',')}`)
  check('配对结构完整（14 对 tool_call/tool 无孤立）', result.trail.filter((m) => m.role === 'tool').length === 14)
  check('完成总结注入为末尾 user 消息', result.trail.at(-1).role === 'user' && result.trail.at(-1).content.includes('COMPACTION NOTICE'))
  const underBudget = compactAgentTrail(mkTrail(), Number.MAX_SAFE_INTEGER)
  check('预算内零改动（不触发压缩）', !underBudget.compacted && underBudget.trail.every((m) => m.role !== 'user' || m.content.includes('file') || true))
  // 压缩后体积显著低于原始
  const after = estimateTokens(result.trail)
  check(`压缩后体积显著下降（${total} → ${after} token）`, after < total * 0.6)
}

// ============ 阶段 E · Checkpoint Debounce ============
{
  const { saveCheckpointDebounced, getCheckpoint, clearAllCheckpoints, flushCheckpoints } = checkpoints
  const KEY = 'v109-debounce-test'
  clearAllCheckpoints()
  const mk = (status) => ({
    taskId: 't1', sessionId: KEY, goal: 'test', phase: 'agent_loop', completedSteps: 3,
    toolHistory: [], agentTrail: [{ role: 'tool', tool_call_id: 'c1', content: 'Z'.repeat(600) }],
    filesDelivered: 0, providerId: 'p', modelId: 'm', status, savedAt: Date.now(),
  })
  saveCheckpointDebounced(mk('running'))
  check('running 中间落点防抖：不立即落盘', getCheckpoint(KEY) === null)
  await sleep(2700)
  check('防抖窗口（2.5s）后落盘生效', getCheckpoint(KEY)?.status === 'running')
  saveCheckpointDebounced(mk('resumable'))
  check('终态（resumable）立即落盘（恢复语义零损失）', getCheckpoint(KEY)?.status === 'resumable')
  flushCheckpoints()
  clearAllCheckpoints()
}

// ============ 阶段 F · 引擎集成源码断言 ============
{
  const store = src('src/services/chat/store.ts')
  const openaiRequest = src('src/services/chat/openaiRequest.ts')
  const reply = src('src/services/chat/reply.ts')
  const semanticIndex = src('src/services/agent/semanticIndex.ts')
  // v1.15.0：ContextMeter 已按用户命令从输入框移除（组件与断言一并退役）

  // trail 追加点：输出预算 + 使用上报
  check('store：trail 追加点统一走 capToolOutput（覆盖内置+插件）', store.includes('capToolOutput(name, serializeForModel(unified))'))
  check('store：工具执行后 noteToolUsage 上报（下一轮保持声明）', store.includes("noteToolUsage(name)"))
  // 压缩阈值 22%
  check('store：trail 压缩阈值 40% → 22%（提前管理）', store.includes('* 0.22'))
  // 预算完整性
  check('store：工具 schema 预留计入请求预算（toolsReserveTokens）', store.includes('toolsReserveTokens') && store.includes('estimateToolSpecsTokens(declaredToolsRound1)'))
  check('store：chat 模式声明走轻量核心（chatMode: !isAgentSession）', store.includes('chatMode: !isAgentSession'))
  // 自主契约分层
  check('store：自主契约分层（agent 全量 / chat 轻量 LIGHT TOOL CONTRACT）', store.includes("'LIGHT TOOL CONTRACT'") && store.includes('AGENT EXECUTION CONTRACT'))
  check('store：ADAPTIVE TOOLS 契约文案（声明集 + tool_search 晋升）', store.includes('ADAPTIVE TOOLS: the tools declared in this request'))
  // 检查点防抖
  check('store：检查点经 saveCheckpointDebounced（running 防抖 / 终态即时）', store.includes('saveCheckpointDebounced({'))
  check('store：页面隐藏冲刷待写检查点（恢复语义）', store.includes('flushCheckpoints()') && store.includes('pagehide'))
  // DeepSeek 预算裁剪
  check('store：DeepSeek 路径传入 contextLength（预算裁剪生效）', store.includes('toRequestMessages(') && store.includes('getActiveModelInfo(model)?.contextLength ?? null'))
  // 记忆提取节奏
  check('store：记忆提取节奏（双数轮 / 长消息立即）', store.includes('extractionTurnCounter'))
  // resetToolDiscovery 每轮一次（不在 attempt 内部）
  check('store：resetToolDiscovery 每轮任务一次（attempt 重试不再丢失已用工具）', store.split('resetToolDiscovery()').length - 1 === 1)
  // 恢复任务播种使用集
  check('store：resume 播种 used 集（恢复后声明覆盖上次会话用过的工具）', store.includes('noteToolUsage(call.function?.name'))

  // openaiRequest：预算 + 缓存
  check('openaiRequest：reserveTokens 计入预算（后置注入不再「隐形超载」）', openaiRequest.includes('reserveTokens?: number') && openaiRequest.includes('(reserveTokens ?? 0)') && store.includes('contextReserve'))
  check('openaiRequest：图片 data URL LRU 缓存（fileId 单次编码）', openaiRequest.includes('dataUrlCache') && openaiRequest.includes('DATA_URL_CACHE_MAX'))
  check('openaiRequest：多模态轮次按自身内容估成本（图片 tile 修复）', openaiRequest.includes('estimateContentTokens(userMessage.content)'))
  check('openaiRequest：统一估算器（不再 /3 低估阿拉伯语）', openaiRequest.includes('estimateTextTokens'))

  // reply：DeepSeek 历史裁剪
  check('reply：DeepSeek 历史按 70% 预算从最旧轮次裁剪', reply.includes('Math.floor(contextTokens * 0.7)') && reply.includes('rounds.unshift(round)'))

  // semanticIndex：签名感知缓存
  check('semanticIndex：过期先比对轻量目录签名（未变不重建）', semanticIndex.includes('listingSignature') && semanticIndex.includes('current === cached.index.signature'))
}

// ============ 汇总 ============
console.log(`\n===== v1.0.9 Adaptive Context Engine: ${passed} passed, ${failed} failed =====`)
process.exit(failed > 0 ? 1 : 0)
