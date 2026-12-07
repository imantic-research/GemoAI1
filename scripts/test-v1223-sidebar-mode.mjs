#!/usr/bin/env node
/**
 * Gemo v1.22.3 gate — 「侧栏模式选择器 · 无模糊浮层 · 定位修复 · Eye 退役」
 *
 * v1.22.4 更新（用户命令「رجعهم وين كانوا مع ايقوناتهم」）：Plugins / My Gemo
 * 两枚主导航按钮连同各自图标回到侧栏原位 —— 所有权断言同步翻转：
 * 侧栏正文 = 导航按钮 + 会话列表；模式下拉 = 纯模式卡（无目的地行）。
 *
 * 本轮全部来自用户最新指令（阿拉伯语原话逐条对应）：
 *  S1  「في سايد بار نفس تصميم شات جيبتي في صور — اختار Work and chat」：
 *      模式选择器迁居侧栏顶部（ChatGPT 同款胶囊），侧栏主导航两枚按钮迁入下拉；
 *  S2  「نفس تصميم لي موجود في صوره بي دقه — نفس مافي ايقونات فيه」：
 *      下拉 = 参考图同构（品牌名+着色模式名+chevron 胶囊；浅灰内嵌卡 + 着色大字
 *      模式名 + 灰描述 + 深勾；卡片下两行图标目的地 = 真实页面入口）；
 *  S3  「صلح مكان فتحها بي دقه — ليش مخربين تبع + لما تضغط و تفتح」：
 *      anchored 钩子支持外部锚点 ref；+ Popover 的锚点真正绑定到 + 按钮
 *      （旧实现内部 anchorRef 无人绑定 → position 恒 null → 浮层掉到 body 末尾）；
 *  S4  「زيل ضبابيه — زيل ضبابيه منها」：Cloud Blur Reveal 整体退役 ——
 *      backdrop-blur 玻璃底、模糊关键帧、云雾 ::before 全部移除（纯色浮层）；
 *  S5  「زيله من صندوق ارسال غير مكانه」：发送框不再承载模式控件
 *      （ModeSelector 文件删除，ChatInput 无模式入口残留）；
 *  S6  「تبع وين اختار موديل — تبع عين تلك زيلها」：模型菜单 Eye 徽章移除
 *      （视觉证据瀑布引擎逻辑不受影响）；visionBadgeLabel 键退役；
 *  S7  版本契约：package.json 1.22.3；zh 词典保持 100% 中文。
 *
 * 运行：node scripts/test-v1223-sidebar-mode.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

let passed = 0
let failed = 0
const ok = (cond, label) => {
  if (cond) {
    console.log(`PASS  ${label}`)
    passed += 1
  } else {
    console.log(`FAIL  ${label}`)
    failed += 1
  }
}

// ---------- S1: 模式选择器迁居侧栏顶部 ----------
{
  const siderSrc = read('src/components/sider/Sider.tsx')
  // v1.53.0（أمر المستخدم «شات وأجنت في محادثة واحدة بلا اختيار مسبق» + «في السلايدر
  // تزيل تبع اختيار بين Work and Chat»）：مبدّل الوضع حُذف نهائيًّا — لم يبقَ سوى
  // الشعار، والقرار من نص الطلب في engineRouting.
  ok(!siderSrc.includes('SiderModeMenu'), 'S1: mode pill removed from the sidebar (v1.53.0)')
  ok(!siderSrc.includes('modeSelectorLabel'), 'S1: no mode selector trigger remains')
  ok(siderSrc.includes("styles.appName"), 'S1: brand wordmark stays in the brand row')
  // v1.40.0（用户命令）：My Gemo 页面与导航整体移除 —— 只保留 Skills Center 导航
  ok(siderSrc.includes("page === 'plugins'") && !siderSrc.includes("page === 'my-gemo'") && !siderSrc.includes('MyGemo'), 'S1: Skills Center nav present, My Gemo fully removed (v1.40.0)')
  ok(siderSrc.includes('IconWaypoints') && siderSrc.includes('PluginsNavIcon'), 'S1: Plugins keeps its Lucide Waypoints icon')
  ok(siderSrc.includes('navItemActive'), 'S1: nav active wiring present (page-following highlight)')
  ok(siderSrc.includes('<div className={styles.navSection}'), 'S1: session list keeps its scroll container')

  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  ok(existsSync(resolve(root, 'src/components/sider/SiderModeMenu.tsx')), 'S1: SiderModeMenu.tsx exists')
  ok(existsSync(resolve(root, 'src/components/sider/SiderModeMenu.module.css')), 'S1: SiderModeMenu.module.css exists')
  // v1.22.4：下拉不再承载目的地行（不是模式菜单的东西）
  ok(!menuSrc.includes("openPage('plugins')") && !menuSrc.includes("openPage('my-gemo')"), 'S1: dropdown no longer hosts Plugins / My Gemo (restored to sidebar)')
  ok(!menuSrc.includes('PLUGINS_GLYPH') && !menuSrc.includes('destRow'), 'S1: destination rows removed from the mode menu')
}

// ---------- S2: ChatGPT 参考图同构 ----------
{
  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  const menuCss = read('src/components/sider/SiderModeMenu.module.css')
  // 胶囊：品牌名 + 着色模式名 + chevron（参考图「ChatGPT Work ▾」同构）
  // v1.47.0（用户命令：Gemo 品牌字与 Chat/Work 选择分离，外框移除）—— 品牌字独立成行内文本
  ok(menuSrc.includes('styles.brandWord}>{t(\'appName\')}') && !menuSrc.includes('triggerBrand'), 'S2: brand word standalone from the mode pill')
  ok(menuSrc.includes('styles.triggerMode'), 'S2: trigger shows the colored current mode name')
  ok(menuSrc.includes('ChevronDownIcon'), 'S2: trigger carries the chevron (same icon as reference)')
  // 模式卡：着色大字模式名 + 灰描述 + 深勾（勾不随模式名着色 —— 参考图同款）
  ok(menuSrc.includes('styles.modeCard'), 'S2: inset light-gray mode card (reference structure)')
  ok(menuSrc.includes('styles.modeName') && menuSrc.includes('styles.modeDesc'), 'S2: mode rows = name + description (reference rows)')
  ok(menuSrc.includes('styles.rowCheck') && menuCss.includes('color: var(--dsw-alias-label-primary)'), 'S2: checkmark follows label color, not the mode tint')
  ok(menuCss.includes('color: #3964fe') || menuCss.includes('.toneChat'), 'S2: Chat keeps the brand blue')
  ok(menuCss.includes('--gemo-mode-accent') || menuCss.includes('.toneWork'), 'S2: Work keeps the engine accent')
  // 交互：listbox 语义 + 悬停只高亮 + 显式提交
  ok(menuSrc.includes('role="listbox"') && menuSrc.includes('role="option"'), 'S2: modes are a listbox of options')
  ok(menuSrc.includes('onMouseEnter={() => setHighlight(index)}'), 'S2: hover only moves the highlight (never commits)')
  ok(menuSrc.includes('const commit =') && menuSrc.includes('setOpen(false)'), 'S2: commit only on click / Enter')
  ok(menuSrc.includes('playSound(') && menuSrc.includes("playSound('mode')"), 'S2: mode switch keeps the sound cue')
  ok(menuSrc.includes('setDraftAgent(sessionId, next') && menuSrc.includes('setSessionEngineMode(sessionId, next)'), 'S2: commit writes the same truth as the composer did')
  ok(menuSrc.includes("useDrafts((state) => (state.drafts.get(null) ?? EMPTY_DRAFT).agent)"), 'S2: new-chat truth reads the null-key draft (composer contract)')
  ok(menuSrc.includes("state.activeId"), 'S2: session truth reads activeId (composer contract)')
}

// ---------- S3: 浮层定位修复（+ 菜单开错位置的根因） ----------
{
  const anchoredSrc = read('src/components/base/anchored.ts')
  ok(anchoredSrc.includes('anchor?: RefObject<HTMLElement | null> | MutableRefObject<HTMLElement | null>'), 'S3: anchored hook accepts an external anchor ref')
  ok(anchoredSrc.includes('externalAnchor ?? internalRef'), 'S3: external anchor takes precedence over the internal ref')
  // 根因之二：maxHeight 分支旧实现只返回 right —— 按 left 渲染的消费方（+ Popover、
  // 侧栏模式菜单）完全没有水平定位。现在统一走 alignLeft（语义与无 maxHeight 分支一致）。
  ok(anchoredSrc.includes('left: alignLeft(rect, width, align, alignOffset)'), 'S3: maxHeight branch also aligns horizontally via left (right-only legacy removed)')

  const mentionsSrc = read('src/components/chatInput/Mentions.tsx')
  ok(mentionsSrc.includes('{ anchor, side: \'top\', align: \'start\', offset: 8'), 'S3: Plus Tools Popover binds the real + button as its anchor')
  ok(mentionsSrc.includes('anchor: React.RefObject<HTMLButtonElement | null>'), 'S3: popover keeps receiving the + button ref from the composer')

  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  ok(menuSrc.includes('ref={anchorRef}'), 'S3: mode pill binds the hook-owned anchorRef (position can never be orphaned)')
  ok(menuSrc.includes("side: 'bottom', align: 'start', offset: 6"), 'S3: dropdown opens downward from the pill (reference place)')
}

// ---------- S3.5: 新对话引擎模式跨刷新持久（侧栏胶囊是全局控件） ----------
{
  const draftsSrc = read('src/services/chat/drafts.ts')
  ok(draftsSrc.includes("const NEW_CHAT_AGENT_KEY = 'chat-demo:new-chat-agent'"), 'S3.5: new-chat engine flag has a localStorage key')
  ok(draftsSrc.includes('storeNewChatAgent(agent)'), 'S3.5: setDraftAgent(null, …) persists the flag')
  ok(draftsSrc.includes('if (readStoredNewChatAgent())'), 'S3.5: boot replays the stored flag into the null draft')
  ok(draftsSrc.includes('drafts.set(null, { ...EMPTY_DRAFT, agent: true })'), 'S3.5: replay seeds the null draft with agent=true (composer + pill both read it)')
}

// ---------- S4: 模糊退役（زيل ضبابيه） ----------
{
  const mentionsCss = read('src/components/chatInput/Mentions.module.css')
  ok(!mentionsCss.includes('backdrop-filter'), 'S4: palette has no backdrop blur (solid surface)')
  ok(!mentionsCss.includes('blur('), 'S4: zero blur() filters in the palette styles')
  ok(!mentionsCss.includes('::before'), 'S4: cloud-fog pseudo element removed')
  ok(!mentionsCss.includes('palette-cloud'), 'S4: Cloud Blur Reveal keyframes retired')
  ok(mentionsCss.includes('palette-pop-in') && mentionsCss.includes('palette-pop-out'), 'S4: clean fade/rise keyframes in place')
  ok(mentionsCss.includes('background: var(--dsw-alias-bg-elevated, #fff)'), 'S4: opaque elevated surface (nothing bleeds through)')
  ok(mentionsCss.includes('animation: palette-pop-in 0.19s'), 'S4: plugin popover uses the real keyframes (dead palette-in reference fixed)')

  const menuCss = read('src/components/sider/SiderModeMenu.module.css')
  ok(!menuCss.includes('backdrop-filter') && !menuCss.includes('blur('), 'S4: mode dropdown is blur-free too')
}

// ---------- S5: 发送框不再承载模式控件（زيله من صندوق ارسال غير مكانه） ----------
{
  ok(!existsSync(resolve(root, 'src/components/chatInput/ModeSelector.tsx')), 'S5: composer ModeSelector.tsx deleted')
  ok(!existsSync(resolve(root, 'src/components/chatInput/ModeSelector.module.css')), 'S5: composer ModeSelector.module.css deleted')
  const chatInputSrc = read('src/components/chatInput/ChatInput.tsx')
  ok(!chatInputSrc.includes('ModeSelector'), 'S5: ChatInput has zero mode-selector references')
  ok(!chatInputSrc.includes('setSessionEngineMode'), 'S5: engine-mode writes live in the sidebar now')
  ok(!chatInputSrc.includes('playSound'), 'S5: mode sound moved with the control')
  ok(chatInputSrc.includes('styles.agentMode'), 'S5: Work accent border on the composer is preserved (visual continuity)')
  ok(chatInputSrc.includes('agentPressed'), 'S5: composer still knows the engine for visuals/sends')
}

// ---------- S6: 模型菜单 Eye 退役（تبع عين تلك زيلها） ----------
// v1.43.0：旧 settings/ModelSelector.tsx 已随「唯一选择器」从根退役 ——
// 本段断言迁移到唯一存活的 ModelSelectorTop（同样的契约：无 Eye、无视觉徽章、
// 思考开关在、诚实拒答态在）。
{
  const modelSrc = read('src/components/session/ModelSelectorTop.tsx')
  ok(!/import \{[^}]*\bEye\b[^}]*\} from 'lucide-react'/.test(modelSrc), 'S6: Eye icon no longer imported (active selector)')
  ok(!modelSrc.includes('visionEvidenceOf'), 'S6: no vision badge lookup in the model menu')
  ok(!modelSrc.includes('visionBadgeLabel'), 'S6: no vision badge label in the model menu')
  ok(modelSrc.includes('setThinking'), 'S6: thinking toggle preserved (unified DeepThink row)')

  const en = read('src/i18n/en.ts')
  const zh = read('src/i18n/zh.ts')
  ok(!en.includes('visionBadgeLabel') && !zh.includes('visionBadgeLabel'), 'S6: visionBadgeLabel key retired from both dictionaries')
  // 证据瀑布本体不受影响 —— 引擎照常用 visionEvidenceOf
  const engineSrc = read('src/services/chat/store/engine.ts')
  ok(engineSrc.includes('visionEvidenceOf'), 'S6: engine vision waterfall untouched (badge removal only)')
  const registrySrc = read('src/services/providers/capabilityRegistry.ts')
  ok(registrySrc.includes('export const visionEvidenceOf') || registrySrc.includes('visionEvidenceOf'), 'S6: capability registry still exports the evidence API')
}

// ---------- S7: 版本与词典契约 ----------
{
  const pkg = JSON.parse(read('package.json'))
  ok(pkg.version === '1.49.0', 'S7: package.json version matches the current release (1.49.0)')
  const arabic = /[\u0600-\u06FF]/
  const zh = read('src/i18n/zh.ts')
  ok(!arabic.test(zh), 'S7: zh dictionary stays 100% Chinese')
  const en = read('src/i18n/en.ts')
  ok(en.includes("modeNameChat: 'Chat'") && en.includes("modeNameWork: 'Work'"), 'S7: Chat/Work naming intact')
  ok(en.includes("modeDescWork: 'For getting work done'"), 'S7: Work subtitle mirrors the reference wording')
  ok(zh.includes('modeSelectorLabel:'), 'S7: mode menu label present in zh')
}

console.log(`\n=== v1.22.3 Sidebar-mode & blur-free gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
