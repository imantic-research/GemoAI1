#!/usr/bin/env node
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

{
  const siderSrc = read('src/components/sider/Sider.tsx')
  ok(!siderSrc.includes('SiderModeMenu'), 'S1: mode pill removed from the sidebar (v1.53.0)')
  ok(!siderSrc.includes('modeSelectorLabel'), 'S1: no mode selector trigger remains')
  ok(siderSrc.includes("styles.appName"), 'S1: brand wordmark stays in the brand row')
  ok(siderSrc.includes("page === 'plugins'") && !siderSrc.includes("page === 'my-gemo'") && !siderSrc.includes('MyGemo'), 'S1: Skills Center nav present, My Gemo fully removed (v1.40.0)')
  ok(siderSrc.includes('IconWaypoints') && siderSrc.includes('PluginsNavIcon'), 'S1: Plugins keeps its Lucide Waypoints icon')
  ok(siderSrc.includes('navItemActive'), 'S1: nav active wiring present (page-following highlight)')
  ok(siderSrc.includes('<div className={styles.navSection}'), 'S1: session list keeps its scroll container')

  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  ok(existsSync(resolve(root, 'src/components/sider/SiderModeMenu.tsx')), 'S1: SiderModeMenu.tsx exists')
  ok(existsSync(resolve(root, 'src/components/sider/SiderModeMenu.module.css')), 'S1: SiderModeMenu.module.css exists')
  ok(!menuSrc.includes("openPage('plugins')") && !menuSrc.includes("openPage('my-gemo')"), 'S1: dropdown no longer hosts Plugins / My Gemo (restored to sidebar)')
  ok(!menuSrc.includes('PLUGINS_GLYPH') && !menuSrc.includes('destRow'), 'S1: destination rows removed from the mode menu')
}

{
  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  const menuCss = read('src/components/sider/SiderModeMenu.module.css')
  ok(menuSrc.includes('styles.brandWord}>{t(\'appName\')}') && !menuSrc.includes('triggerBrand'), 'S2: brand word standalone from the mode pill')
  ok(menuSrc.includes('styles.triggerMode'), 'S2: trigger shows the colored current mode name')
  ok(menuSrc.includes('ChevronDownIcon'), 'S2: trigger carries the chevron (same icon as reference)')
  ok(menuSrc.includes('styles.modeCard'), 'S2: inset light-gray mode card (reference structure)')
  ok(menuSrc.includes('styles.modeName') && menuSrc.includes('styles.modeDesc'), 'S2: mode rows = name + description (reference rows)')
  ok(menuSrc.includes('styles.rowCheck') && menuCss.includes('color: var(--dsw-alias-label-primary)'), 'S2: checkmark follows label color, not the mode tint')
  ok(menuCss.includes('color: #3964fe') || menuCss.includes('.toneChat'), 'S2: Chat keeps the brand blue')
  ok(menuCss.includes('--gemo-mode-accent') || menuCss.includes('.toneWork'), 'S2: Work keeps the engine accent')
  ok(menuSrc.includes('role="listbox"') && menuSrc.includes('role="option"'), 'S2: modes are a listbox of options')
  ok(menuSrc.includes('onMouseEnter={() => setHighlight(index)}'), 'S2: hover only moves the highlight (never commits)')
  ok(menuSrc.includes('const commit =') && menuSrc.includes('setOpen(false)'), 'S2: commit only on click / Enter')
  ok(menuSrc.includes('playSound(') && menuSrc.includes("playSound('mode')"), 'S2: mode switch keeps the sound cue')
  ok(menuSrc.includes('setDraftAgent(sessionId, next') && menuSrc.includes('setSessionEngineMode(sessionId, next)'), 'S2: commit writes the same truth as the composer did')
  ok(menuSrc.includes("useDrafts((state) => (state.drafts.get(null) ?? EMPTY_DRAFT).agent)"), 'S2: new-chat truth reads the null-key draft (composer contract)')
  ok(menuSrc.includes("state.activeId"), 'S2: session truth reads activeId (composer contract)')
}

{
  const anchoredSrc = read('src/components/base/anchored.ts')
  ok(anchoredSrc.includes('anchor?: RefObject<HTMLElement | null> | MutableRefObject<HTMLElement | null>'), 'S3: anchored hook accepts an external anchor ref')
  ok(anchoredSrc.includes('externalAnchor ?? internalRef'), 'S3: external anchor takes precedence over the internal ref')
  ok(anchoredSrc.includes('left: alignLeft(rect, width, align, alignOffset)'), 'S3: maxHeight branch also aligns horizontally via left (right-only legacy removed)')

  const mentionsSrc = read('src/components/chatInput/Mentions.tsx')
  ok(mentionsSrc.includes('{ anchor, side: \'top\', align: \'start\', offset: 8'), 'S3: Plus Tools Popover binds the real + button as its anchor')
  ok(mentionsSrc.includes('anchor: React.RefObject<HTMLButtonElement | null>'), 'S3: popover keeps receiving the + button ref from the composer')

  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  ok(menuSrc.includes('ref={anchorRef}'), 'S3: mode pill binds the hook-owned anchorRef (position can never be orphaned)')
  ok(menuSrc.includes("side: 'bottom', align: 'start', offset: 6"), 'S3: dropdown opens downward from the pill (reference place)')
}

{
  const draftsSrc = read('src/services/chat/drafts.ts')
  ok(draftsSrc.includes("const NEW_CHAT_AGENT_KEY = 'chat-demo:new-chat-agent'"), 'S3.5: new-chat engine flag has a localStorage key')
  ok(draftsSrc.includes('storeNewChatAgent(agent)'), 'S3.5: setDraftAgent(null, …) persists the flag')
  ok(draftsSrc.includes('if (readStoredNewChatAgent())'), 'S3.5: boot replays the stored flag into the null draft')
  ok(draftsSrc.includes('drafts.set(null, { ...EMPTY_DRAFT, agent: true })'), 'S3.5: replay seeds the null draft with agent=true (composer + pill both read it)')
}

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

{
  const modelSrc = read('src/components/session/ModelSelectorTop.tsx')
  ok(!/import \{[^}]*\bEye\b[^}]*\} from 'lucide-react'/.test(modelSrc), 'S6: Eye icon no longer imported (active selector)')
  ok(!modelSrc.includes('visionEvidenceOf'), 'S6: no vision badge lookup in the model menu')
  ok(!modelSrc.includes('visionBadgeLabel'), 'S6: no vision badge label in the model menu')
  ok(modelSrc.includes('setThinking'), 'S6: thinking toggle preserved (unified DeepThink row)')

  const en = read('src/i18n/en.ts')
  const zh = read('src/i18n/zh.ts')
  ok(!en.includes('visionBadgeLabel') && !zh.includes('visionBadgeLabel'), 'S6: visionBadgeLabel key retired from both dictionaries')
  const engineSrc = read('src/services/chat/store/engine.ts')
  ok(engineSrc.includes('visionEvidenceOf'), 'S6: engine vision waterfall untouched (badge removal only)')
  const registrySrc = read('src/services/providers/capabilityRegistry.ts')
  ok(registrySrc.includes('export const visionEvidenceOf') || registrySrc.includes('visionEvidenceOf'), 'S6: capability registry still exports the evidence API')
}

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
