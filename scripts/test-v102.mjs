#!/usr/bin/env node
/**
 * Gemo v1.0.2 — 模式锁定 / 计划语义 / 时间线修复 分阶段单元测试（Node）：
 *
 * 阶段 1 · 引擎路由矩阵（engineRouting，运行时）：
 *   - Chat 会话永远是 chat（含强任务措辞 / 附件 / 长文本 —— 绝不自动切 Agent）
 *   - Agent 会话永远是 agent
 *   - 旧 'auto' 数据按 chat 处理（不猜意图）
 *   - 手打 @agent / @tools / @3d = 用户显式动作 → 该轮 agent（chat 会话不被改写）
 *   - @plan 不再触发智能体（计划是管线修饰，不是引擎开关）
 *
 * 阶段 2 · 计划语义（源码级）：
 *   - 所有计划一律待批准（无自动 approve）
 *   - planWanted 只由 request.plan 决定（Agent 会话不再隐式规划）
 *
 * 阶段 3 · 时间线修复（源码级）：
 *   - 退化轮（无工具执行）不再独立成 Round
 *   - Round 元信息可读化（tools/stages/time 本地化）
 *   - 循环检测的 Error Recovery 阶段收尾落定（不再永远 active）
 *   - finally 安全网：任何残留 active 阶段按回复状态收尾
 *   - 运行中的行是流动动画（不是静态蓝）
 *   - Round 头箭头有底色圆（轨道线不再穿人）
 *   - 顶层条目之间有呼吸间距
 *
 * 运行：node scripts/test-v102.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet, outDir } from './unit-build.mjs'
import { writeFile, mkdir } from 'node:fs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

// engineRouting 不在 unit-build 的默认清单里 —— 单独补编译进同一目录
import { build } from './unit-build.mjs'
await build()
import { execFileSync } from 'node:child_process'
execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['tsc', '--ignoreConfig', 'src/services/chat/engineRouting.ts', '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck'],
  { cwd: root, stdio: 'pipe' }
)
const { resolveEngineForTurn } = await import(`file://${resolve(outDir, 'engineRouting.js')}`)

const src = (path) => readFileSync(resolve(root, path), 'utf8')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ============ 阶段 1 · 引擎路由矩阵（运行时） ============
{
  const hints = { files: 1, deepResearch: false, projectPicked: true }
  const cases = [
    // [名称, sessionMode, override, text, 期望]
    ['Chat 会话 + 强任务措辞（阿语“帮我做个文件”）→ 仍是 chat', 'chat', 'auto', 'ممكن اعمل لي ملف لي كارد ترحيب مثل هذه', 'chat'],
    ['Chat 会话 + 英文 build 指令 → 仍是 chat', 'chat', 'auto', 'build me a website with a dashboard and a game', 'chat'],
    ['Chat 会话 + 附件 + 长文本 → 仍是 chat', 'chat', 'auto', 'x'.repeat(500), 'chat'],
    ['Chat 会话 + 旧 auto 数据 → 按 chat 处理', 'auto', 'auto', 'refactor this project and deploy it', 'chat'],
    ['Agent 会话 + 纯问候 → 仍是 agent', 'agent', 'auto', 'hi', 'agent'],
    ['Agent 会话 + 任意文本 → agent', 'agent', 'auto', 'ما هذا؟', 'agent'],
    ['手打 @agent（用户显式动作）→ 该轮 agent', 'chat', 'agent', '@agent make a file', 'agent'],
    ['手打 @tools → 该轮 agent', 'chat', 'auto', '@tools run this', 'agent'],
    ['手打 @3d → 该轮 agent', 'chat', 'auto', '@3d a chair', 'agent'],
    ['手打 @plan → 不触发智能体（计划不是引擎开关）', 'chat', 'auto', '@plan write a report', 'chat'],
    ['手打 @plan（Agent 会话）→ agent（会话锁定优先）', 'agent', 'auto', '@plan write a report', 'agent'],
    ['一次性 @agent 覆盖后（override 已消耗）→ 回到 chat', 'chat', 'auto', '继续这个任务，做完它', 'chat'],
  ]
  for (const [name, mode, override, text, expected] of cases) {
    const got = resolveEngineForTurn(mode, override, text, hints)
    check(name, got === expected, `got ${got}, want ${expected}`)
  }
  // 旧 Smart Routing 的意图猜测必须整体消失
  const routing = src('src/services/chat/engineRouting.ts')
  check('Smart Routing 意图打分已整体移除（detectAgentIntent 不存在）', !routing.includes('detectAgentIntent'))
  check('会话 mode 不再被引擎改写（streamReply 无 auto-upgrade）', !src('src/services/chat/store.ts').includes("mode: 'agent' })\n    persist(sessionId)"))
}

// ============ 阶段 2 · 计划语义 ============
{
  const storeSrc = src('src/services/chat/store.ts')
  const draftsSrc = src('src/services/chat/drafts.ts')
  check('计划一律待批准（自动 approve 已删除）', !storeSrc.includes('approvePlan(sessionId, planBlock.id)'))
  check('planWanted 只认显式开关（Agent 不再隐式规划）',
    !storeSrc.includes('isAgentSession && request.question.content.trim().length >= 12'))
  check('Plan 与 Agent 不再互斥（drafts 不再互相清除）',
    !draftsSrc.includes('agent: true, plan: false') && !draftsSrc.includes('plan: true, agent: false'))
  const chatInputSrc = src('src/components/chatInput/ChatInput.tsx')
  check('Plan 按钮不再解锁 Agent 会话（setSessionEngineMode(\'auto\') 调用已移除）',
    !chatInputSrc.includes("setSessionEngineMode(sessionId, 'auto')"))
  check('Agent 按钮关回 chat（不是 auto）', chatInputSrc.includes("setSessionEngineMode(sessionId, next ? 'agent' : 'chat')"))
}

// ============ 阶段 3 · 时间线修复 ============
{
  const cardsSrc = src('src/components/agent/AgentCards.tsx')
  const cssSrc = src('src/components/agent/AgentCards.module.css')
  const storeSrc = src('src/services/chat/store.ts')
  const toolsSrc = src('src/services/agent/tools.ts')
  check('退化轮合并（hasToolExecution 判定 + 不独立成 Round）',
    cardsSrc.includes('const hasToolExecution') && cardsSrc.includes('leadingCarry'))
  check('Round 元信息可读化（stageRoundMeta 本地化键）', cardsSrc.includes("t('stageRoundMeta'"))
  check('活动轮用时实时跳动（1s ticker）', cardsSrc.includes('setInterval(() => setTick'))
  check('循环检测的 Error Recovery 收尾落定（不再永远 active）',
    storeSrc.includes("'loop detected: corrective instruction injected") &&
    /settleStage\(\s*\n?\s*emitStage\(\s*\n?\s*'error_recovery',\s*\n?\s*'loop detected/.test(storeSrc))
  check('finally 安全网：残留 active 阶段一律收尾', storeSrc.includes('阶段收尾安全网'))
  check('交付救援 / 限流耗尽 / 步数预算阶段均收尾',
    storeSrc.includes("'delivery rescue: asking the model to write files via write_file'),\n                  'done'") &&
    storeSrc.includes("'rate limit retries exhausted'),\n            'failed'"))
  check('运行中的行 = 流动动画（stageRowFlow）', cssSrc.includes('@keyframes stageRowFlow'))
  check('流动动画尊重动效关闭（motion-off 回静态浅蓝）',
    cssSrc.includes('body.motion-off) .stageRowRunning') && cssSrc.includes('background-image: none'))
  check('Round 头箭头有底色圆（stageGroupIcon）',
    cardsSrc.includes('stageGroupIcon') && cssSrc.includes('.stageGroupIcon'))
  check('顶层条目呼吸间距（stageStrip gap 6px）', /\.stageStrip \{\s*\n\s*position: relative;[\s\S]*?gap: 6px/.test(cssSrc))
  check('工具细节区行距可辨（stageTools gap 3px）', /\.stageTools \{[\s\S]*?gap: 3px/.test(cssSrc))
  check('计划卡进入时间线（planTl 视觉语言，无卡片重阴影）',
    cssSrc.includes('.planTl') && !cssSrc.includes('.planHead {'))
  check('preview_run 截图失败有防循环指引（不再为截图空转重跑）',
    toolsSrc.includes('do NOT re-run preview_run just to obtain a screenshot'))
  check('i18n：Round 元信息键（EN/ZH）',
    src('src/i18n/en.ts').includes('stageRoundMeta') && src('src/i18n/zh.ts').includes('stageRoundMeta'))
  check('i18n：Agent 提示不再说“与 Plan 互斥”',
    !src('src/i18n/en.ts').includes('mutually exclusive'))
}

console.log(`\n=== v1.0.2 分阶段单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exitCode = 1
}
void buildAndGet
void writeFile
void mkdir
