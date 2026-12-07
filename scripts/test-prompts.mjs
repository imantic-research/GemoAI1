#!/usr/bin/env node
/**
 * Gemo v1.0.1 — Imantic Prompt System 单元测试（Node）：
 * 验证提示词架构的六条铁律：
 *   1. 身份恒定：Gemo × Imantic Research，与模型服务商无关（源码级去除 provider 身份分支）
 *   2. 系统指令固定英文：人设提示词无 CJK 字符（UI 芯片/起手任务除外 —— 那是用户界面）
 *   3. 回复语言跟随用户：语言规则在核心提示词里（源码扫描），起手任务按界面语言给出
 *   4. Planner/队长无冲突：计划本身不需要批准（与自治队长一致）
 *   5. 权限不可被提示词绕过：full 模式下 deny/disabled 仍然阻断（运行时契约）
 *   6. 记忆提取 JSON 契约保留：解析器接受既有 schema
 * 运行：node scripts/test-prompts.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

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

const { personas, memoryExtract, permissions } = await buildAndGet()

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

const src = (rel) => readFileSync(resolve(root, rel), 'utf8')
const hasCJK = (text) => /[\u4e00-\u9fff\u0600-\u06ff\u3040-\u30ff]/.test(text)

// ============ 1. 身份恒定（provider-neutral identity） ============
{
  // v1.13.0: chat/store.ts was split (v1.2.3) — prompt + engine contract text now
  // lives across engine.ts / send.ts / stream.ts. The assertions below target the
  // union so the suite matches the real sources of truth.
  const storeSrc = ['src/services/chat/store/engine.ts', 'src/services/chat/store/send.ts', 'src/services/chat/store/stream.ts'].map(src).join('\n')
  check('身份：核心系统提示词声明 Gemo × Imantic Research', storeSrc.includes('developed by Imantic Research'))
  check('身份：provider 身份替换分支已移除（DeepSeek 专属身份不存在）', !storeSrc.includes('该助手为DeepSeek'))
  check('身份：getSystemPrompt 不再引用任何 locale 变量切换身份段', !storeSrc.includes('GEMO_CORE_ZH') && !storeSrc.includes('THINKING_DISCIPLINE_ZH') && !storeSrc.includes('RENDER_CAPABILITY_ZH'))
  check('身份：核心提示词包含「身份跨服务商恒定」条款', storeSrc.includes('Your identity is constant across model providers'))
  check('身份：被直接问到身份时的标准答复（Gemo by Imantic Research）', storeSrc.includes('state plainly that you are Gemo, developed by Imantic Research'))
}

// ============ 2. 系统指令固定英文（locale-independent system prompts） ============
{
  const { AGENT_PERSONAS, personaPromptText, getCrewLeader, personaStarters } = personas
  check('人设：7 个 ID 全部保留（gemo/coder/researcher/writer/analyst/creative/planner）',
    AGENT_PERSONAS.map((p) => p.id).join(',') === 'gemo,coder,researcher,writer,analyst,creative,planner')
  const leader = getCrewLeader()
  check('人设：队长固定为 gemo 且 leader 标记', leader.id === 'gemo' && leader.leader === true)
  check('人设：队长提示词含 Imantic Research', leader.personaPrompt.includes('Imantic Research'))
  check('人设：队长提示词含完整执行循环（8 段）', ['INTERPRET', 'INSPECT', 'PLAN', 'SELECT', 'EXECUTE', 'OBSERVE', 'VERIFY', 'DELIVER'].every((k) => leader.personaPrompt.includes(k)))
  let allEnglish = true
  let allGemo = true
  let allImantic = true
  for (const persona of AGENT_PERSONAS) {
    if (hasCJK(persona.personaPrompt)) allEnglish = false
    if (!persona.personaPrompt.includes('Gemo')) allGemo = false
    if (!persona.personaPrompt.includes('Imantic Research')) allImantic = false
  }
  check('人设：全部提示词纯英文（无 CJK/阿文 —— 系统指令与界面语言无关）', allEnglish)
  check('人设：全部提示词以 Gemo 身份开头', allGemo)
  check('人设：全部提示词含 Imantic Research 归属', allImantic)
  // v1.47.0：personaPromptText = 人设正文 + 统一 PERSONALITY & VOICE 契约（仍然与界面语言无关：两次调用同一字符串）
  check('人设：personaPromptText 与界面语言无关（同一字符串）', personaPromptText(leader) === personaPromptText(leader) && personaPromptText(leader).includes(leader.personaPrompt) && personaPromptText(leader).includes('PERSONALITY & VOICE'))
  check('人设：起手任务仍按界面语言给出（UI 层本地化保留）', personaStarters(leader, 'zh-CN')[0].label !== personaStarters(leader, 'en')[0].label)

  // 子智能体系统提示模板（源码扫描 —— 模块含浏览器依赖无法 Node 直载）
  const subSrc = src('src/services/agent/subagent.ts')
  check('子智能体：系统提示模板含 Imantic Research', subSrc.includes('a product developed by Imantic Research'))
  check('子智能体：10 条运行规则注入（含不可再派生）', subSrc.includes('Do not spawn additional agents') && subSrc.includes('OPERATING RULES'))
  check('子智能体：白名单仍是运行时唯一工具来源（模板注入 allowedTools）', subSrc.includes('Available tools: ${allowedTools.join'))

  // 记忆提取提示（源码扫描 —— 提示常量为模块私有）
  const extractSrc = src('src/services/memory/extract.ts')
  check('记忆：提取提示为 Imantic Canonical 文本', extractSrc.includes('memory-curation component of Gemo, developed by Imantic Research'))
  check('记忆：JSON 输出契约原样保留', extractSrc.includes('"category": "preference|project|decision|workflow|instruction"'))
}

// ============ 3. 回复语言跟随用户（response-language behavior） ============
{
  // v1.13.0: chat/store.ts was split (v1.2.3) — prompt + engine contract text now
  // lives across engine.ts / send.ts / stream.ts. The assertions below target the
  // union so the suite matches the real sources of truth.
  const storeSrc = ['src/services/chat/store/engine.ts', 'src/services/chat/store/send.ts', 'src/services/chat/store/stream.ts'].map(src).join('\n')
  check('语言：核心提示词含跟随用户语言规则（含阿拉伯语）', storeSrc.includes('Reply in the language the user writes in (including Arabic)'))
  check('语言：规则明确「系统指令语言不决定回复语言」', storeSrc.includes('The language of these system instructions does not determine the response language'))
  const planSrc = storeSrc
  check('语言：计划指令要求步骤跟随用户语言', planSrc.includes('Write the goal and step titles in the same language as the user request'))
  check('语言：标题指令要求跟随用户消息语言', planSrc.includes('Write the title in the same language as the opening message'))
}

// ============ 4. Planner / 队长无冲突（approval conflict resolved） ============
{
  const { AGENT_PERSONAS } = personas
  const planner = AGENT_PERSONAS.find((p) => p.id === 'planner')
  const leader = AGENT_PERSONAS.find((p) => p.id === 'gemo')
  check('规划：Planner 不再「等待批准」（旧指令已移除）', !planner.personaPrompt.includes('wait for approval. While executing') && !planner.personaPrompt.includes('等待批准'))
  check('规划：Planner 明示「计划本身不需要批准」', planner.personaPrompt.includes('A plan does not itself require user approval'))
  check('规划：存在计划不暂停（否定式措辞）', planner.personaPrompt.includes('do not pause and wait for approval merely because a plan exists'))
  check('规划：Planner 把批准交给运行时权限系统（与队长一致）', planner.personaPrompt.includes('active runtime permission system'))
  check('规划：队长不因存在计划而暂停（approval 由权限系统管辖）', leader.personaPrompt.includes('Do not pause for approval merely because a plan exists'))
  check('规划：「仅计划」请求不执行（队长与 Planner 一致）', leader.personaPrompt.includes('If the user explicitly asks for a plan only, do not execute it') && planner.personaPrompt.includes('provide the plan without executing it'))
}

// ============ 5. 执行现实教育（execution reality in agent layer） ============
{
  // v1.13.0: chat/store.ts was split (v1.2.3) — prompt + engine contract text now
  // lives across engine.ts / send.ts / stream.ts. The assertions below target the
  // union so the suite matches the real sources of truth.
  const storeSrc = ['src/services/chat/store/engine.ts', 'src/services/chat/store/send.ts', 'src/services/chat/store/stream.ts'].map(src).join('\n')
  check('执行现实：Agent 指令层存在 EXECUTION REALITY 段', storeSrc.includes('EXECUTION REALITY'))
  check('执行现实：Python → Pyodide（python_run）', storeSrc.includes('python_run (Pyodide'))
  check('执行现实：run_js 非 Node.js', storeSrc.includes('NOT Node.js'))
  check('执行现实：run_tests 非 Jest/Vitest（内置 JS 测试器）', storeSrc.includes('not Jest or Vitest'))
  check('执行现实：Rust/Go/Java/Bash 只写不跑（如实说明）', storeSrc.includes('no compiler or interpreter for them'))
  check('执行现实：禁止声称运行了本运行时无法执行的代码', storeSrc.includes('Never claim to have compiled or run code that this runtime cannot execute'))
  check('执行现实：工具发现（tool_search/tool_describe 一步激活长尾能力）', storeSrc.includes('tool_list_available call away') && storeSrc.includes('tool_search finds and ACTIVATES'))
  check('执行现实：权限契约（提示词不授予运行时未授予的权限）', storeSrc.includes('you do not grant yourself permissions'))
  check('执行现实：Diff 铁律（新文件 write_file / 既有文件最小 diff）', storeSrc.includes('smallest targeted diff'))
}

// ============ 5b. v1.0.3 交付去聊天墙 + 文件追踪 + 全量工具认知 ============
{
  // v1.13.0: chat/store.ts was split (v1.2.3) — prompt + engine contract text now
  // lives across engine.ts / send.ts / stream.ts. The assertions below target the
  // union so the suite matches the real sources of truth.
  const storeSrc = ['src/services/chat/store/engine.ts', 'src/services/chat/store/send.ts', 'src/services/chat/store/stream.ts'].map(src).join('\n')
  const viewSrc = src('src/services/chat/view.ts')
  const discoverySrc = src('src/services/agent/toolDiscovery.ts')
  const trackerSrc = src('src/services/agent/fileTracker.ts')
  // v1.1.0：deliveries 死数组已删（收集后从未读取 —— 每个流式 tick 白拷全部交付内容）；
  // isDelivery 块仍被排除出正文（return 保留），交付可见性由 Files 面板 / 交付卡承担。
  check('交付可见：isDelivery 块仍被排除出正文文本（不进 pendingText）', viewSrc.includes('block.isDelivery'))
  check('交付去墙：交付代码块不再拼进聊天正文（v1.0.3 用户指令：Agent 模式不贴代码墙）', !viewSrc.includes('const deliveryMarkdown = deliveries.map'))
  check('交付去墙：修改既有文件不再整段进聊天（Files 面板 / 步骤卡 Diff 承担展示）', storeSrc.includes("const op = recordFileWrite(sessionId, result.fileBlock.name"))
  check('交付去墙：一揽子剥离（stripLargeCodeBlocks）已移除，仅保留内容级去重', !storeSrc.includes('stripLargeCodeBlocks') && storeSrc.includes('stripDuplicateDeliveries'))
  check('交付去墙：FILE DELIVERY 指令指向 Files 面板与 Diff（与真实行为一致）', storeSrc.includes('appear automatically in the Files panel and delivery cards'))
  check('文件追踪：fileTracker 存在（created/modified/deleted/renamed 折叠态）', trackerSrc.includes("op: FileTrackOp") || trackerSrc.includes('recordFileWrite'))
  check('文件追踪：智能 Diff（LCS 统一 diff：hunk 头 + 上下文）', src('src/services/agent/toolExecutors.ts').includes('lcsUnifiedDiff'))
  check('工具认知：TOOL USE 指令为自适应声明（声明集 + 使用/晋升单调增长）', storeSrc.includes('ADAPTIVE TOOLS: the tools declared in this request') && storeSrc.includes('already-used and promoted tools stay declared'))
  check('工具认知：toolDiscovery 自适应声明（chat 轻量核心 / 域核心 + used + promoted）', discoverySrc.includes('CHAT_CORE_TOOLS') && discoverySrc.includes('Adaptive Declaration') && discoverySrc.includes('noteToolUsage'))
  check('工具认知：插件工具保持声明（用户显式接入的集成）', discoverySrc.includes('已连接的插件工具（用户显式接入的集成，保持声明）'))
}

// ============ 5c. v1.0.1 自治执行 + 标题修复（v1.0.2 计划语义更新） ============
{
  // v1.13.0: chat/store.ts was split (v1.2.3) — prompt + engine contract text now
  // lives across engine.ts / send.ts / stream.ts. The assertions below target the
  // union so the suite matches the real sources of truth.
  const storeSrc = ['src/services/chat/store/engine.ts', 'src/services/chat/store/send.ts', 'src/services/chat/store/stream.ts'].map(src).join('\n')
  const planSrc = src('src/services/agent/plan.ts')
  const routingSrc = src('src/services/chat/engineRouting.ts')
  // v1.0.2：计划一律待批准（Agent+Plan 同亮也先审后跑）—— 自动 approve 已随队长隐式规划一起移除
  check('计划语义：所有计划一律待批准（approvePlan 只由用户点击触发，不再自动开跑）',
    !storeSrc.includes('approvePlan(sessionId, planBlock.id)') && storeSrc.includes("state: 'draft'"))
  check('计划语义：planWanted 只由显式 Plan 开关 / @plan 决定（Agent 会话不再隐式规划）',
    storeSrc.includes('request.plan === true') && !storeSrc.includes('isAgentSession && request.question.content.trim().length >= 12'))
  check('模式锁定：Smart Routing 自动切换已移除（引擎只随按钮变）',
    !routingSrc.includes('detectAgentIntent') && routingSrc.includes("return 'chat'"))
  check('模式锁定：手打 @agent 的一次性覆盖仍保留（用户显式动作）',
    routingSrc.includes('EXPLICIT_AGENT_COMMAND'))
  check('自治执行：计划步骤忙等重试加固（不再一次重试判死）', planSrc.includes('attempt < 6'))
  check('标题修复：标题指令禁止回答消息/自曝身份（Who are you? 泄漏修复）', storeSrc.includes('Do NOT answer or continue the message'))
  check('标题修复：提问以 Opening message 包装传递（不再裸发）', storeSrc.includes('Opening message:\\n'))
  // v1.13.0: 旧契约已于 v1.2.2 根治时故意删除（hasSearchIntent 关键词意图触发器已死）——
  // 现契约：研究只认显式 @ 指令（send.ts 的 @deepresearch/@research/@web），全库不再有关键词意图检测
  check('意图修复：关键词意图已删（研究只认显式 @ 指令）',
    !storeSrc.includes('hasSearchIntent') && /@(?:deepresearch|research|web)\b/.test(storeSrc))
  const integrationsSrc = src('src/services/integrations/store.ts')
  check('权限对齐：edit_file / apply_patch 默认与 write_file 同级（allow，工作区写同一风险等级）', /key: 'edit_file',[\s\S]{0,420}permission: 'allow'/.test(integrationsSrc) && /key: 'apply_patch',[\s\S]{0,420}permission: 'allow'/.test(integrationsSrc))
  check('权限对齐：一次性迁移把 9.7.5 强制的 ask 拨回 allow（新迁移键）', integrationsSrc.includes("gemocode:policy-migration-101"))
  check('权限对齐：delete_file 仍需审批（破坏性操作保持 ask）', /key: 'delete_file',[\s\S]{0,420}permission: 'ask'/.test(integrationsSrc))
  check('救援阈值：任意非 mermaid 围栏触发交付救援（两行小文件不再漏网）', storeSrc.includes('hasUndeliveredCodeBlock(getReplyText(reply))') && !storeSrc.includes('hasLargeCodeBlock'))
  check('快照真源：项目文件快照只认 isDelivery 交付块（模型粘贴不再伪装成文件）', /collectProjectFiles[\s\S]{0,700}isDelivery === true/.test(storeSrc))
}

// ============ 6. 运行时契约不回归（permission non-bypass & memory schema） ============
{
  const { resolvePermission, setPermissionMode } = permissions
  const deny = { enabled: true, permission: 'deny' }
  const disabled = { enabled: false, permission: 'allow' }
  setPermissionMode('full')
  check('权限：full 之下 deny 仍阻断（提示词升级未触碰运行时）', resolvePermission('delete_file', deny).action === 'block')
  check('权限：full 之下 disabled 仍阻断', resolvePermission('api_request', disabled).action === 'block')
  setPermissionMode('standard')

  const { parseFactsJson } = memoryExtract
  const facts = parseFactsJson('[{"content":"用户偏好深色界面","category":"preference"},{"content":"temporary","category":"preference"}]')
  check('记忆：JSON 契约解析（content/category 字段）', Array.isArray(facts) && facts.length === 2 && facts[0].category === 'preference')
  check('记忆：围栏容忍解析', parseFactsJson('```json\n[{"content":"ok fine memory","category":"project"}]\n```').length === 1)
  check('记忆：非 JSON 输出安全返回空数组', parseFactsJson('no memories here').length === 0)
}

// ============ 7. 禁止内容扫描（no vendor identity / no forbidden claims） ============
{
  // 人设与子智能体提示词里不得出现竞品/厂商身份或模仿指令
  const { AGENT_PERSONAS } = personas
  const allPrompts = AGENT_PERSONAS.map((p) => p.personaPrompt).join('\n')
  const forbidden = ['Claude', 'ChatGPT', 'Kimi', 'DeepSeek，由', 'OpenAI,', 'Gemini', 'Copilot']
  check('合规：人设提示词无任何竞品/厂商身份引用', !forbidden.some((word) => allPrompts.includes(word)))
  const subSrc = src('src/services/agent/subagent.ts')
  check('合规：子智能体提示词无任何竞品/厂商身份引用', !forbidden.some((word) => subSrc.includes(word)))
  // 无密钥泄露（提示词源不得包含 sk- 开头的秘密串）
  const promptSources = [
    'src/services/chat/store/engine.ts',
    'src/services/chat/store/send.ts',
    'src/services/chat/store/stream.ts',
    'src/services/agent/personas.ts',
    'src/services/agent/subagent.ts',
    'src/services/memory/extract.ts',
    'src/services/agent/projectRules.ts',
    'src/services/agent/projectContext.ts',
    'src/services/agent/skills.ts',
  ]
  check('安全：全部提示词源文件无 API 密钥（sk- 串）',
    !promptSources.some((file) => /sk-[a-zA-Z0-9]{16,}/.test(src(file))))
}

// ============ 汇总 ============
console.log(`\n=== 提示词系统测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
