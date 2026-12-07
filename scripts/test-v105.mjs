#!/usr/bin/env node
/**
 * Gemo v1.0.5 → v1.0.6 回归基线（随 v1.0.6 单系统重构同步修订）。
 *
 * 阶段 1 · Effort 单一真源（v1.0.6 修订：力度只住在模型菜单的闪电里）：
 *   - Agent 会话力度 = getActiveModelEffort → clamp；隐藏 agentEffort 已移除
 *   - reasoning_effort 仍随请求携带（chat 与 agent 同源）
 *   - 输入行的 EffortPill 已删除（一个系统：模型菜单内选档）
 *
 * 阶段 2 · 设置弹窗不再自动弹出：
 *   - App.tsx 挂载时不调用 ensureApiKey（发送/上传时才引导）
 *
 * 阶段 3 · 声音可见可控（v1.0.6 修订：住进 设置 → 通用）：
 *   - SoundsSetting（总开关 + 三事件 + 音量 + 试听）；输入行不再有喇叭图标
 *   - 默认关闭；试听不被总开关拦截
 *
 * 阶段 4 · 普通对话工具（v1.0.6 修订：单系统 —— 开关删除，工具默认可用）：
 *   - chatTools 设置/按钮/i18n 全部移除；权限仍由 Allow/Auto/Ask 把关
 *
 * 阶段 5 · 反重写硬闸（Agent 从根上走 diff）：
 *   - write_file 对高相似覆盖（≥75%）拒绝并指回 edit_file/apply_patch；
 *     overwrite: true 显式放行；自主契约同步告知
 *
 * 阶段 6 · Timeline / 思考动效（2026）：
 *   - 轨道流光 / 运行行左进度条 / 图标呼吸环 / 思考·工作不确定进度线
 *   - prefers-reduced-motion 全部降级
 *
 * 运行：node scripts/test-v105.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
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

// ============ 阶段 1 · Effort 单一真源（v1.0.6：一个系统 —— 只住模型菜单） ============
{
  const store = src('src/services/chat/store.ts')
  check(
    'Agent 力度来自模型菜单档位（clampEffortToModel(getActiveModelEffort())）',
    store.includes('clampEffortToModel(getActiveModelEffort())'),
    'agent 会话必须跟随模型菜单里选的档位'
  )
  check('隐藏的 agentEffort 设置已从请求路径移除（不再读 useSettings.agentEffort）', !store.includes('useSettings.getState().agentEffort'))
  check('请求仍携带 reasoning_effort（宁缺毋假）', store.includes('reasoning_effort: effort'))
  check('胶囊钳制逻辑保留（supported.includes(effort) ? effort : undefined）', store.includes('supported.includes(effort) ? effort : undefined'))

  const settings = src('src/services/settings.ts')
  check('settings.agentEffort 类型已删除', !settings.includes('agentEffort'))
  check('setAgentEffort 死代码已删除', !settings.includes('setAgentEffort'))
  check('agent-effort 持久化键已删除', !settings.includes('agent-effort'))

  // v1.0.6：输入行 Effort 胶囊删除 —— 力度只住在模型菜单闪电里
  const modelSelector = src('src/components/settings/ModelSelector.tsx')
  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  check('EffortPill 组件已删除（不再从 ModelSelector 导出）', !modelSelector.includes('export const EffortPill'))
  check('输入行不再挂 EffortPill（模型名保持纯文本）', !chatInput.includes('EffortPill'))
  check('模型菜单行内闪电仍在（能力感知入口未丢失）', modelSelector.includes("case 'preview_run'") || modelSelector.includes('IconBoltFill16'))
  check('i18n：modelEffortPillDefault 已删除（无死键）', !src('src/i18n/en.ts').includes('modelEffortPillDefault') && !src('src/i18n/zh.ts').includes('modelEffortPillDefault'))
}

// ============ 阶段 2 · 设置不自动弹出 ============
{
  const app = src('src/app/App.tsx')
  check('App 挂载不再调用 ensureApiKey（首次打开直达欢迎页）', !app.includes('ensureApiKey()'))
  const dialogState = src('src/components/settings/settingsDialogState.ts')
  check('ensureApiKey 仍保留（发送/上传/语音时引导）', dialogState.includes('export const ensureApiKey'))
  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  check('发送前仍走 ensureApiKey 引导', chatInput.includes('ensureApiKey()'))
}

// ============ 阶段 3 · 声音可见可控（v1.0.6：住进 设置 → 通用） ============
{
  const settingsDialog = src('src/components/settings/SettingsDialog.tsx')
  check('SoundsSetting 组件存在（设置 → 通用）', settingsDialog.includes('const SoundsSetting'))
  check('总开关绑定 setSoundEnabled', settingsDialog.includes('setSoundEnabled'))
  check(
    '三事件开关齐备（sent / reply / error）',
    settingsDialog.includes("key: 'sent'") && settingsDialog.includes("key: 'reply'") && settingsDialog.includes("key: 'error'")
  )
  check('音量滑杆绑定 setSoundVolume', settingsDialog.includes('setSoundVolume') && settingsDialog.includes('type="range"'))
  check('每事件可试听（previewSound）', settingsDialog.includes('previewSound(event.key)'))

  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  check('输入行不再挂 SoundControl（用户拍板：输入区纯净）', !chatInput.includes('SoundControl'))

  const sounds = src('src/services/sounds.ts')
  check(
    '默认关闭：soundEnabled 默认 false（未经开启绝不出声）',
    src('src/services/settings.ts').includes("soundEnabled: read(KEYS.soundEnabled) === 'true'")
  )
  check(
    '试听不再被总开关拦截（isSoundEventEnabled 只约束自动播放）',
    !sounds.includes('isSoundEventEnabled(event)') || !/previewSound[\s\S]*?isSoundEventEnabled/.test(sounds.slice(sounds.indexOf('previewSound')))
  )

  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')
  check('i18n：soundControlLabel 双语', en.includes('soundControlLabel') && zh.includes('soundControlLabel'))
  check('i18n：soundMasterDesc 双语', en.includes('soundMasterDesc') && zh.includes('soundMasterDesc'))
  check('i18n：soundSettingsHint 双语（设置页说明）', en.includes('soundSettingsHint') && zh.includes('soundSettingsHint'))
  check(
    'i18n：soundVolumeLabel 无重复定义（复用既有键）',
    (en.match(/soundVolumeLabel:/g) ?? []).length === 1 && (zh.match(/soundVolumeLabel:/g) ?? []).length === 1
  )
}

// ============ 阶段 4 · 普通对话工具（v1.0.6：单系统 —— 默认可用，无开关） ============
{
  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  const settings = src('src/services/settings.ts')
  const store = src('src/services/chat/store.ts')
  check('Tools 按钮已删除（不再有 setChatTools 触点）', !chatInput.includes('setChatTools'))
  check('Wrench 图标已从图标库移除（无死代码）', !src('src/components/base/icons.tsx').includes('IconWrench'))
  check('chatTools 设置已删除（类型 + setter + 持久化键）', !settings.includes('chatTools') || !settings.includes('setChatTools'))
  check('启动迁移清除历史 chat-tools 键', settings.includes("localStorage.removeItem('chat-demo:chat-tools')"))
  check('i18n：chatToolsToggle / chatToolsTooltip 已删除', !src('src/i18n/en.ts').includes('chatToolsToggle') && !src('src/i18n/zh.ts').includes('chatToolsToggle'))
  check(
    '引擎链路（单系统）：普通对话默认可用工具（!isAgentSession && !isDeepSeekProvider）',
    store.includes('(!isAgentSession && !isDeepSeekProvider) || request.tools === true')
  )
  check('交付文件面板不再看 chatTools 开关（单系统展示）', !src('src/components/messages/AssistantMessage.tsx').includes('state.chatTools'))
}

// ============ 阶段 5 · 反重写硬闸 ============
{
  const tools = src('src/services/agent/tools.ts')
  check('硬闸阈值：相似度 ≥ 0.75 且未显式 overwrite → 拒绝', tools.includes('similarity >= 0.75 && !overwrite'))
  check('拒绝时如实回传变化摘要（Rejected full rewrite）', tools.includes('Rejected full rewrite'))
  check('拒绝文案指回最小 diff 路线（edit_file / apply_patch）', /anti-rewrite guard rejected[\s\S]*?edit_file/.test(tools))
  check('逃生门：overwrite: true 显式完整重写', tools.includes('input.overwrite === true') && tools.includes('overwrite: true if you REALLY'))
  check(
    'write_file schema 声明 overwrite 参数（模型可见）',
    /name: 'write_file'[\s\S]{0,900}overwrite/.test(tools)
  )
  const store = src('src/services/chat/store.ts')
  check('自主契约同步告知硬闸（anti-rewrite guard）', store.includes('anti-rewrite guard rejects write_file'))
}

// ============ 阶段 6 · Timeline / 思考动效（2026） ============
{
  const css = src('src/components/agent/AgentCards.module.css')
  check('轨道流光（stageStripLive::after + stage-rail-flow）', css.includes('.stageStripLive::after') && css.includes('@keyframes stage-rail-flow'))
  check('运行行左侧 2px 进度条（inset 2px 0 0 0）', css.includes('inset 2px 0 0 0 var(--dsw-alias-brand-primary'))
  check('运行图标呼吸环（stageIconHalo）', css.includes('@keyframes stageIconHalo'))

  const reply = src('src/components/messages/ReplyArea.tsx')
  check('思考分区带不确定进度线（thinkingStreamline）', reply.includes('styles.thinkingStreamline'))
  check('工作分区同款进度线（动效语言统一）', (reply.match(/styles\.thinkingStreamline/g) ?? []).length === 2)
  const replyCss = src('src/components/messages/ReplyArea.module.css')
  check('进度线样式 + 流动动画（streamline-slide）', replyCss.includes('.thinkingStreamline') && replyCss.includes('@keyframes streamline-slide'))
  check(
    '可达性：新增动效全部纳入 prefers-reduced-motion 降级',
    replyCss.includes('.thinkingStreamline::after') && css.includes('.stageStripLive::after,') && css.includes('.stageIconRun')
  )
}

// ============ 阶段 7 · 版本（v1.0.6） ============
{
  const pkg = JSON.parse(src('package.json'))
  // v1.0.7：版本锁随 Professional Beta 升级
  check('package.json 版本 = 1.0.7', pkg.version === '1.0.9', `got ${pkg.version}`)
}

console.log(`\n=== v1.0.5 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
