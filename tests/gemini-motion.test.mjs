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

test('Gemini pulse is completely removed from the design (v3.5.0 owner order)', () => {
  for (const rel of [
    'src/components/chatInput/ComposerLightPulse.tsx',
    'src/components/chatInput/ComposerLightPulse.module.css',
    'src/components/chatInput/pulseMath.ts',
  ]) {
    assert.equal(existsSync(resolve(root, rel)), false, `${rel} must be deleted`)
  }
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!chatInput.includes('ComposerLightPulse'), 'ChatInput no longer mounts the pulse')
  assert.ok(!chatInput.includes('pulseKey') && !chatInput.includes('pulseMuted'), 'no pulse state left in the composer')
  assert.ok(!chatInput.includes('data-composer-capsule'), 'pulse-only capsule anchor is gone')
  const sessionCss = read('src/components/session/SessionView.module.css')
  assert.ok(sessionCss.includes('padding-bottom: 18px;'), 'composer breathing gap is back to the owner-tuned 18px')
  assert.equal(existsSync(resolve(root, 'src/components/chatInput/ComposerSnowOverlay.tsx')), true, 'the effort-panel snow overlay is unrelated and stays')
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

test('EffortControl obeys the single Settings Reduce Motion contract (body.motion-off)', () => {
  const effortCss = read('src/components/session/EffortControl.module.css')
  assert.ok(effortCss.includes('effort-frost-sweep'), 'frost sheen animation present')
  assert.ok(effortCss.includes('effort-snow-drift'), 'crystalline snow-dust animation present')
  assert.ok(!effortCss.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(effortCss.includes('body.motion-off'))

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('sendingRef'), 'prevents duplicate rapid submissions')
  assert.ok(chatInput.includes('data-composer-pressed'))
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
  assert.ok(newChatIndex > conditionalEnd, 'new-chat icon renders unconditionally after title block')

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

test('iPhone Notifications sheet, Arabic RTL composer, and cross-browser mic', () => {
  // 1. iPhone & Android Notifications sheet UI/UX + safe-area + RTL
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

  // 2. Arabic RTL composer helpers & CSS logical alignment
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

  // 3. Cross-browser mic capture, PCM resampling, and Safari/iOS live dictation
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
