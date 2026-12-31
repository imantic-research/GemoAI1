#!/usr/bin/env node
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const loadTs = async (rel) => {
  const source = read(rel)
  const { code } = transformSync(source, {
    loader: 'ts',
    format: 'esm',
    target: 'node20',
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

const pulseMath = await loadTs('src/components/chatInput/pulseMath.ts')
const thinkSplitter = await loadTs('src/engine/thinkTagSplitter.ts')
const snowMath = await loadTs('src/components/chatInput/snowMath.ts')
const composerBidi = await loadTs('src/components/chatInput/composerBidi.ts')
const recorderMod = await loadTs('src/services/speech/recorder.ts')

test('ChatGPT ModelIntensitySlider files and ChatInput mount are fully removed', () => {
  for (const rel of [
    'src/components/chatInput/ModelIntensitySlider.tsx',
    'src/components/chatInput/ModelIntensitySlider.module.css',
    'src/components/chatInput/modelIntensity.ts',
    'tests/model-intensity-slider.test.mjs',
  ]) {
    assert.equal(existsSync(resolve(root, rel)), false, `${rel} must be deleted`)
  }
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!chatInput.includes('ModelIntensitySlider'), 'ChatInput no longer imports or mounts ModelIntensitySlider')
})

test('pulseMath: attack/decay envelope peaks early and fades quietly', () => {
  const start = pulseMath.computePulseEnvelope(0, false)
  const peak = pulseMath.computePulseEnvelope(0.45, false)
  const violet = pulseMath.computePulseEnvelope(0.85, false)
  const quiet = pulseMath.computePulseEnvelope(2.4, false)
  const still = pulseMath.computePulseEnvelope(0, true)

  assert.equal(start.strength, 0)
  assert.ok(peak.strength > 0.95, `peak strength=${peak.strength}`)
  assert.ok(violet.strength > 0.5 && violet.strength < peak.strength)
  assert.ok(quiet.strength > 0.25 && quiet.strength < 0.45, `quiet floor=${quiet.strength}`)
  assert.ok(still.strength > 0.3 && still.strength < 0.6, `still strength=${still.strength}`)
  // Hue sweeps from red/coral (~36 deg) through magenta/violet toward blue (~252 deg)
  assert.notEqual(Math.round(start.hueDeg), Math.round(violet.hueDeg))
})

test('pulseMath: the Soft theme walks a warm hue path and never lands in the cold blue range', () => {
  for (let phase = 0; phase < pulseMath.PULSE_PERIOD_SEC; phase += 0.05) {
    const soft = pulseMath.computePulseEnvelope(phase, false, 'soft').hueDeg
    const cold = soft > 170 && soft < 270
    assert.equal(cold, false, `soft hue ${soft.toFixed(1)}deg at phase ${phase.toFixed(2)} is cold`)
    const dark = pulseMath.computePulseEnvelope(phase, false, 'dark').hueDeg
    assert.ok(dark >= 0 && dark < 360)
  }
  // Dark and light keep the Gemini sweep: the resting hue is indigo (~238 deg)
  const rest = pulseMath.computePulseEnvelope(2.4, false, 'dark')
  assert.ok(rest.hueDeg > 220 && rest.hueDeg < 260, `dark resting hue=${rest.hueDeg}`)
  const softRest = pulseMath.computePulseEnvelope(2.4, false, 'soft')
  assert.ok(softRest.hueDeg > 320 || softRest.hueDeg < 60, `soft resting hue=${softRest.hueDeg} must be warm`)
})

test('pulseMath: wrapPhaseSec clamps invalid/negative inputs safely and scales star pitch across viewports', () => {
  assert.equal(pulseMath.wrapPhaseSec(-1), 0)
  assert.equal(pulseMath.wrapPhaseSec(Number.NaN), 0)
  assert.ok(Math.abs(pulseMath.wrapPhaseSec(4.0) - 0.5) < 1e-6)
  assert.equal(pulseMath.computeStarPitch(390), 8.2)
  assert.equal(pulseMath.computeStarPitch(760), 10.4)
  assert.equal(pulseMath.computeStarPitch(1100), 12.2)
  assert.equal(pulseMath.computeStarPitch(1440), 13.8)
})

test('pulseMath: sampleStarCell lights the halo above and the sparkle below the capsule, never inside it', () => {
  const env = pulseMath.computePulseEnvelope(0.45, false)
  const geometry = { width: 400, height: 310, capsuleTop: 190, capsuleBottom: 250, clipLeft: 0, clipRight: 400 }
  const darkTone = pulseMath.PULSE_TONE.dark
  const lightTone = pulseMath.PULSE_TONE.light
  const haloCell = pulseMath.sampleStarCell(200, 150, geometry, env, 1, darkTone)
  const lightCell = pulseMath.sampleStarCell(200, 150, geometry, env, 1, lightTone)
  const edgeCell = pulseMath.sampleStarCell(0, 150, geometry, env, 1, darkTone)
  const insideCapsule = pulseMath.sampleStarCell(200, 220, geometry, env, 1, darkTone)
  const underCell = pulseMath.sampleStarCell(200, 266, geometry, env, 1, darkTone)
  const farAbove = pulseMath.sampleStarCell(200, 20, geometry, env, 1, darkTone)

  assert.ok(haloCell && haloCell.opacity > 0 && haloCell.radius > 0, 'halo band just above the capsule is lit')
  assert.ok(lightCell && lightCell.opacity < haloCell.opacity, 'light theme stays softer than dark')
  assert.equal(edgeCell, null, 'left edge feathers smoothly to invisible')
  assert.equal(insideCapsule, null, 'the capsule area itself is never painted (the box covers it)')
  assert.ok(underCell && underCell.opacity > 0, 'sparkle band beneath the capsule is lit')
  assert.equal(farAbove, null, 'the field no longer floods the message area high above the composer')

  // Edge feathering inside clipped pane next to sidebar
  assert.equal(pulseMath.computeVisibleEdgeFeather(100, 100, 900, 100), 0)
  assert.equal(pulseMath.computeVisibleEdgeFeather(500, 100, 900, 100), 1)
  assert.equal(pulseMath.computeVisibleEdgeFeather(900, 100, 900, 100), 0)
  const shimmer = pulseMath.computeStarShimmer(2, 5, 1.0)
  assert.ok(shimmer > 0.7 && shimmer < 1.2)
})

test('Gemini morph loading animation is fully removed from the design', () => {
  for (const rel of [
    'src/components/base/MorphLoader.tsx',
    'src/components/base/MorphLoader.module.css',
    'src/components/base/morphLoaderMath.ts',
  ]) {
    assert.equal(existsSync(resolve(root, rel)), false, `${rel} must be deleted`)
  }
  const app = read('src/app/App.tsx')
  assert.ok(!app.includes('MorphLoader'), 'App no longer mounts the morphing loader')
  assert.ok(!app.includes('showIntro'), 'full-screen intro overlay is gone')
  assert.ok(app.includes("t('sessionLoading')"), 'plain loading text remains as the loading state')
})

test('ComposerLightPulse and EffortControl obey the single Settings Reduce Motion contract (body.motion-off)', () => {
  const pulseCss = read('src/components/chatInput/ComposerLightPulse.module.css')
  assert.ok(pulseCss.includes('pointer-events: none'), 'pulse layer cannot intercept input')
  assert.ok(!pulseCss.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(pulseCss.includes('body.motion-off'))

  const pulseTsx = read('src/components/chatInput/ComposerLightPulse.tsx')
  assert.ok(pulseTsx.includes('isMotionOff'), 'pulse reads Settings Reduce Motion contract')
  assert.ok(!pulseTsx.includes('prefers-reduced-motion'), 'pulse does not lock to OS setting')

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('sendingRef'), 'prevents duplicate rapid submissions')
  assert.ok(chatInput.includes('<ComposerLightPulse'))
  assert.ok(chatInput.includes('data-composer-pressed'))

  const effortCss = read('src/components/session/EffortControl.module.css')
  assert.ok(effortCss.includes('effort-frost-sweep'), 'frost sheen animation present')
  assert.ok(effortCss.includes('effort-snow-drift'), 'crystalline snow-dust animation present')
  assert.ok(!effortCss.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(effortCss.includes('body.motion-off'))
})

test('Gemini pulse audit: continuous phase, theme tones, batched stars, and clean composer border', () => {
  const pulseTsx = read('src/components/chatInput/ComposerLightPulse.tsx')
  const resetCount = pulseTsx.split('pulseStartRef.current = performance.now()').length - 1
  assert.equal(resetCount, 1, 'pulse phase resets only on focus/tap (pulseKey), never on loop restart')
  assert.ok(pulseTsx.includes('data-ds-soft-theme'), 'pulse reads the soft theme')
  assert.ok(pulseTsx.includes("addEventListener('resize'"), 'pulse rebuilds its backing store on DPR/zoom resize')
  assert.ok(pulseTsx.includes('addFourPointStar'), 'stars are batched into shared paths per tone bucket')
  assert.ok(pulseTsx.includes('PULSE_TONE'), 'star tone adapts to light/dark/soft themes')
  assert.ok(pulseTsx.includes('[data-composer-capsule]'), 'pulse measures the real composer capsule to anchor the light under it')
  assert.ok(pulseTsx.includes('computeBodySignature'), 'only a real theme/motion change re-measures the canvas')
  assert.ok(pulseTsx.includes('}, [])'), 'observers and listeners are created once per mount, not on every focus/blur')
  assert.ok(typeof pulseMath.addFourPointStar === 'function', 'batched star path helper is exported')

  const pulseCss = read('src/components/chatInput/ComposerLightPulse.module.css')
  assert.ok(pulseCss.includes('data-ds-soft-theme'), 'ambient pool has a soft-theme variant')
  assert.ok(pulseCss.includes('body.motion-off'), 'Reduce Motion still hides the pulse')
  // v3.4.0 — the pulse lives under the composer: the layer sinks below the capsule
  assert.ok(pulseCss.includes('--pulse-sink'), 'pulse layer sinks below the capsule so the under-glow is visible')
  assert.ok(/\.active \.bottomGlow\s*\{[^}]*opacity:\s*0\.\d+/.test(pulseCss), 'under-light bar is visible when active')

  const composerCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(!composerCss.includes('--gemo-composer-ambient'), 'composer ambient/lift shadows are removed')
  assert.ok(!composerCss.includes('--gemo-composer-focus-ring'), 'composer focus glow ring is removed')
  assert.ok(composerCss.includes('--gemo-composer-border:'), 'composer border is one precise hairline token')
  const wrapperBlock = composerCss.slice(composerCss.indexOf('.wrapper {'))
  assert.ok(wrapperBlock.slice(0, 900).includes('box-shadow: none'), 'composer capsule has no shadow')
  assert.ok(wrapperBlock.slice(0, 900).includes('border: 1px solid var(--gemo-composer-border)'), 'composer is defined by its hairline border')
})

test('thinking stream: think tags only close on their own closing tag and stream tail pins before paint', () => {
  const splitter = thinkSplitter.createThinkTagSplitter()
  const out = splitter.push('<think>plan </thought> still thinking</think>answer')
  const reasoning = out.filter((c) => c.type === 'reasoning').map((c) => c.text).join('')
  const text = out.filter((c) => c.type === 'text').map((c) => c.text).join('')
  assert.ok(reasoning.includes('</thought>'), 'a foreign close tag stays inside the reasoning text')
  assert.ok(reasoning.includes('still thinking'), 'reasoning keeps streaming after the foreign tag')
  assert.equal(text, 'answer', 'real closing tag ends reasoning and text streams immediately')

  const reasoningTsx = read('src/components/messages/timeline/Reasoning.tsx')
  assert.ok(reasoningTsx.includes('useLayoutEffect'), 'live thought tail pins before paint')
})

test('snowMath: creates deterministic flakes, steps downward, and wraps cleanly', () => {
  const flakes = snowMath.createSnowflakes(24, 600, 180)
  assert.equal(flakes.length, 24)
  assert.ok(flakes.every((f) => Number.isFinite(f.x) && Number.isFinite(f.y) && f.speedY > 0))
  assert.ok(flakes.some((f) => f.crystal) && flakes.some((f) => !f.crystal))

  const beforeY = flakes[0].y
  snowMath.stepSnowflakes(flakes, 0.05, 600, 180, 1.2)
  assert.ok(flakes[0].y !== beforeY, 'flake advances vertically')

  // Wrap past bottom and horizontal edges
  flakes[0].y = 200
  flakes[0].x = -20
  snowMath.stepSnowflakes(flakes, 0.05, 600, 180, 2.0)
  assert.ok(flakes[0].y < 0, 'flake wraps back above top edge')
  assert.ok(flakes[0].x >= 0 && flakes[0].x <= 600, 'wrapped flake resets horizontally within bounds')
})

test('UI fixes: dot-free welcome, mobile New Chat icon, centered frosted effort label, and non-blocking snow', () => {
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('DottedBackground'), 'dotted background is completely removed from Welcome')

  const mobileHeader = read('src/components/session/MobileHeader.tsx')
  const ternaryIndex = mobileHeader.indexOf('title === undefined')
  const conditionalEnd = mobileHeader.indexOf(')}', ternaryIndex)
  const newChatIndex = mobileHeader.lastIndexOf('IconNewChatOutline20')
  assert.ok(ternaryIndex !== -1 && conditionalEnd > ternaryIndex, 'title conditional exists')
  assert.ok(newChatIndex > conditionalEnd, 'newChat icon renders unconditionally after title block')

  const effortTsx = read('src/components/session/EffortControl.tsx')
  assert.ok(!effortTsx.includes('hintDot'), 'colored dot beside effort label is removed')
  const effortCss = read('src/components/session/EffortControl.module.css')
  assert.ok(effortCss.includes('justify-content: center'), 'effort label is centered')
  assert.ok(effortCss.includes('effort-text-frost'), 'effort label has frosted snow shimmer animation')
  assert.ok(effortCss.includes('-webkit-text-fill-color: currentColor'), 'reduced motion resets gradient clip to solid readable text')

  const snowCss = read('src/components/chatInput/ComposerSnowOverlay.module.css')
  assert.ok(snowCss.includes('pointer-events: none'), 'snow overlay never intercepts input')
  assert.ok(!snowCss.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(snowCss.includes('body.motion-off'))
  const snowTsx = read('src/components/chatInput/ComposerSnowOverlay.tsx')
  assert.ok(snowTsx.includes('MutationObserver'), 'snow overlay reacts live to Settings Reduce Motion toggle')
  assert.ok(!snowTsx.includes('prefers-reduced-motion'), 'snow overlay does not lock to OS setting')

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('<ComposerSnowOverlay'), 'composer mounts falling snow overlay')
})

test('Wide seamless Gemini pulse, iPhone Notifications sheet, Arabic RTL composer, and cross-browser mic', () => {
  // 1. Full-width seamless Gemini pulse (no cropped rectangle or clipped edges)
  const pulseCss = read('src/components/chatInput/ComposerLightPulse.module.css')
  assert.ok(pulseCss.includes('100vw'), 'pulse stretches smoothly across viewport width')
  assert.ok(!pulseCss.includes('-webkit-mask-image'), 'avoids heavy stacked compositor masks')
  const sessionCss = read('src/components/session/SessionView.module.css')
  assert.ok(sessionCss.includes('overflow: hidden'), 'clips wide decorative pulse cleanly inside SessionView')

  const env = pulseMath.computePulseEnvelope(0.45, false)
  const wide = { width: 1200, height: 310, capsuleTop: 190, capsuleBottom: 250, clipLeft: 0, clipRight: 1200 }
  const tone = pulseMath.PULSE_TONE.dark
  assert.equal(pulseMath.sampleStarCell(600, 4, wide, env, 1.2, tone), null, 'top border feathers smoothly to zero')
  assert.equal(pulseMath.sampleStarCell(600, 306, wide, env, 1.2, tone), null, 'bottom border feathers smoothly to zero')

  // The hero pool is anchored to the capsule's bottom edge: expanding the inline
  // panel grows the canvas upward but the light never drifts away from the box.
  const poolsShort = pulseMath.computeGlowPools(wide, env, tone)
  const tall = { ...wide, height: 420, capsuleTop: 130, capsuleBottom: 190 }
  const poolsTall = pulseMath.computeGlowPools(tall, env, tone)
  assert.equal(poolsShort.under.cy, wide.capsuleBottom + 8, 'under-glow sits just beneath the capsule')
  assert.ok(poolsShort.under.cy > poolsShort.under.cy - 1 && poolsShort.wingLeft.cy <= wide.capsuleBottom, 'wings flank the lower half')
  assert.equal(poolsTall.under.cy - tall.capsuleBottom, poolsShort.under.cy - wide.capsuleBottom, 'anchor offset is identical for any canvas height')
  assert.ok(poolsShort.under.alpha > 0 && poolsShort.under.rx > poolsShort.wingLeft.rx, 'under-glow is the widest, brightest pool')

  // Body signature: theme and motion only — unrelated class toggles are ignored
  const body = (attrs, cls) => ({
    hasAttribute: (name) => attrs.includes(name),
    classList: { contains: (name) => cls.includes(name) },
  })
  assert.equal(pulseMath.computeBodySignature(body([], []), false), 'light|live')
  assert.equal(pulseMath.computeBodySignature(body(['data-ds-dark-theme'], ['modal-open']), false), 'dark|live')
  assert.equal(pulseMath.computeBodySignature(body(['data-ds-dark-theme'], ['motion-off']), false), 'dark|still')
  assert.equal(pulseMath.computeBodySignature(body(['data-ds-dark-theme', 'data-ds-soft-theme'], []), true), 'soft|still')
  assert.equal(pulseMath.resolvePulseTheme(body(['data-ds-dark-theme', 'data-ds-soft-theme'], [])), 'soft')

  // 2. iPhone & Android Notifications sheet UI/UX + safe-area + RTL
  const notifyCss = read('src/components/notifications/NotificationCenter.module.css')
  assert.ok(notifyCss.includes('inset-inline-start: 3px'), 'segmented thumb uses logical RTL start property')
  assert.ok(notifyCss.includes(":global([dir='rtl']) .segThumbEnd"), 'segmented thumb translates cleanly in RTL')
  assert.ok(notifyCss.includes('env(safe-area-inset-bottom'), 'mobile sheet respects iPhone home indicator safe-area')
  assert.ok(notifyCss.includes('.dialog::before'), 'mobile bottom sheet renders top grabber pill')
  assert.ok(notifyCss.includes('sheet-up'), 'mobile sheet has smooth bottom-up slide animation')
  assert.ok(!notifyCss.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(notifyCss.includes('body.motion-off'), 'respects Settings Reduce Motion toggle')

  const modalCss = read('src/components/base/Modal.module.css')
  assert.ok(modalCss.includes('margin-inline-end: -10px'), 'Modal close button uses logical inline-end margin')

  // 3. Arabic RTL composer helpers & CSS logical alignment
  assert.equal(composerBidi.resolveComposerDir('مرحبا بكم'), 'rtl')
  assert.equal(composerBidi.resolveComposerDir('1. أهلاً بالعالم'), 'rtl')
  assert.equal(composerBidi.resolveComposerDir('Hello مرحبا'), 'ltr')
  assert.equal(composerBidi.resolveComposerDir('', 'اسأل أي شيء'), 'rtl')
  assert.equal(composerBidi.resolveComposerDir('', 'Ask anything', 'rtl'), 'rtl')
  assert.equal(composerBidi.resolveComposerDir('', 'Ask anything', 'ltr'), 'auto')

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('resolveComposerDir'), 'ChatInput applies cross-browser bidi direction resolution')
  const chatInputCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(chatInputCss.includes('unicode-bidi: plaintext'), 'composer aligns bidi paragraphs consistently across browsers')
  assert.ok(chatInputCss.includes('text-align: start'), 'composer text aligns cleanly to start of active script')

  // 4. Cross-browser mic capture, PCM resampling, and Safari/iOS live dictation
  const input = new Float32Array([0, 0.5, 1, 0.5, 0, -0.5, -1, -0.5])
  const resampled = recorderMod.resamplePcm(input, 48000, 16000)
  assert.equal(resampled.length, 3, '48kHz to 16kHz downsamples to expected length')
  assert.ok(resampled.every((v) => Number.isFinite(v)))

  const recorderSrc = read('src/services/speech/recorder.ts')
  assert.ok(recorderSrc.includes('webkitAudioContext'), 'supports webkitAudioContext for older Safari/iOS')
  assert.ok(recorderSrc.includes('OverconstrainedError'), 'retries simple audio constraints when constrained media fails')

  const speechSrc = read('src/services/speech/browserSpeech.ts')
  assert.ok(speechSrc.includes('isSafariOrIOS'), 'detects Safari/iOS for hardware mic session handling')
  assert.ok(speechSrc.includes('EMPTY_RESTART_MAX'), 'caps empty recognition restart loops')
})

test('v3.4.0 upload extensions: lowercased + de-duplicated by construction, camelCase entries now match, 2027 types present', async () => {
  const extsMod = await loadTs('src/services/uploadExts.ts')
  const list = extsMod.ACCEPT_FILE_EXTS
  assert.ok(list.length > 1000, `list has ${list.length} entries`)
  assert.equal(new Set(list).size, list.length, 'no duplicates')
  assert.equal(list.some((ext) => ext !== ext.toLowerCase()), false, 'every extension is lowercase')
  for (const ext of ['heic', 'heif', 'mp4', 'webm', 'mp3', 'wav', 'zip', 'jsonl', 'vcf', 'wasm', 'tmtheme', 'tmlanguage']) {
    assert.ok(list.includes(ext), `${ext} is accepted`)
  }
  // attachments.ts pulls zustand, so its lookup is verified against the same
  // normalized list it imports (the source is checked for the Set-based probe).
  const ext = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  const accepted = new Set(list)
  assert.equal(accepted.has(ext('photo tmTheme.HEIC')), true, 'case never blocks a supported file')
  assert.equal(accepted.has(ext('notes.TMLANGUAGE')), true, 'camelCase entries are reachable')
  assert.equal(accepted.has(ext('script.exe')), false, 'unknown extension still rejected')
  const attachmentsSrc = read('src/services/attachments.ts')
  assert.ok(attachmentsSrc.includes('ACCEPTED_EXT_SET = new Set<string>(ACCEPTED_EXTS)'), 'lookup is a Set, not a linear scan')
  assert.ok(attachmentsSrc.includes('ACCEPTED_EXT_SET.has(getFileExt(name))'), 'probe is lowercased before the Set lookup')
})

test('v3.4.0 themes: Soft is a complete warm family, the palette offers it, and the shell carries per-scheme theme-color', () => {
  const themeCss = read('src/app/theme.css')
  const softBlock = themeCss.slice(themeCss.indexOf('body[data-ds-dark-theme][data-ds-soft-theme] {'))
  for (const token of [
    '--dsw-alias-label-primary:',
    '--dsw-alias-label-secondary:',
    '--dsw-alias-border-l2:',
    '--dsw-alias-brand-primary:',
    '--dsw-alias-interactive-bg-hover:',
    '--dsw-alias-state-success-primary:',
  ]) {
    assert.ok(softBlock.includes(token), `soft theme defines ${token}`)
  }
  const palette = read('src/components/palette/CommandPalette.tsx')
  assert.ok(palette.includes("value: 'soft'") && palette.includes('paletteThemeSoft'), 'command palette can switch to Soft')
  assert.ok(read('src/i18n/en.ts').includes('paletteThemeSoft'), 'palette Soft label is translated')
  const shell = read('index.html')
  assert.ok(shell.includes('media="(prefers-color-scheme: dark)"'), 'shell ships a per-scheme theme-color')
  assert.equal(existsSync(resolve(root, 'src/index.html')), false, 'stale duplicate shell is gone')
  const composerCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(composerCss.includes('--gemo-sweep-bolt'), 'skill-chip bolt colour follows the theme (was invisible white in light)')
})
