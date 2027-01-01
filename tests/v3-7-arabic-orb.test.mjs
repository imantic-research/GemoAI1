#!/usr/bin/env node
// v3.7.0 contract tests — Arabic typography, AI face (ThinkingOrb), sliding
// Segmented control, composer surface that fades instead of a drawn line.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('v3.7.0 «الخط العربي كبير جداً»: Arabic has its own bundled font and RTL typography tokens', () => {
  const fonts = read('src/app/fonts.css')
  assert.ok(fonts.includes("font-family: 'Noto Sans Arabic'"), 'Arabic font-face declared')
  assert.ok(/noto-sans-arabic\.woff2/.test(fonts), 'self-hosted, no third-party font CDN')
  assert.ok(/font-display: swap/.test(fonts), 'text stays visible while the font loads')
  assert.ok(/unicode-range:\s*U\+0600-06FF/.test(fonts), 'Arabic subset only — Latin stays DM Sans')
  const theme = read('src/app/theme.css')
  assert.ok(theme.includes("'DM Sans', 'Noto Sans Arabic', system-ui"), 'Arabic font sits right after DM Sans in the default stack')
  for (const token of ['rtl-base', 'rtl-h1', 'rtl-h2', 'rtl-h3', 'rtl-table', 'rtl-table-head']) {
    assert.ok(theme.includes(`--dsw-font-markdown-${token}:`), `theme defines --dsw-font-markdown-${token}`)
  }
  assert.ok(theme.includes('--dsw-font-markdown-rtl-base: 400 15px/26px'), 'Arabic body is 15/26 vs Latin 16/28')
  const appearance = read('src/app/appearance.ts')
  assert.ok(appearance.includes("const ARABIC_FONT = `'Noto Sans Arabic'`"), 'every font choice keeps the Arabic fallback')
  assert.ok(appearance.includes("'--dsw-font-markdown-rtl-base'") && appearance.includes('arFont('), 'RTL tokens follow the density scale at runtime')
})

test('v3.7.0: RTL markdown drops negative letter-spacing, tightens leading and margins', () => {
  const css = read('src/components/markdown/markdown.css')
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
  const rtl = strip(css.slice(css.indexOf('.ds-markdown:dir(rtl) {')))
  assert.ok(rtl.length > 0, 'RTL typography block exists')
  assert.ok(/\.ds-markdown:dir\(rtl\) \{[^}]*letter-spacing: 0/.test(rtl), 'no letter-spacing on Arabic text')
  assert.ok(/h1,\s*h2 \{\s*letter-spacing: 0/.test(rtl), 'headings too (Arabic letters are joined)')
  assert.ok(/line-height: 1\.6/.test(rtl), 'Arabic leading is 1.6, not 1.72')
  assert.ok(/h1,\s*h2,\s*h3 \{\s*margin: 22px 0 10px 0/.test(rtl), 'Arabic heading margins are tighter')
  assert.ok(css.includes('.ds-markdown:dir(rtl) th,\n  .ds-markdown:dir(rtl) td'), 'phone padding rule for Arabic cells exists')
})

test('v3.7.0 «وجه الـ AI عند اكتمال»: the orb is the owner engine wired to the app contracts', () => {
  const engine = read('src/components/messages/timeline/liveOrb.ts')
  assert.ok(engine.includes('export function createLiveOrb'), 'engine exports createLiveOrb')
  assert.ok(engine.includes("document.body.classList.contains('motion-off')"), 'motion follows Settings → Reduce Motion (body.motion-off)')
  assert.ok(!engine.includes('prefers-reduced-motion'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(engine.includes("getAttribute('data-theme')") && engine.includes('data-ds-dark-theme'), 'theme reads the app scheme markers')
  assert.ok(engine.includes("addEventListener('webglcontextlost'") && engine.includes('WEBGL_lose_context'), 'GPU context is recovered and released')
  assert.ok(engine.includes('IntersectionObserver') && engine.includes('visibilitychange'), 'frames are drawn only on screen and while visible')
  const orb = read('src/components/messages/timeline/ThinkingOrb.tsx')
  assert.ok(orb.includes('rootMargin') && orb.includes('setNear'), 'engine mounts only near the viewport (few GPU contexts)')
  assert.ok(orb.includes('fallbackFaceStyle'), 'CSS face remains when WebGL is unavailable')
  const orbCss = read('src/components/messages/timeline/ThinkingOrb.module.css')
  assert.ok(orbCss.includes('@keyframes orb-in') && orbCss.includes('body.motion-off'), 'fade-in honours Reduce Motion')
})

test('v3.7.0: the AI face appears only once the thinking group settles; the loader owns the slot while working', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('<ThinkingOrb size={24} />'), 'orb rendered in the group header')
  const slot = timeline.slice(timeline.indexOf('styles.headerOrbSlot'), timeline.indexOf('styles.headerChevSlot} aria-hidden'))
  assert.ok(/header\.phase === 'working' \? \([\s\S]*?\) : \(\s*<ThinkingOrb/.test(slot), 'orb only when phase is not working')
  assert.ok(slot.includes('<LivePhaseLoader'), 'loader fills the same slot while working (no layout jump)')
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.ok(css.includes('.headerOrbSlot') && css.includes('.headerOrbConnected::after'), 'orb slot sits on the timeline trunk')
  assert.ok(!css.includes('.headerChevConnected'), 'the trunk now hangs from the orb slot')
})

test('v3.7.0 «سلايدر»: Segmented control has one sliding thumb, radiogroup semantics and RTL mirroring', () => {
  const tsx = read('src/components/base/Segmented.tsx')
  assert.ok(tsx.includes('role="radiogroup"') && tsx.includes('role="radio"') && tsx.includes('aria-checked'), 'real radiogroup')
  assert.ok(tsx.includes("event.key === 'ArrowRight'") && tsx.includes("event.key === 'Home'"), 'arrow / home / end keyboard navigation')
  assert.equal((tsx.match(/className=\{styles\.thumb\}/g) ?? []).length, 1, 'exactly one thumb element')
  const css = read('src/components/base/Segmented.module.css')
  assert.ok(css.includes('transform: translateX(calc(var(--seg-index) * 100%))'), 'thumb position derives from the active index')
  assert.ok(css.includes("cubic-bezier(0.3, 1.2, 0.4, 1)"), 'spring-like glide')
  assert.ok(css.includes(":global([dir='rtl']) .thumb"), 'mirrored for RTL')
  assert.ok(css.includes('body.motion-off'), 'snaps under Reduce Motion')
  assert.ok(css.includes('@media (pointer: coarse)'), 'larger touch targets on phones')
  assert.ok(read('src/components/settings/AppearanceSettings.tsx').includes('<Segmented'), 'density control uses it')
  assert.ok(read('src/components/settings/CustomInstructions.tsx').includes('<Segmented'), 'reply-style control uses it')
})

test('v3.7.0 «تحت الـ composer خط»: the composer edge is a raised surface, not a drawn line', () => {
  const css = read('src/components/chatInput/ChatInput.module.css')
  const dark = css.slice(css.indexOf(':global(body[data-ds-dark-theme]) .host {'))
  assert.ok(/--gemo-composer-border: transparent;/.test(dark), 'dark theme: no hairline at rest')
  assert.ok(/--gemo-composer-focus-border: transparent;/.test(dark), 'dark theme: no bright frame on focus')
  assert.ok(/--gemo-composer-surface: color-mix\(in srgb, var\(--dsw-alias-label-primary\) 6%/.test(dark), 'dark theme: raised surface')
  assert.ok(/--gemo-composer-surface-focus: color-mix\(in srgb, var\(--dsw-alias-label-primary\) 10%/.test(dark), 'focus lifts the surface instead')
  assert.ok(css.includes('background: var(--gemo-composer-surface);'), 'composer paints the surface token')
  assert.ok(css.includes('box-shadow: var(--gemo-composer-shadow);'), 'soft shadow token')
  assert.ok(!/\.home,\s*\.session \{\s*box-shadow: none/.test(css), 'no rule zeroes the shadow back out')
})
