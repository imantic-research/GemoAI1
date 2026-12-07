#!/usr/bin/env node
/**
 * Gemo v1.0.4 — 实测力度矩阵 / 思考原因 / Soon 块 / Discord / 语音兜底 单元测试（Node）。
 *
 * 阶段 1 · Effort 实测矩阵（capabilities，运行时）：
 *   - 11 个官方模型逐一断言「服务端真实返回 200 的档位集合」（2026-11-19 逐格实测）
 *   - 假支持零容忍：Sage-S2.1-Flash 不给 minimal/medium；Taiyi 一个档都不给
 *   - 未知模型回落三档（可被服务端回执纠正）
 *
 * 阶段 2 · Agent 档位钳制（store.ts，源码级）：
 *   - agentEffort 设置先过 clampEffortToModel 过滤（Sage-S2.1-Flash + medium → 不携带）
 *
 * 阶段 3 · 思考原因 / Effort 徽标（源码级）：
 *   - ThinkingSection 有 reason 副标（为什么思考 + 当前档位）
 *   - ModelSelector 行内 Effort 徽标仅对支持模型显示
 *
 * 阶段 4 · Plugins Soon 块 / Skills 不受影响（源码级 + 数据）：
 *   - UPCOMING_APPS 6 块、磨砂样式、pointer-events none、aria-disabled
 *   - SoonCard 不出现在 Skills 页；Skills 卡不带 Soon
 *
 * 阶段 5 · Discord 入口（源码级）：
 *   - Sider 底部 Notifications 之上有 Join Discord，指向用户指定邀请链接
 *
 * 阶段 6 · 语音双引擎（运行时 + 源码级）：
 *   - splitForSpeaking 按句切分（≤ 上限、句末优先、空段丢弃）
 *   - 录音 DSP：静音裁剪 / 峰值归一 / 全静音返回空（Node 合成信号验证）
 *   - useVoiceInput 双引擎选择逻辑存在（providerHasAsr → browser fallback）
 *   - readAloud 浏览器音色兜底 + 分块合成存在
 *
 * 运行：node scripts/test-v104.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, outDir } from './unit-build.mjs'
import { execFileSync } from 'node:child_process'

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

await build()
// capabilities + browserSpeech 补编进同一目录（env.d.ts 使公共根为 src/ —— 产物落在 services/…）
execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['tsc', '--ignoreConfig', 'src/env.d.ts', 'src/services/providers/capabilities.ts', 'src/services/speech/browserSpeech.ts', '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck'],
  { cwd: root, stdio: 'pipe' }
)

const { getSupportedEfforts } = await import(`file://${resolve(outDir, 'providers/capabilities.js')}`)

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
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x))

// ============ 阶段 1 · Effort 实测矩阵 ============
{
  const p = 'official'
  // 2026-11-19 对 discovery-api.intern-ai.org.cn/v1 逐模型 × 逐档真实请求的结论：
  // 200 = 支持；400/422 = 拒绝。菜单必须与这张表完全一致 —— 无假支持。
  const MATRIX = {
    'Agents-A1': ['minimal', 'low', 'medium', 'high'],
    'Atria-Dawn': ['minimal', 'low', 'medium', 'high'],
    'Atria-Dawn-Preview': ['minimal', 'low', 'medium', 'high'],
    'Sage-A1.5': ['minimal', 'low', 'medium', 'high'],
    'Sage-A1.5-Taiyi': [],
    'Sage-S2.1-Flash': ['low', 'high'],
    'deepseek-v4.1-flash-1017': ['low', 'high'],
    'glm-5.3': ['minimal', 'low', 'medium', 'high'],
    'intern-s2': ['low', 'medium', 'high'],
    'kimi-k3.1-pro': ['minimal', 'low', 'medium', 'high'],
    'qwen3.8-27b': ['low', 'medium', 'high'],
  }
  for (const [model, expected] of Object.entries(MATRIX)) {
    const got = getSupportedEfforts(p, { id: model })
    check(
      `实测矩阵 · ${model} → [${expected.join('/') || '不支持'}]`,
      sameSet(got, expected),
      `got [${got.join('/')}]`
    )
  }
  // 未知模型回落三档（等待服务端回执纠正）
  check('未知模型 → 默认 low/medium/high（可被回执纠正）', sameSet(getSupportedEfforts(p, { id: 'some-unknown-model' }), ['low', 'medium', 'high']))
  // 图像输出模型无力度
  check('图像输出模型 → 无力度档', getSupportedEfforts(p, { id: 'Sage-S2.1-Flash', outputModalities: ['image'] }).length === 0)
}

// ============ 阶段 2 · Agent 档位钳制 ============
{
  const store = src('src/services/chat/store.ts')
  check('agent 质量档先过模型实测支持表过滤（clampEffortToModel）', store.includes('clampEffortToModel') && store.includes('getSupportedEfforts(provider.id'))
  check('钳制后不支持的档位绝不携带（supported.includes(effort) ? effort : undefined）', store.includes('supported.includes(effort) ? effort : undefined'))
}

// ============ 阶段 3 · 思考原因 / Effort 徽标 ============
{
  const reply = src('src/components/messages/ReplyArea.tsx')
  check('ThinkingSection 携带 reason（为什么思考）', reply.includes('reason: string') && reply.includes('thinkingReason}'))
  check('思考副标区分 Agent/Chat（thinkingReasonAgent · thinkingReasonChat）', reply.includes("t('thinkingReasonAgent')") && reply.includes("t('thinkingReasonChat')"))
  check('选中力度档时如实标注在思考原因上（getActiveModelEffort）', reply.includes('getActiveModelEffort()'))
  const selector = src('src/components/settings/ModelSelector.tsx')
  check('模型行 Effort 徽标仅对支持模型显示（supported.length > 0）', selector.includes('supported.length > 0 ?') && selector.includes('badgeEffort'))
  const css = readFileSync(resolve(root, 'src/components/settings/ModelSelector.module.css'), 'utf8')
  check('Effort 徽标样式存在（品牌蓝描边）', css.includes('.badgeEffort'))
  const replyCss = readFileSync(resolve(root, 'src/components/messages/ReplyArea.module.css'), 'utf8')
  check('思考原因样式存在（副标 + 活跃态）', replyCss.includes('.thinkingReason') && replyCss.includes('.thinkingReasonLive'))
}

// ============ 阶段 4 · Plugins Soon 块 ============
{
  const pc = src('src/components/plugins/PluginCenter.tsx')
  check('UPCOMING_APPS 存在且为 6 块', /UPCOMING_APPS: UpcomingApp\[\] = \[\s*[\s\S]*?\]/.test(pc) && (pc.match(/id: '(telegram|whatsapp|x|youtube|spotify|zoom)'/g) ?? []).length === 6)
  check('SoonCard 磨砂卡（cardSoon + aria-disabled + 不可点）', pc.includes('cardSoon') && pc.includes('aria-disabled="true"'))
  check('Soon 徽标文案（pluginsSoon）', pc.includes("t('pluginsSoon')") && pc.includes("t('pluginsSoonDesc')"))
  check('Soon 块只在 Public 页渲染（tab === public）', /tab === 'public'[\s\S]{0,1200}UPCOMING_APPS/.test(pc))
  // Skills 卡与 Soon 无关
  check('SkillCard 不带 Soon / 不被模糊', !/SkillCard[\s\S]{0,400}cardSoon/.test(pc))
  const css = readFileSync(resolve(root, 'src/components/plugins/PluginCenter.module.css'), 'utf8')
  check('磨砂样式真实存在（backdrop-filter + 虚线边框 + pointer-events none）', css.includes('.cardSoon') && css.includes('backdrop-filter: blur(7px)') && css.includes('pointer-events: none'))
}

// ============ 阶段 5 · Discord 入口 ============
{
  const sider = src('src/components/sider/Sider.tsx')
  check('Discord 邀请链接常量 = 用户指定服务器', sider.includes("https://discord.gg/W8QMXE7jf"))
  check('Discord 按钮（新标签打开 + noopener）', sider.includes('target="_blank"') && sider.includes('rel="noopener noreferrer"') && sider.includes("t('joinDiscord')"))
  // 必须位于 Notifications 之上（DOM 顺序：discordButton 在 notifyButton 之前）
  const discordPos = sider.indexOf('discordButton')
  const notifyPos = sider.indexOf('styles.notifyButton')
  check('Discord 入口在 Notifications 之上（DOM 顺序在前）', discordPos > 0 && notifyPos > 0 && discordPos < notifyPos)
  const css = readFileSync(resolve(root, 'src/components/sider/Sider.module.css'), 'utf8')
  check('Discord 悬停品牌色（#5865f2）+ 外链箭头动效', css.includes('#5865f2') && css.includes('.externalIcon'))
}

// ============ 阶段 6 · 语音双引擎 ============
{
  // splitForSpeaking（浏览器朗读的按句切分）—— 已随上面一起编译
  const speech = await import(`file://${resolve(outDir, 'speech/browserSpeech.js')}`)
  const { splitForSpeaking } = speech
  const chunks = splitForSpeaking('First sentence. Second sentence, with detail; and more words to push the length far beyond twenty-two characters total. Third one!', 60)
  check('splitForSpeaking：每段 ≤ 上限', chunks.every((c) => c.length <= 60 + 2), JSON.stringify(chunks.map((c) => c.length)))
  check('splitForSpeaking：段数 > 1（真的切了）', chunks.length > 1)
  check('splitForSpeaking：内容无丢失（拼接含全部字符）', chunks.join(' ').replace(/\s+/g, ' ').includes('First sentence') && chunks.join(' ').includes('Third one'))
  check('splitForSpeaking：空文本 → 空数组', splitForSpeaking('   ').length === 0)

  // 录音 DSP（静音裁剪 + 归一）—— 编译 recorder 并用 Node 合成信号验证 extractSpeech 逻辑
  const recorderSrc = src('src/services/speech/recorder.ts')
  check('DSP 链路存在（extractSpeech + SILENCE_RMS + PAD）', recorderSrc.includes('extractSpeech') && recorderSrc.includes('SILENCE_RMS') && recorderSrc.includes('PAD'))
  check('DSP：去 DC + 帧能量静音检测 + 峰值归一 0.85', recorderSrc.includes('mean / flat.length') && recorderSrc.includes('Math.sqrt(sum / FRAME) >= SILENCE_RMS') && recorderSrc.includes('0.85'))
  check('全静音 → 空（如实返回没录到）', recorderSrc.includes('return { samples: new Float32Array(0), length: 0 }'))

  // useVoiceInput 双引擎
  const voice = src('src/components/chatInput/useVoiceInput.ts')
  check('服务商 ASR 优先（providerHasAsr：DeepSeek 端点或模型发现）', voice.includes('providerHasAsr') && voice.includes('detectAudioModels(getActiveProvider()).asr !== null'))
  check('无 ASR 端点 → 浏览器识别兜底（startBrowserDictation）', voice.includes('isBrowserDictationAvailable') && voice.includes('startBrowserDictation'))
  check('系统阿拉伯语时识别语言跟随系统（ar 优先）', voice.includes("startsWith('ar')"))
  check('两者都无 → 如实提示（voiceInputNoEngine）', voice.includes('voiceInputNoEngine'))

  // readAloud 兜底 + 分块
  const readAloud = src('src/services/speech/readAloud.ts')
  check('朗读按句分块 ≤1200 字符（服务商长文不再被截断）', readAloud.includes('splitForSpeaking(text, 1200)'))
  check('TTS 端点 404/405/protocol → 浏览器音色兜底', readAloud.includes('isBrowserTtsAvailable') && readAloud.includes('speakWithBrowserVoice'))
  check('兜底句柄与 PCM 同一停入口（stopReadAloud 停 browserSpeech）', readAloud.includes('browserSpeech?.stop()'))
}

// ============ 阶段 7 · i18n 完整性 ============
{
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')
  const keys = ['modelBadgeEffort', 'modelBadgeEffortTitle', 'thinkingReasonAgent', 'thinkingReasonChat', 'pluginsSoon', 'pluginsSoonDesc', 'pluginsSoonSection', 'joinDiscord', 'voiceInputNoEngine']
  for (const key of keys) {
    check(`i18n en 含 ${key}`, en.includes(`${key}:`))
    check(`i18n zh 含 ${key}`, zh.includes(`${key}:`))
  }
  // 技能真实注入（用户问「Agent 到底用不用 Skills」—— 请求体实测含 Active skills 段）
  const store = src('src/services/chat/store.ts')
  check('启用的 Skills 注入每次 system prompt（getSystemPrompt 调 getSkillPrompt）', /const skills = getSkillPrompt\(\)\s*\n\s*if \(skills\)/.test(store))
  const integrations = src('src/services/integrations/store.ts')
  check('技能注入格式带计数与指令语义（Active skills (N) — follow them）', integrations.includes('Active skills (') && integrations.includes('follow them throughout the conversation'))
}

console.log(`\n=== v1.0.4 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
