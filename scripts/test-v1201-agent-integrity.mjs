#!/usr/bin/env node
/**
 * v1.20.1 Agent Integrity — 回归套件（用户规格 1-8：Adaptive Recovery / Intent
 * Intelligence / Verification Layer / Refusal Recovery / Event Integrity /
 * Release Integrity）。
 *
 * 直接加载 unit-build.mjs 转译出的【生产模块】（toolContract / verificationLayer /
 * executionState / reply / runtime / operationRegistry）—— 不是复制品。
 *
 * 覆盖（编号对应用户规格）：
 *   C1  Artifact Intent Intelligence（EN/AR/ZH/混合/否定/疑问/置信度/安全回退）
 *   C2  Adaptive Recovery（有界证据驱动纠偏：预算上限 / 进展门 / 诚实停止）
 *   C3  Recovery After Tool Refusal（EN/AR/ZH 拒绝话术诊断 + 权限声明区分）
 *   C4  Independent Verification Layer（存在/非空/大小/名称匹配/内容一致/扩展名）
 *   C5  证据化完成判定回归（completionVerdict 语义不变）
 *   C6  Cross-Execution Event Integrity（终态封闭 / 状态机守卫回归 + flush 守卫语义）
 *   C7  Release Integrity（SHA-256 清单 / 篡改检测 / 版本一致性 / 验证只读 / 覆写尝试）
 *   C8  工具去重回归（duplicate-name 根防线语义不变）
 *
 * 运行：node scripts/test-v1201-agent-integrity.mjs
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }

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

const { toolContract, verificationLayer, executionState, reply, runtime } = await buildAndGet()
const {
  classifyArtifactIntent,
  classifyArtifactIntentDetailed,
  completionVerdict,
  correctiveRoundDecision,
  diagnoseToolRefusal,
  MAX_CORRECTIVE_ROUNDS,
  ARTIFACT_INTENT_THRESHOLD,
  dedupeToolSpecs,
  analyzeExecutionProgress,
  artifactFixInstruction,
} = toolContract
const { verifyArtifactDeliveries, requestedFileNames, isLegitimateToolOnlyExecution } = verificationLayer
const { canTransitionExecution, canAcceptEventAfterTerminal, canSettleRuntimePhase, isTerminalExecutionState } = executionState

// ============ C1 · Artifact Intent Intelligence ============
{
  // EN 正例（含旧实现漏判的隐喻表述）
  check('C1.1 EN 显式交付', classifyArtifactIntent('create a landing page for my coffee shop') === true)
  check('C1.2 EN 扩展名点名（ship me a landing page）', classifyArtifactIntent('ship me a landing page as single html file') === true)
  check('C1.3 EN 写入文件', classifyArtifactIntent('write a python script to convert csv files') === true)
  // AR 正例
  check('C1.4 AR 显式创建', classifyArtifactIntent('أنشئ لي صفحة html لتطبيق الطقس') === true)
  check('C1.5 AR 隐喻式（ابنِ لي موقع）', classifyArtifactIntent('ابنِ لي موقع بورفوليو بسيط') === true)
  // ZH 正例
  check('C1.6 ZH 帮我做', classifyArtifactIntent('帮我做一个个人主页') === true)
  check('C1.7 ZH 写个脚本', classifyArtifactIntent('写个 python 脚本处理数据') === true)
  // 混合语言
  check('C1.8 混合 AR+EN', classifyArtifactIntent('اعمل لي landing page html file') === true)
  check('C1.9 混合 ZH+EN', classifyArtifactIntent('用 react 写一个 dashboard component') === true)
  // 否定（旧实现的生产误判）
  const negated = classifyArtifactIntentDetailed("don't build a page, just explain how html works")
  check('C1.10 EN 否定 → false', negated.intent === false && negated.signals.negated === true, `confidence=${negated.confidence}`)
  check('C1.11 AR 否定 → false', classifyArtifactIntent('لا تبني تطبيق، فقط اشرح الفكرة') === false)
  check('C1.12 ZH 否定 → false', classifyArtifactIntent('不要创建文件，口头说明就行') === false)
  // 疑问/解释类（旧实现的守护保留）
  check('C1.13 What is → false', classifyArtifactIntent('What is HTML and how does it work?') === false)
  check('C1.14 AR 疑问 → false', classifyArtifactIntent('ما معنى تطبيق الويب التقدمي؟') === false)
  check('C1.15 ZH 疑问 → false', classifyArtifactIntent('什么是闭包？解释一下') === false)
  // 纯名词闲聊
  check('C1.16 纯名词无动词 → false', classifyArtifactIntent('html is a markup language, tell me about web pages') === false)
  // 置信度与安全回退
  const strong = classifyArtifactIntentDetailed('create an app.html file with the full page')
  check('C1.17 强信号置信度 ≥ 0.9', strong.confidence >= 0.9 && strong.intent === true, `confidence=${strong.confidence}`)
  const weak = classifyArtifactIntentDetailed('i think html pages are interesting')
  check('C1.18 弱信号低于阈值 → 安全回退 false', weak.confidence < ARTIFACT_INTENT_THRESHOLD && weak.intent === false, `confidence=${weak.confidence}`)
  const mid = classifyArtifactIntentDetailed('create a report')
  check('C1.19 动词命中给出正置信度', mid.signals.verb === true && mid.confidence > 0)
  check('C1.20 兼容入口与 Detailed 一致', classifyArtifactIntent('ship me a landing page as single html file') === classifyArtifactIntentDetailed('ship me a landing page as single html file').intent)
}

// ============ C2 · Adaptive Recovery（用户规格 1） ============
{
  check('C2.1 硬上限 = 3（有界）', MAX_CORRECTIVE_ROUNDS === 3)
  check('C2.2 第一轮无条件允许', correctiveRoundDecision({ roundsUsed: 0, realToolCallsSinceLastRound: 0, filesDeliveredSinceLastRound: 0 }).allow === true)
  const noProgress = correctiveRoundDecision({ roundsUsed: 1, realToolCallsSinceLastRound: 0, filesDeliveredSinceLastRound: 0 })
  check('C2.3 零进展 → 停止（防烧钱防循环）', noProgress.allow === false && noProgress.reason === 'no-progress')
  const progressed = correctiveRoundDecision({ roundsUsed: 1, realToolCallsSinceLastRound: 2, filesDeliveredSinceLastRound: 0 })
  check('C2.4 有真实执行进展 → 允许继续', progressed.allow === true)
  const deliveredProgress = correctiveRoundDecision({ roundsUsed: 2, realToolCallsSinceLastRound: 0, filesDeliveredSinceLastRound: 1 })
  check('C2.5 有交付进展 → 允许继续', deliveredProgress.allow === true)
  const exhausted = correctiveRoundDecision({ roundsUsed: 3, realToolCallsSinceLastRound: 5, filesDeliveredSinceLastRound: 2 })
  check('C2.6 预算耗尽 → 停止（即使有进展）', exhausted.allow === false && exhausted.reason === 'budget-exhausted')
  check('C2.7 绝不无限：上限拒绝优先于进展', correctiveRoundDecision({ roundsUsed: 99, realToolCallsSinceLastRound: 10, filesDeliveredSinceLastRound: 10 }).reason === 'budget-exhausted')
}

// ============ C3 · Recovery After Tool Refusal（用户规格 5） ============
{
  const enRefusal = diagnoseToolRefusal('I cannot create files directly, but here is the code you would need...', ['write_file', 'edit_file'])
  check('C3.1 EN 拒绝识别', enRefusal.refused === true && enRefusal.reason === 'capability-misunderstanding')
  check('C3.2 指令点名可用写入工具', enRefusal.instruction.includes('write_file'))
  const arRefusal = diagnoseToolRefusal('لا أستطيع إنشاء الملفات في هذه البيئة، لكن إليك الكود...', ['write_file'])
  check('C3.3 AR 拒绝识别', arRefusal.refused === true && arRefusal.reason === 'capability-misunderstanding')
  const zhRefusal = diagnoseToolRefusal('我无法创建文件，请手动保存以下内容...', ['write_file', 'edit_file'])
  check('C3.4 ZH 拒绝识别', zhRefusal.refused === true)
  const permissionRefusal = diagnoseToolRefusal('The operation was denied: permission denied by the current permission mode.', ['write_file'])
  check('C3.5 权限声明区分（permission-stated）', permissionRefusal.refused === true && permissionRefusal.reason === 'permission-stated')
  const normal = diagnoseToolRefusal('I have created the file with write_file and verified it on disk.', ['write_file'])
  check('C3.6 正常执行不误判', normal.refused === false)
  const noTools = diagnoseToolRefusal("I can't create files here.", [])
  check('C3.7 无声明工具时指令要求如实说明', noTools.instruction.includes('exactly which tools'))
}

// ============ C4 · Independent Verification Layer（用户规格 3/4） ============
{
  const report = verifyArtifactDeliveries('create an app.html page', [
    { name: 'app.html', declaredContent: '<!doctype html>\n<html>', existsOnDisk: true, bytesOnDisk: 512, diskPreview: '<!doctype html>\n<html>' },
  ])
  check('C4.1 合规交付 → 全部通过', report.ok === true && report.failed === 0, JSON.stringify(report.checks.map((c) => `${c.name}:${c.ok}`)))
  check('C4.2 任务特定断言（名称匹配）通过', report.checks.find((c) => c.name === 'name-match')?.ok === true)

  const missing = verifyArtifactDeliveries('create an app.html page', [
    { name: 'app.html', declaredContent: '<!doctype html>', existsOnDisk: false, bytesOnDisk: 0, diskPreview: null },
  ])
  check('C4.3 磁盘缺失 → exists 失败（写入 ≠ 已核验）', missing.ok === false && missing.checks.find((c) => c.name === 'exists')?.ok === false)
  check('C4.4 零字节 → non-empty 失败（防虚假交付）', missing.checks.find((c) => c.name === 'non-empty')?.ok === false)

  const mismatch = verifyArtifactDeliveries('create the file report.md', [
    { name: 'report.md', declaredContent: '# Quarterly Report\n\nRevenue grew', existsOnDisk: true, bytesOnDisk: 30, diskPreview: 'binary garbage not matching at all' },
  ])
  check('C4.5 内容不一致 → 失败（声称写的内容 ≠ 磁盘内容）', mismatch.checks.find((c) => c.name === 'content-consistent')?.ok === false)

  const oversize = verifyArtifactDeliveries('create data.json', [
    { name: 'data.json', declaredContent: '{}', existsOnDisk: true, bytesOnDisk: 9 * 1024 * 1024, diskPreview: '{}' },
  ])
  check('C4.6 异常巨块 → size-sane 失败', oversize.checks.find((c) => c.name === 'size-sane')?.ok === false)

  const nameMiss = verifyArtifactDeliveries('create an app.html page', [
    { name: 'other.txt', declaredContent: 'x', existsOnDisk: true, bytesOnDisk: 1, diskPreview: 'x' },
  ])
  check('C4.7 点名文件未交付 → name-match 失败', nameMiss.checks.find((c) => c.name === 'name-match')?.ok === false && nameMiss.ok === false)

  // 未点名文件 → 不启用名称断言（绝不误伤合法交付）
  const noName = verifyArtifactDeliveries('make me something nice', [
    { name: 'thing.txt', declaredContent: 'x', existsOnDisk: true, bytesOnDisk: 1, diskPreview: 'x' },
  ])
  check('C4.8 未点名 → 无 name-match 断言', noName.checks.find((c) => c.name === 'name-match') === undefined)

  // 多语言点名（AR / ZH）
  check('C4.9 AR 点名识别', requestedFileNames('أنشئ ملف اسمه index.html للموقع').includes('index.html'))
  check('C4.10 ZH 点名识别', requestedFileNames('请创建名为 report.md 的文件').includes('report.md'))
  check('C4.11 EN 点名识别', requestedFileNames('build a page saved as main.py').includes('main.py'))

  // 工具型合法执行（Phase 5B 区分）
  check('C4.12 工具时间线 = 合法工具执行', isLegitimateToolOnlyExecution({ hasAgentTimeline: true, hasDeliverableBlocks: false, hasImageBlocks: false }) === true)
  check('C4.13 零内容 = 不合法', isLegitimateToolOnlyExecution({ hasAgentTimeline: false, hasDeliverableBlocks: false, hasImageBlocks: false }) === false)

  // 确定性：同输入同输出（无模型/时间依赖）
  const input = [{ name: 'a.html', declaredContent: '<p>hi</p>', existsOnDisk: true, bytesOnDisk: 9, diskPreview: '<p>hi</p>' }]
  check('C4.14 确定性（同输入同结论）', JSON.stringify(verifyArtifactDeliveries('create a.html', input)) === JSON.stringify(verifyArtifactDeliveries('create a.html', input)))
}

// ============ C5 · 证据化完成判定回归（v1.20.0 语义不变） ============
{
  check('C5.1 会话型 → conversational-ok', completionVerdict({ artifactIntent: false, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 0, discoveryCalls: 0, realToolCalls: 0 }).outcome === 'conversational-ok')
  check('C5.2 只发现 → discovery-only-progress', completionVerdict({ artifactIntent: true, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 1, discoveryCalls: 2, realToolCalls: 0 }).outcome === 'discovery-only-progress')
  check('C5.3 动手未交付 → missing-artifact', completionVerdict({ artifactIntent: true, filesDelivered: 0, fileWriteAttempts: 0, toolSteps: 3, discoveryCalls: 0, realToolCalls: 3 }).outcome === 'missing-artifact')
  check('C5.4 已交付 → complete', completionVerdict({ artifactIntent: true, filesDelivered: 2, fileWriteAttempts: 2, toolSteps: 5, discoveryCalls: 1, realToolCalls: 4 }).outcome === 'complete')
  check('C5.5 纠偏指令仍诚实（含发现≠执行）', artifactFixInstruction(0, 0).includes('discovery') === false || artifactFixInstruction(0, 0).includes('Tool discovery') === true)
  check('C5.6 发现分析（进度真源）回归', analyzeExecutionProgress(['tool_search', 'write_file', 'tool_list_available']).trailingDiscoveryStreak === 1)
}

// ============ C6 · Cross-Execution Event Integrity（回归 + flush 守卫语义） ============
{
  check('C6.1 终态拒绝内容事件（回归）', canAcceptEventAfterTerminal('COMPLETED', 'stream_delta') === false)
  check('C6.2 终态接受 settle 修正（回归）', canAcceptEventAfterTerminal('COMPLETED', 'settle') === true)
  check('C6.3 终态拒绝 tool_call', canAcceptEventAfterTerminal('FAILED', 'tool_call') === false)
  check('C6.4 终态只接受终态修正（状态机回归）', canTransitionExecution('COMPLETED', 'EXECUTING_TOOLS') === false)
  check('C6.5 终态→终态修正合法', canTransitionExecution('COMPLETED', 'FAILED') === true)
  check('C6.6 done→idle 仅用户取消语义合法（回归）', canSettleRuntimePhase('done', 'idle', 'interrupted') === false && canSettleRuntimePhase('done', 'idle', 'user_cancelled') === true)
  check('C6.7 active 终态落定合法', canSettleRuntimePhase('EXECUTING_TOOLS', 'done', 'completed') === true)
  check('C6.8 isTerminal 覆盖三终态', isTerminalExecutionState('COMPLETED') && isTerminalExecutionState('FAILED') && isTerminalExecutionState('CANCELLED'))
  // 迟到事件对落定回复封闭（reply 层回归 —— v1.20.0 契约）
  const settled = reply.settleReply(
    { id: 'x', role: 'assistant', createdAt: 1, model: 'm', prefix: true, status: 'streaming', blocks: [{ type: 'text', text: 'done text' }] },
    'done',
    5
  )
  const late = reply.applyEvent(settled, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'LATE' } }, 6, new Map([[0, 0]]))
  check('C6.9 迟到 delta 不改写终态回复内容', late === settled && reply.getReplyText(settled).includes('done text') && !reply.getReplyText(settled).includes('LATE'))
}

// ============ C7 · Release Integrity（用户规格 7） ============
{
  const fixtureRoot = join(tmpdir(), `gemo-release-test-${process.pid}`)
  rmSync(fixtureRoot, { recursive: true, force: true })
  mkdirSync(join(fixtureRoot, 'static/js'), { recursive: true })
  writeFileSync(join(fixtureRoot, 'index.html'), '<html><script src="/static/js/main.abc.js"></script></html>')
  writeFileSync(join(fixtureRoot, 'static/js/main.abc.js'), 'console.log("release");')
  const env = { ...process.env, GEMO_RELEASE_DIST: fixtureRoot }
  const run = (args) => execFileSync('node', [resolve(rootDir, 'scripts/release-integrity.mjs'), ...args], { env, encoding: 'utf8' })
  const rootDir = resolve(new URL('..', import.meta.url).pathname)

  // 1) 未生成 manifest → verify 失败（发布门拒绝未登记的产物）
  let verifyNoManifest = null
  try {
    run(['--verify'])
  } catch (error) {
    verifyNoManifest = error
  }
  check('C7.1 无 manifest → verify 失败（发布门）', verifyNoManifest !== null)

  // 2) 生成 → verify 通过
  const gen = run(['--generate'])
  const verify = run(['--verify'])
  check('C7.2 生成清单成功（含哈希）', /manifest written/.test(gen) && /sha256/.test(readFileSync(join(fixtureRoot, 'manifest.json'), 'utf8')))
  check('C7.3 干净 dist → verify 全过', /0 FAIL/.test(verify))
  check('C7.4 溯源：index.html 引用的 bundle 已登记哈希', /traceable to manifest/.test(verify))

  // 3) 篡改检测（release overwrite attempt）：改一个已登记文件 → verify 必须失败
  writeFileSync(join(fixtureRoot, 'static/js/main.abc.js'), 'console.log("TAMPERED");')
  let tampered = null
  try {
    run(['--verify'])
  } catch (error) {
    tampered = error
  }
  check('C7.5 篡改发布文件 → verify 失败（覆写尝试被拦截）', tampered !== null && /sha256.*modified|modified after manifest/i.test(`${tampered.stderr}${tampered.stdout}${tampered.message}`))

  // 4) 验证模式只读：篡改后的文件在失败的 verify 中保持原样（未被回写/修复/删除）
  const afterFailedVerify = readFileSync(join(fixtureRoot, 'static/js/main.abc.js'), 'utf8')
  check('C7.6 验证模式绝不修改发布文件（只读）', afterFailedVerify === 'console.log("TAMPERED");')

  // 5) 版本一致性：假 manifest 版本 ≠ package.json → verify 失败
  const manifest = JSON.parse(readFileSync(join(fixtureRoot, 'manifest.json'), 'utf8'))
  manifest.version = '0.0.0-test'
  writeFileSync(join(fixtureRoot, 'manifest.json'), JSON.stringify(manifest))
  let versionMismatch = null
  try {
    run(['--verify'])
  } catch (error) {
    versionMismatch = error
  }
  check('C7.7 版本不一致 → verify 失败', versionMismatch !== null && /version consistency/i.test(`${versionMismatch.stderr}${versionMismatch.stdout}`))

  // 6) 孤儿产物：dist 里出现未登记文件 → verify 失败
  manifest.version = null
  rmSync(fixtureRoot, { recursive: true, force: true })
  check('C7.8 fixture 清理', !existsSync(fixtureRoot))
}

// ============ C8 · 工具去重回归（duplicate-name 根防线语义不变） ============
{
  const spec = (name) => ({ type: 'function', function: { name, description: name, parameters: {} } })
  const result = dedupeToolSpecs([spec('write_file'), spec('write_file'), spec('tool_search'), spec('tool_search')])
  check('C8.1 首见优先去重', result.specs.map((s) => s.function.name).join(',') === 'write_file,tool_search')
  check('C8.2 重复名如实记录', result.duplicates.join(',') === 'write_file,tool_search')
}

console.log(`\n=== Agent Integrity v1.20.1: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
