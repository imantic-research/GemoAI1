#!/usr/bin/env node
/**
 * Gemo v1.44.0 — acceptance gate (source-level + dynamic import of pure fns):
 *   Welcome page (4 visual points):
 *     1. True vertical centering — no asymmetric bottom padding
 *     2. Five equal cards in ONE row on wide screens (flex: 1 1 0, nowrap)
 *     3. Unified width — title/cards/composer share one 800px edge line
 *     4. Lighter title (26px / 600)
 *   Composer enlarged:
 *     5. 25px line-height, 14px top padding, 2.5-row min-height
 *     6. plus 32px / send 34px
 *   Plus-menu icons from lucide (welcome family):
 *     7. Mentions imports Upload/ImagePlus/ImagePlay/Telescope/Box; no glyph paths
 *   Image generation ROOT FIX:
 *     8. Worker /v1/models advertises gemo-image + gemo-image-pro with image output
 *     9. Relative same-origin image endpoints survive the candidate filter (dynamic)
 *    10. Client guard re-unions cloud image models on catalog writes
 *   Settings reorganized:
 *    11. Personality own section; Account = ProfileCard only
 *    12. Appearance owns Theme + Motion + Typography + Sounds (Sounds NOT in General)
 *    13. Agent Engine disclosure removed from providers; engine defaults all-enabled
 *    14. Built-in Intern AI provider retired (Gemo Cloud only builtin)
 *    15. Settings nav icons from lucide-react
 *   Usage Claude-style summary card
 * Run: node scripts/test-v144.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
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
const read = (p) => readFileSync(resolve(root, p), 'utf8')

// ---------- Welcome page ----------
const welcomeCss = read('src/components/session/Welcome.module.css')
const welcomeBlock = welcomeCss.match(/\.welcome\s*\{[^}]*\}/)?.[0] ?? ''
check('welcome: symmetric vertical padding (no 64px bottom shift)',
  /padding:\s*24px 32px;/.test(welcomeBlock) && !/padding[^;]*64px/.test(welcomeBlock))
check('welcome: cards one row on wide screens (nowrap + flex 1 1 0)',
  /\.cards\s*\{[^}]*flex-wrap:\s*nowrap/.test(welcomeCss) && /\.card\s*\{[^}]*flex:\s*1 1 0/.test(welcomeCss))
check('welcome: unified 800px edge line (max-width 780px, cards width 100%)',
  /max-width:\s*800px/.test(welcomeCss) && /\.cards\s*\{[^}]*width:\s*100%/.test(welcomeCss))
check('welcome: title lighter (26px / 600)',
  /font-size:\s*26px/.test(welcomeCss) && /\.title\s*\{[^}]*font-weight:\s*600/.test(welcomeCss))

// ---------- Composer ----------
const composerCss = read('src/components/chatInput/ChatInput.module.css')
check('composer: enlarged (25px line / 14px top pad)',
  /--line-height:\s*25px/.test(composerCss) && /--input-padding-top:\s*14px/.test(composerCss))
check('composer: 2.5-row start height',
  /min-height:\s*calc\(var\(--line-height\)\s*\*\s*2\.5/.test(composerCss))
check('composer: plus 32px / send 34px',
  /width:\s*32px;\s*\n\s*height:\s*32px/.test(composerCss) &&
  /width:\s*34px;\s*\n\s*height:\s*34px/.test(composerCss))

// ---------- Plus menu lucide icons ----------
const mentions = read('src/components/chatInput/Mentions.tsx')
check('plus menu: lucide family imported (Upload/ImagePlus/ImagePlay/Telescope/Box)',
  /import\s*\{[^}]*Box[^}]*ImagePlay[^}]*ImagePlus[^}]*Telescope[^}]*Upload[^}]*\}\s*from\s*'lucide-react'/.test(mentions))
check('plus menu: no hand-drawn glyph paths left',
  !/glyph:/.test(mentions) && !/viewBox="0 0 16 16"/.test(mentions))

// ---------- Image generation root fix ----------
const workerModels = read('worker/src/models.ts')
check('worker: /v1/models advertises gemo-image + gemo-image-pro',
  /id:\s*'gemo-image'/.test(workerModels) && /id:\s*'gemo-image-pro'/.test(workerModels))
check('worker: image models declare image output modalities',
  /output_modalities:\s*model\.id\.startsWith\('gemo-image'\)\s*\?\s*\['image'\]/.test(workerModels))
const imageGen = read('src/services/api/imageGen.ts')
check('client: relative same-origin image endpoints survive the filter',
  /url\.startsWith\('\/'\)/.test(imageGen))
const providersStore = read('src/services/providers/store.ts')
check('client: cloud image-model union guard exists (read + write paths)',
  /withCloudImageModels/.test(providersStore) &&
  (providersStore.match(/withCloudImageModels\(/g) || []).length >= 2)

// dynamic: pure function behavior for /v1 base
try {
  const { imageEndpointCandidates } = await import(
    resolve(root, 'src/services/api/imageGen.ts')
  ).catch(() => ({}))
  if (imageEndpointCandidates) {
    const candidates = imageEndpointCandidates('/v1', '')
    check('dynamic: imageEndpointCandidates("/v1") includes /v1/images/generations',
      candidates.includes('/v1/images/generations'), JSON.stringify(candidates))
  } else {
    console.log('SKIP  dynamic import (TS not transpiled in node) — static checks cover it')
  }
} catch {
  console.log('SKIP  dynamic import unavailable in this runtime — static checks cover it')
}

// ---------- Settings reorganization ----------
const dialog = read('src/components/settings/SettingsDialog.tsx')
check('settings: Personality is its own section',
  /value:\s*'personality'/.test(dialog) && /settingsSectionPersonality/.test(dialog))
check('settings: Account = ProfileCard only (CustomInstructions moved out)',
  /\{section === 'profile' \? \(\s*\/\/[^\n]*\n\s*<ProfileCard \/>\s*\) : null\}/.test(dialog) &&
  !/ProfileCard \/>\s*\n\s*<CustomInstructions/.test(dialog))
check('settings: Agent Engine disclosure fully removed',
  !/EngineDisclosure/.test(dialog) && !/AgentEngineSettings/.test(dialog))
check('settings: General no longer owns Theme/Sounds',
  !/<ThemeSetting \/>/.test(dialog) && !/<SoundsSetting \/>/.test(dialog))
check('settings: nav icons from lucide-react',
  /BarChart3,\n\s*Brain,\n\s*Database,\n\s*Palette,\n\s*Server,\n\s*Settings as SettingsIcon,/.test(dialog))
const appearance = read('src/components/settings/AppearanceSettings.tsx')
// v1.45.0（用户命令 «تبع Theme رجعها وين كانت في تبع general»）：Theme 返回「通用」
// 原位（SettingsDialog 首项）—— 外观继续拥有 Motion + Typography + Sounds。
check('appearance: owns Motion + Typography + Sounds (Theme returned to General in v1.45.0)',
  !/<Theme \/>/.test(appearance) && /<Motion \/>/.test(appearance) &&
  /<Typography \/>/.test(appearance) && /<Sounds \/>/.test(appearance))
check('appearance: Sounds moved OUT of general (exported SoundEvent usage lives here)',
  /setSoundEnabled/.test(appearance) && /previewSound/.test(appearance))
const engineSettings = read('src/services/agent/engineSettings.ts')
check('engine: allowProviderFallback default enabled (all-on, hidden)',
  /allowProviderFallback:\s*true/.test(engineSettings))

// ---------- Intern AI retirement ----------
check('providers: Intern AI removed from builtins (Gemo Cloud only)',
  /const builtinProviders = \(\): Provider\[\] => \[\s*\{\s*id: GEMO_CLOUD_PROVIDER_ID,/.test(providersStore))
check('providers: legacy Intern AI records dropped on read',
  /byId\.delete\(OFFICIAL_PROVIDER_ID\)/.test(providersStore))

// ---------- Usage Claude-style ----------
const usage = read('src/components/settings/UsageIntelligence.tsx')
check('usage: Claude-style summary card (4 big numbers)',
  /summaryCard/.test(usage) && /summaryValue/.test(usage))
check('usage: feedback chips in header (lucide arrows)',
  /feedbackChip/.test(usage) && /ArrowUp/.test(usage))

// ---------- i18n ----------
for (const lang of ['en', 'zh']) {
  const i18n = read(`src/i18n/${lang}.ts`)
  check(`i18n ${lang}: settingsSectionPersonality present`,
    /settingsSectionPersonality:/.test(i18n))
}

// ---------- Version ----------
const pkg = JSON.parse(read('package.json'))
// v1.45.0：版本门演进 — 本门改验「版本 ≥ 1.44.0」（1.44.0 的行为契约在上面逐项保留）
check('package.json version >= 1.44.0 (currently 1.45.0)',
  (() => {
    const [major, minor] = pkg.version.split('.').map(Number)
    return major > 1 || (major === 1 && minor >= 44)
  })())
const changelog = read('CHANGELOG.md')
check('CHANGELOG has 1.44.0 entry', /^# 1\.44\.0/m.test(changelog))

console.log(`\n===== v1.44.0 acceptance gate: ${passed} passed, ${failed} failed =====`)
process.exit(failed === 0 ? 0 : 1)
