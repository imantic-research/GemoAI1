#!/usr/bin/env node
import { readFileSync } from 'node:fs'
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
  const navSection = siderSrc.slice(siderSrc.indexOf('styles.navSection'), siderSrc.indexOf('historyMenu'))
  ok(navSection.includes("openPage('plugins')") && navSection.includes("page === 'plugins'"), 'N1: Plugins button restored in navSection (above session list)')
  ok(!navSection.includes("openPage('my-gemo')") && !siderSrc.includes('MyGemoIcon'), 'N1: My Gemo fully removed from nav (v1.40.0 user command)')
  ok(siderSrc.includes('PluginsNavIcon') && siderSrc.includes('IconWaypoints'), 'N1: Plugins keeps the Lucide Waypoints icon (user-specified, v9.7.0)')
  ok(siderSrc.includes('navItemActive'), 'N1: page-following active highlight wiring present')
  ok(siderSrc.includes('closeMobileSider()'), 'N1: mobile drawer closes after nav')

  const menuSrc = read('src/components/sider/SiderModeMenu.tsx')
  ok(!menuSrc.includes('destRow') && !menuSrc.includes('destSection'), 'N1: destination rows removed from the mode dropdown')
  ok(!menuSrc.includes('PLUGINS_GLYPH') && !menuSrc.includes('MYGEMO_GLYPH') && !menuSrc.includes('const Glyph'), 'N1: dropdown glyph helpers removed with the rows')
  ok(!menuSrc.includes("openPage("), 'N1: mode dropdown has zero page navigation (modes only)')
  ok(menuSrc.includes('role="listbox"') && menuSrc.includes('role="option"'), 'N1: mode card keeps listbox semantics')

  const menuCss = read('src/components/sider/SiderModeMenu.module.css')
  ok(!menuCss.includes('.destRow') && !menuCss.includes('.destSection'), 'N1: destination CSS retired')

  const siderCss = read('src/components/sider/Sider.module.css')
  ok(siderCss.includes('.navItem') && siderCss.includes('.navIcon') && siderCss.includes('.navLabel'), 'N1: sidebar nav item styling back in service')
}

{
  const anchoredSrc = read('src/components/base/anchored.ts')
  ok(anchoredSrc.includes('export const anchoredFloatingStyle'), 'N2: shared measured-then-visible style helper exported')
  ok(anchoredSrc.includes("visibility: position ? 'visible' : 'hidden'"), 'N2: floating layers are hidden until positioned')
  ok(anchoredSrc.includes('rect.width === 0 && rect.height === 0'), 'N2: zero-size anchor guard in place')
  ok(anchoredSrc.includes('updateRef.current()'), 'N2: one-frame retry calls the fresh measurement through a stable ref')

  const mentions = read('src/components/chatInput/Mentions.tsx')
  ok((mentions.match(/anchoredFloatingStyle\(position\)/g) ?? []).length === 1, 'N2: + Tools Popover uses the helper (PluginToolsPopover removed in v1.41.0)')
  ok(mentions.includes('if (position === null || tools.length === 0) {\n    return null\n  }'), 'N2: @ palette renders nothing until measured (equivalent guard)')
  const select = read('src/components/base/Select.tsx')
  ok(select.includes('anchoredFloatingStyle(position)'), 'N2: Select dropdown (model menu etc.) uses the helper')
  const menu = read('src/components/base/Menu.tsx')
  ok(menu.includes('anchoredFloatingStyle(position)'), 'N2: Menu popover uses the helper')
  const modeMenu = read('src/components/sider/SiderModeMenu.tsx')
  ok(modeMenu.includes('anchoredFloatingStyle(position)'), 'N2: sidebar mode dropdown uses the helper')

  ok(anchoredSrc.includes('externalAnchor ?? internalRef'), 'N2: external anchor precedence preserved (v1.22.3 root fix)')
  ok(mentions.includes("{ anchor, side: 'top', align: 'start', offset: 8"), 'N2: + popover still anchored to the real + button')
}

{
  const pkg = JSON.parse(read('package.json'))
  ok(pkg.version === '1.49.0', 'N3: package.json version matches the current release (1.49.0)')
  ok(typeof pkg.scripts['test:v1224'] === 'string', 'N3: test:v1224 wired into package.json')
  const arabic = /[\u0600-\u06FF]/
  const zh = read('src/i18n/zh.ts')
  ok(!arabic.test(zh), 'N3: zh dictionary stays 100% Chinese')
  const en = read('src/i18n/en.ts')
  ok(en.includes("modeNameChat: 'Chat'") && en.includes("modeNameWork: 'Work'"), 'N3: Chat/Work naming intact')
  ok(en.includes("navPlugins: 'Skills Center'") && !en.includes('navMyGemo'), 'N3: nav labels intact in en (Skills Center naming, My Gemo entries removed v1.40.0)')
  ok(zh.includes('navPlugins: ') && !zh.includes('navMyGemo'), 'N3: nav labels intact in zh')
  ok(read('scripts/e2e-v1224-mimo-live.mjs').includes('REAL IMAGE UNDERSTANDING'), 'N3: live MiMo E2E (real vision) shipped with the release')
}

console.log(`\n=== v1.22.4 restore-nav & popover-precision gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
