#!/usr/bin/env node
/**
 * Gemo v1.0.7 — Professional Beta 单元测试（Node，源码级）。
 *
 * 阶段 A · Rounds 引擎轮号（用户拍板：时间线 = 稳定的 Round 容器，无上限）：
 *   - AgentStagePart / AgentStepPart 带 round 字段（唯一真源）
 *   - emitStage 落 round: Math.max(1, engineRound)（循环前规划归入第 1 轮）
 *   - while 工具循环每迭代 engineRound += 1；工具步骤卡同轮落号
 *   - UI：partitionRounds 优先按引擎轮号分组（旧数据才退回顺序推断）；
 *     Round 头永远显示（含单轮）+ 轮号徽章 stageGroupBadge
 *
 * 阶段 B · Leader Agent 复活（用户反馈「委派消失了」的根源修复）：
 *   - setSessionEngineMode('agent') → 会话 agentId='gemo'（Agent 开关 = 队长本人）
 *   - streamReply 人设缺省 'gemo' —— 不再回退工作区专家（劫持根源）
 *   - 专家机组启动带 agentId（专家真正生效）；forceMode 硬写 gemo 的旧缺陷移除
 *   - 同轮多个 delegate_task 真正并行（delegationBatch + 上限 4）
 *
 * 阶段 C · Motion Full 全设备动效（用户实测「别人有动画、我没有」）：
 *   - MotionSpeed 含 'full'；默认 full（历史 off 迁移到 full）
 *   - appearance：body.motion-full / motion-reduced 类门 + prefersReducedMotion()
 *   - 全站 CSS 不再有裸 @media (prefers-reduced-motion: reduce)（已改为类门控）
 *   - JS 动效门（useSmoothStream / ReadingBars / AnswerOutline）统一走 appearance
 *   - viewport-fit=cover + touch-action manipulation + overscroll 全设备 + 3 处 100dvh
 *
 * 阶段 D · 模式切换提示音 + 声音系统：
 *   - SoundEvent 含 'mode'；设置 soundMode 键 + Settings → 声音里可见可试听
 *   - Agent 开关点击播放 mode 音
 *
 * 阶段 E · 图标与死代码（用户拍板：去散射）：
 *   - preview_run 播放三角（v1.0.6 误绘的竖杠+人字已移除）
 *   - SessionTimeline / plugin-timeline / data-timeline-id 彻底移除
 *
 * 阶段 F · 无人为上限（用户拍板「不加限制」）：
 *   - 步数预算上限 128；墙钟用户可调（loopDeadlineMinutes 默认 30）
 *
 * 阶段 G · 版本 = 1.0.9 Adaptive Engine
 *
 * 运行：node scripts/test-v107.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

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

// ============ 阶段 A · Rounds 引擎轮号 ============
{
  const types = src('src/services/agent/types.ts')
  const store = src('src/services/chat/store.ts')
  const cards = src('src/components/agent/AgentCards.tsx')
  const css = src('src/components/agent/AgentCards.module.css')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('AgentStagePart 带 round?: number', types.includes('round?: number') && types.includes('v1.0.7 Rounds'))
  check('AgentStepPart 带 round?: number', (types.match(/round\?: number/g) ?? []).length >= 2)
  check('emitStage 落引擎轮号（规划归入第 1 轮）', store.includes('round: Math.max(1, engineRound)'))
  check('工具循环每迭代轮号 +1（无上限）', store.includes('engineRound += 1'))
  check('工具步骤卡同轮落号', store.includes("{ ...step, round: engineRound }"))
  check('partitionRounds 优先按引擎轮号分组', cards.includes('item.stage.round !== undefined'))
  check('旧数据退回顺序推断（历史消息兼容）', cards.includes('退回顺序推断'))
  check('Round 头永远显示（不再只在多轮时出现）', !cards.includes('roundCount > 1 ? ('))
  check('轮号徽章渲染', cards.includes('stageGroupBadge'))
  check('轮号徽章样式（品牌色淡底 + 等宽数字）', css.includes('.stageGroupBadge') && css.includes('tabular-nums'))
  check('i18n：stageRoundWord（en/zh）', en.includes("stageRoundWord: 'Round'") && zh.includes("stageRoundWord: '轮次'"))
  check('i18n：思考步数标签如实（不再误称 rounds）', en.includes("messageThinkingRounds: '{count} thinking steps'"))
}

// ============ 阶段 B · Leader Agent 复活 ============
{
  const store = src('src/services/chat/store.ts')
  const custom = src('src/components/settings/CustomInstructions.tsx')

  check("setSessionEngineMode('agent') → agentId='gemo'", store.includes("return { ...session, mode, agentId: 'gemo' }"))
  check("setSessionEngineMode('chat') → 清会话人设", store.includes('return { ...session, mode, agentId: undefined }'))
  check('人设缺省回到队长（不再回退工作区专家）', store.includes("sessionRecord?.agentId ?? 'gemo'") && !store.includes('useWorkspace.getState().agentId'))
  check('sendMessage options 支持 agentId', store.includes("agentId?: string }"))
  check('新会话：显式专家优先 / Agent 开关记名队长', store.includes("options?.agentId ??"))
  check('专家机组启动带 agentId（专家真正生效）', custom.includes("{ forceMode: 'agent', agentId: personaId }"))
  check('同轮多委派 → delegationBatch 并行', store.includes('delegationBatch.map((call) => executeToolCall(call))'))
  check('并行子智能体上限 4（护栏）', store.includes('MAX_PARALLEL_SUBAGENTS = 4'))
  check('并行批摘要计入委派', store.includes('parallelBatch.length + delegationBatch.length'))
}

// ============ 阶段 C · Motion Full 全设备动效 ============
{
  const settings = src('src/services/settings.ts')
  const appearance = src('src/app/appearance.ts')
  const smooth = src('src/components/messages/useSmoothStream.ts')
  const bars = src('src/components/messages/ReadingBars.tsx')
  const outline = src('src/components/messages/AnswerOutline.tsx')
  const index = src('src/index.html')
  const global = src('src/app/global.css')

  check("MotionSpeed 含 'full'（默认档）", settings.includes("'full' | 'off' | 'slow' | 'normal' | 'fast'"))
  check('默认 Full（系统 Reduce Motion 不再静默杀动画）', settings.includes("return saved === 'slow' || saved === 'fast' || saved === 'normal' ? saved : 'full'"))
  check('appearance 挂 motion-full / motion-reduced 类门', appearance.includes("classList.toggle('motion-full', full)") && appearance.includes("classList.toggle('motion-reduced', osReduce && !full)"))
  check('appearance 导出 prefersReducedMotion（JS 统一判定）', appearance.includes('export const prefersReducedMotion'))
  check('监听系统 Reduce Motion 变化实时重算', appearance.includes("query.addEventListener?.('change', onChange)"))
  check('useSmoothStream 走统一动效门', smooth.includes("import { prefersReducedMotion } from '../../app/appearance.js'"))
  check('ReadingBars 走统一动效门', bars.includes("import { prefersReducedMotion } from '../../app/appearance.js'"))
  check('AnswerOutline 走统一动效门', outline.includes("import { prefersReducedMotion } from '../../app/appearance.js'"))

  // 全站 CSS：不再有裸 prefers-reduced-motion 媒体查询（全部改为 body.motion-reduced 类门控）
  let cssHits = ''
  try {
    cssHits = execFileSync('grep', ['-rl', '@media (prefers-reduced-motion: reduce)', 'src', '--include=*.css'], {
      cwd: root,
      encoding: 'utf8',
    })
  } catch {
    cssHits = ''
  }
  check('全站 CSS 零裸 reduce-motion 媒体查询（类门控接管）', cssHits.trim() === '', cssHits.trim())
  check('viewport-fit=cover（刘海屏安全区生效）', index.includes('viewport-fit=cover'))
  check('键盘交互视口（Android 地址栏收展）', index.includes('interactive-widget=resizes-content'))
  check('触控零延迟（touch-action: manipulation）', global.includes("touch-action: manipulation"))
  check('全设备禁橡皮筋（不再只限手机）', global.includes('overscroll-behavior: none'))

  const dvhFiles = [
    'src/components/palette/CommandPalette.module.css',
    'src/components/settings/Settings.module.css',
    'src/components/notifications/NotificationCenter.module.css',
  ]
  check('三处弹层 100dvh（iOS 动态视口）', dvhFiles.every((path) => src(path).includes('100dvh')))
}

// ============ 阶段 D · 模式切换提示音 + 声音系统 ============
{
  const sounds = src('src/services/sounds.ts')
  const settings = src('src/services/settings.ts')
  const dialog = src('src/components/settings/SettingsDialog.tsx')
  const chatInput = src('src/components/chatInput/ChatInput.tsx')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check("SoundEvent 含 'mode'", sounds.includes("'sent' | 'reply' | 'error' | 'mode'"))
  check('mode 音色（C5→E5 中性双击）', sounds.includes("freq: 523.25") && sounds.includes('start: 0.06'))
  check('设置项 soundMode（键 + 初值 + 写入器）', settings.includes('soundMode: boolean') && settings.includes("soundMode: 'chat-demo:sound-mode'") && settings.includes('export const setSoundMode'))
  check('Settings → 声音：mode 事件可见可试听可关', dialog.includes("{ key: 'mode', label: t('soundEventMode') }") && dialog.includes('setSoundMode'))
  check('Agent 开关点击播放 mode 音', chatInput.includes("playSound('mode')"))
  check('i18n：soundEventMode（en/zh）', en.includes("soundEventMode: 'Agent mode switch'") && zh.includes("soundEventMode: 'Agent 模式切换'"))
}

// ============ 阶段 E · 图标与死代码 ============
{
  const cards = src('src/components/agent/AgentCards.tsx')
  const integrations = src('src/services/integrations/store.ts')
  const userMessage = src('src/components/messages/UserMessage.tsx')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('preview_run 播放三角居中（竖杠+人字已移除）', cards.includes('M6.7 5.9l4 2.6-4 2.6z') && !cards.includes('M6.7 7.1v3.8'))
  check('SessionTimeline 组件与样式已删除', !existsSync(resolve(root, 'src/components/session/SessionTimeline.tsx')) && !existsSync(resolve(root, 'src/components/session/SessionTimeline.module.css')))
  check('plugin-timeline 空开关已移除', !integrations.includes("id: 'plugin-timeline'"))
  check('data-timeline-id 死属性已移除', !userMessage.includes('data-timeline-id'))
  check('死 i18n 键清理（timelineTitle / pluginTimeline）', !en.includes('timelineTitle:') && !zh.includes('timelineTitle:') && !en.includes('pluginTimeline:'))
}

// ============ 阶段 F · 无人为上限 ============
{
  const store = src('src/services/chat/store.ts')
  const engine = src('src/services/agent/engineSettings.ts')

  check('步数预算上限 128（深任务不掐断）', store.includes('Math.min(128, budget)'))
  check('墙钟用户可调（默认 30 分钟）', engine.includes('loopDeadlineMinutes: 30') && store.includes('engineSettings.loopDeadlineMinutes * 60_000'))
  check('墙钟范围护栏 5–240', engine.includes('Math.max(5, Math.min(240,'))
}

// ============ 阶段 H · Motion Studio 设置界面（用户拍板：精确的动效开关） ============
{
  const appearance = src('src/components/settings/AppearanceSettings.tsx')
  const css = src('src/components/settings/AppearanceSettings.module.css')
  const motionCss = src('src/app/motion.css')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('Motion Studio 出现在外观设置首位', appearance.includes('<MotionStudio />') && appearance.indexOf('<MotionStudio />') < appearance.indexOf('<WallpaperStudio />'))
  check('五档动效选择（Full/Normal/Fast/Slow/Off）', appearance.includes("value: 'full', labelKey: 'motionLevelFull'") && appearance.includes("value: 'off', labelKey: 'motionLevelOff'"))
  check('选档即存（setMotion 直连设置存储）', appearance.includes('onClick={() => setMotion(value)}'))
  check('系统 Reduce Motion 状态实时显示（黄/绿点）', appearance.includes('motionOsReduceOn') && css.includes('.motionDotOn') && css.includes('.motionDotOff'))
  check('系统无障碍开关变化实时跟随', appearance.includes("query.addEventListener?.('change', onChange)"))
  check('i18n：Motion Studio 全套键（en/zh）', en.includes('motionLevelFull') && en.includes('motionOsReduceOn') && zh.includes('motionLevelFull') && zh.includes('motionOsReduceOff'))
  check('全站通配动效兜底（一个类停掉一切）', motionCss.includes('body.motion-off *') && motionCss.includes('animation-duration: 0.01ms !important'))
  check('motion-reduced 同样全站兜底', motionCss.includes('body.motion-reduced *'))
  check('减弱档保留流式光标（可用性例外）', motionCss.includes('body.motion-reduced .motion-cursor'))
  check('死键清理：旧 motionOption_* / themeBuilder* 已移除', !en.includes('motionOption_') && !en.includes('themeBuilderDescription') && !zh.includes('motionOption_') && !zh.includes('themeBuilderCustom'))
}

// ============ 阶段 I · Image Router（真实图片生成 vs 代码绘图 —— 根源分流） ============
{
  const settings = src('src/services/settings.ts')
  const providers = src('src/services/providers/store.ts')
  const tools = src('src/services/agent/tools.ts')
  const discovery = src('src/services/agent/toolDiscovery.ts')
  const registry = src('src/services/agent/toolRegistry.ts')
  const personas = src('src/services/agent/personas.ts')
  const subagent = src('src/services/agent/subagent.ts')
  const gate = src('src/services/agent/qualityGate.ts')
  const store = src('src/services/chat/store.ts')
  const ops = src('src/services/agent/imageOps.ts')
  const center = src('src/components/settings/ProviderCenter.tsx')
  const reply = src('src/components/messages/ReplyArea.tsx')
  const welcome = src('src/components/session/Welcome.tsx')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('独立图像目标设置（imageProviderId/imageModelId + 写入器）', settings.includes('imageProviderId') && settings.includes('setImageGenTarget'))
  check('getImageGenTarget 唯一解析入口（显式优先 → 聊天服务商自动）', providers.includes('export const getImageGenTarget') && providers.includes("source: 'explicit' | 'auto'"))
  check('真实兼容性验证（testImageGeneration 发真实小生成）', providers.includes('export const testImageGeneration'))
  check('image_generate 未配置时返回诚实指引（不再隐藏工具）', tools.includes('Image model not configured') && tools.includes('Do NOT write an SVG, HTML or canvas drawing as a substitute'))
  check('工具描述声明真图路由（NOT SVG/canvas/CSS）', tools.includes('NOT SVG, canvas or CSS drawing'))
  check('生成走独立目标上下文（target.context）', tools.includes('generateImage(target.context, target.modelId'))
  check('声明不再因无图像模型而隐藏', !discovery.includes('needsImageModel && !findImageModelId') && !registry.includes('needsImageModel && !findImageModelId'))
  check('队长人设：TOOL ROUTING 图像 vs 代码绘图铁律', personas.includes('TOOL ROUTING - IMAGE GENERATION VS PROGRAMMATIC GRAPHICS'))
  check('队长人设：INTERACTION POLICY 七型交互', personas.includes('INTERACTION POLICY - WHEN TO INVOLVE THE USER') && personas.includes('- Clarification:') && personas.includes('- Quick Actions:'))
  check('Artist 人设与子智能体同守路由铁律', personas.includes('ROUTING RULE') && subagent.includes('ROUTING RULE'))
  check('Judge 图像诚实性规则（SVG 不算真图成功）', gate.includes('Image honesty rule') && gate.includes('svgFilesWritten'))
  check('聊天路由走独立目标 + 无模型时注入诚实告知', store.includes('imageHonestyNotice') && store.includes('getImageGenTarget()') && store.includes('imageIntentDetected'))
  check('聊天生图也登记会话注册表（latest/序号可引用）', store.includes('rememberGeneratedImage(result.src, prompt)') && store.includes('imagesGenerated += 1'))
  check('生成历史持久化（远程 URL 落 localStorage）', ops.includes('chat-demo:generated-images') && ops.includes('listGeneratedImages'))
  check('image_* 支持历史序号引用（1 = 最近）', ops.includes("/^\\d{1,2}$/") || ops.includes('/^\\d{1,2}$/.test(raw)'))
  check('Providers 设置含 Image Model 区（选服务商/模型/Test）', center.includes('ImageModelSection') && center.includes('testImageGeneration(resolved)'))
  check('图片卡可复制链接（生成历史可复用）', reply.includes('imageCopyLinkAction') && reply.includes('copyText(block.image.url)'))
  check('欢迎页版本徽章（Gemo 1.0.9 · Adaptive Engine）', welcome.includes('Gemo 1.0.9 · Adaptive Engine') && welcome.includes('versionChip'))
  check('i18n：Image Model 区全套键（en/zh）', en.includes('imageModelTitle') && en.includes('imageModelTestOk') && zh.includes('imageModelTitle') && zh.includes('imageModelNone'))
}

// ============ 阶段 G · 版本 ============
{
  const pkg = JSON.parse(src('package.json'))
  const welcome = src('src/components/session/AlphaWelcome.tsx')
  check('package.json 版本 = 1.0.7', pkg.version === '1.0.9', `got ${pkg.version}`)
  check('欢迎徽章 Professional Beta', welcome.includes('>Beta</span>') && welcome.includes('1.0.9 Adaptive Engine'))
}

console.log(`\n=== v1.0.7 Professional Beta 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
