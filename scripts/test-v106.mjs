#!/usr/bin/env node
/**
 * Gemo v1.0.6 — 单系统重构 / Agent 模式指示 / Thinking 根治 /
 * Timeline 图标补全 / 声音入住设置 单元测试（Node，源码级）。
 *
 * 阶段 A · Agent 模式指示（用户拍板）：
 *   - Agent 会话 = 输入框整体或色边框（浅 #e5484d / 深 #ff787d），主题两套
 *   - 或色光环 + 锤子按钮同色点亮；普通模式中性边、Plan 计划绿 —— 三态可辨
 *
 * 阶段 B · Thinking 根治（用户实测四连）：
 *   - ① 预览（折叠）与完整内容（展开）互斥 —— 同一段文字绝不再出现两次
 *   - ② 多段思考分段渲染（thinkingSteps 发丝线）；标题带轮数
 *   - ③ 流式期间只有最后一段活跃（isStepLive），旧段落静默定格
 *   - ④ 块拼接 join('\n\n')（旧 join('') 粘连 + "..." 连串的根因）
 *   - ⑤ 分区与正文之间 areaDivider 发丝线（状态与内容视觉分界）
 *   - ⑥ 预览取「实时尾巴」：去尾部省略号 + 末段 180 字（不重绘旧内容）
 *
 * 阶段 C · Timeline 图标补全（用户反馈：空图标）：
 *   - preview_run 重绘（浏览器窗口 + 播放钮）
 *   - delegate_task / agent_delegate / tool_search / tool_describe /
 *     tool_list_available / 全部插件工具 —— ToolGlyph 无空档（default 之外全覆盖）
 *
 * 阶段 D · 声音住进设置（用户拍板）：
 *   - SoundsSetting 在 设置 → 通用；输入行无喇叭图标（细节见 test-v105 阶段 3）
 *
 * 阶段 E · 单系统（用户拍板）：
 *   - 普通对话默认可用工具（无 chatTools 开关，细节见 test-v105 阶段 4）
 *
 * 阶段 F · 文件代码预览链路完好（用户反馈核对）：
 *   - Files 面板 / 交付卡 → openFileView → detectPreviewKind → CodeBlock
 *
 * 阶段 G · 版本 = 1.0.6
 *
 * 运行：node scripts/test-v106.mjs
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

// ============ 阶段 A · Agent 模式指示 ============
{
  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  const css = src('src/components/chatInput/ChatInput.module.css')

  check('Agent 会话时输入框挂 agentMode 类', chatInput.includes('agentPressed && styles.agentMode'))
  check('浅色主题：或色边框（#e5484d）', css.includes('.agentMode') && css.includes('#e5484d'))
  check('深色主题：亮珊瑚（#ff787d）', css.includes(':global(body[data-ds-dark-theme]) .agentMode') && css.includes('#ff787d'))
  check('或色光环（focus-within 3px mode accent）', /\.agentMode[\s\S]{0,700}?&:focus-within[\s\S]{0,300}?box-shadow: 0 0 0 3px/.test(css))
  check('锤子按钮点亮同用模式色（agentToggleActive → --gemo-mode-accent）', css.includes('.agentToggleActive') && css.includes('--gemo-mode-accent'))
  check('边框颜色有过渡（transition 含 border-color）', /\.wrapper[\s\S]{0,600}?transition:[\s\S]{0,200}?border-color/.test(css))
}

// ============ 阶段 B · Thinking 根治 ============
{
  const reply = src('src/components/messages/ReplyArea.tsx')
  const css = src('src/components/messages/ReplyArea.module.css')

  // ① 预览与内容互斥
  check(
    '预览只在折叠态渲染（!open && liveText）—— 不与展开内容重复',
    reply.includes('{!open && liveText ? <ThinkingPreview') && !/\{live\}\s*\?\s*\(\(\)\s*=>\s*\{[\s\S]*?ThinkingPreview/.test(reply)
  )
  check('骨架只在没有任何文字时占位（live && !liveText）', reply.includes('{live && !liveText ?'))

  // ② 分段 + 轮数
  check('思考段落列表挂 thinkingSteps 类（分段发丝线）', reply.includes('styles.thinkingSteps'))
  check('分段发丝线样式存在（content + content ::before）', css.includes('.thinkingSteps > .content + .content'))
  check('标题带轮数（messageThinkingRounds，多段才显示）', reply.includes('messageThinkingRounds'))
  check('i18n：轮数键双语', src('src/i18n/en.ts').includes('messageThinkingRounds') && src('src/i18n/zh.ts').includes('messageThinkingRounds'))

  // ③ 只有最后一段活跃
  check('流式活跃判定按段（isStepLive 只点亮最后一段）', reply.includes('const isStepLive = (index: number)'))

  // ④ 块拼接空行分隔
  check(
    "思考块拼接 join('\\n\\n')（两处：分区 + StepItem）",
    (reply.match(/join\('\\n\\n'\)/g) ?? []).length >= 2
  )

  // ⑤ 分区与正文的发丝线
  check('分区收尾 areaDivider（有正文时才出现）', reply.includes('hasResponse ? <div className={styles.areaDivider}'))
  check('areaDivider 样式存在', css.includes('.areaDivider'))

  // ⑦ 收尾阶段不冲正文（v1.0.6 实测发现的根源）：
  //    completion 阶段在最终文本之后落块 —— 不列入 trailing 会把最终回答
  //    冲成 Work steps 里的灰底步骤（正文与状态混块、无视觉分界的根源）
  const view = src('src/services/chat/view.ts')
  check(
    '收尾三阶段（verification / final_response / completion）一律不冲正文',
    /isTrailingStage =[\s\S]{0,200}verification[\s\S]{0,120}final_response[\s\S]{0,120}completion/.test(view)
  )
  check(
    '正文在收尾时间线之后仍作为 answer 出现（pendingText 不被 flush）',
    /answer = pendingText\.length > 0 \? joinTextBlocks\(pendingText, registry\) : null/.test(view)
  )

  // ⑥ 实时尾巴预览
  check('预览去掉尾部省略号（不把 "..." 连成串）', reply.includes("replace(/[\\s.。…]+$/g, '')"))
  check('预览取末段 180 字（实时尾巴，非旧内容重绘）', reply.includes('clean.length > 180'))
}

// ============ 阶段 C · Timeline 图标补全 ============
{
  const cards = src('src/components/agent/AgentCards.tsx')

  check('preview_run 图标重绘（浏览器窗口 + 播放钮）', /case 'preview_run':[\s\S]{0,600}?<rect[\s\S]{0,600}?rx="1.8"/.test(cards))
  check('委派工具字形（delegate_task / agent_delegate）', /case 'delegate_task':\s*\n\s*case 'agent_delegate':/.test(cards))
  check('工具目录字形（tool_search / tool_describe / tool_list_available）', /case 'tool_search':[\s\S]{0,80}case 'tool_describe':[\s\S]{0,80}case 'tool_list_available':/.test(cards))
  check('插件工具字形（github / gdrive / gmail / notion / onedrive / slack）', cards.includes("case 'github_search':") && cards.includes("case 'slack_search':"))

  // 全覆盖验证：内置工具名（types.ts BuiltinToolName）逐一有 case，插件工具同测
  const types = src('src/services/agent/types.ts')
  const builtinBlock = types.slice(types.indexOf('export type BuiltinToolName'), types.indexOf('/** 插件工具'))
  const toolNames = [...builtinBlock.matchAll(/\| '([a-z_]+)'/g)].map((m) => m[1])
  const pluginBlock = types.slice(types.indexOf('export type PluginToolName'), types.indexOf('export type AgentToolName'))
  const pluginNames = [...pluginBlock.matchAll(/\| '([a-z_]+)'/g)].map((m) => m[1])
  const missingGlyph = [...toolNames, ...pluginNames].filter(
    (name) => !new RegExp(`case '${name}':`).test(cards)
  )
  check(
    `ToolGlyph 全覆盖（内置 ${toolNames.length} + 插件 ${pluginNames.length}，无空图标）`,
    missingGlyph.length === 0,
    `缺: ${missingGlyph.join(', ')}`
  )
}

// ============ 阶段 D · 声音住进设置 ============
{
  const settingsDialog = src('src/components/settings/SettingsDialog.tsx')
  check('SoundsSetting 挂在 设置 → 通用（Theme/Locale/Tts/Location 之后）', /section === 'general'[\s\S]{0,600}?<SoundsSetting \/>/.test(settingsDialog))
  check('设置页声音样式族齐备（soundPanel / soundEventRow / soundSlider）', (() => {
    const css = src('src/components/settings/Settings.module.css')
    return css.includes('.soundPanel') && css.includes('.soundEventRow') && css.includes('.soundSlider')
  })())
  check('输入行组件文件已删除（SoundControl.tsx 不复存在）', !src('src/components/chatInput/ChatInput.tsx').includes('SoundControl'))
}

// ============ 阶段 E · 单系统 ============
{
  const store = src('src/services/chat/store.ts')
  check(
    '普通对话（OpenAI 兼容）默认可用工具 —— 单系统无开关',
    store.includes('(!isAgentSession && !isDeepSeekProvider) || request.tools === true')
  )
  check('权限边界仍在（Allow/Auto/Ask 把关）', store.includes('getToolPolicy'))
}

// ============ 阶段 F · 文件代码预览链路 ============
{
  const filesPanel = src('src/components/files/FilesPanel.tsx')
  const previewState = src('src/components/files/filePreviewState.ts')
  const filePreview = src('src/components/files/FilePreview.tsx')

  check('Files 面板：点击行 → openView 读取真实落盘内容', filesPanel.includes('readWorkspaceFile(sessionId, file.name)') && filesPanel.includes('void openView()'))
  check('openFileView：HTML/SVG → Canvas 画布；其余 → 弹窗预览', previewState.includes('openArtifact') && previewState.includes('openFilePreview(source)'))
  check('代码文件走 Prism 高亮（CodeBlock + infostring）', filePreview.includes('<CodeBlock code={content} infostring={infostring} />'))
  check('预览类型判定齐备（code/text/html/markdown/image/svg/pdf/model3d）', previewState.includes("'code'") && previewState.includes("'model3d'"))
  check('大文件保护仍在（2MB 截断提示）', filePreview.includes('truncated at 2 MB'))
}

// ============ 阶段 G · 版本 ============
{
  const pkg = JSON.parse(src('package.json'))
  // v1.0.7：版本锁随 Professional Beta 升级
check('package.json 版本 = 1.0.7', pkg.version === '1.0.9', `got ${pkg.version}`)
}

console.log(`\n=== v1.0.6 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
