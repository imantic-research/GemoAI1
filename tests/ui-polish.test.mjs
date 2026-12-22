#!/usr/bin/env node
/**
 * ui-polish — v-next: أيقونات جديدة everywhere + تنبيهات أنظف + composer
 * بلا الإطار الرمادي ونافذة Model/Thinking بكلام أقل (أوامر 2026-12-20).
 *
 *  1. الأيقونات: أصول brand جديدة (mark-dark/mark-light/brand-art)، الأيقونات
 *     القديمة sora-* محذوفة، ومقاسات appicon/apple-touch صحيحة وopaque حيث يلزم.
 *  2. الـcomposer: زر الموديل شفاف بلا حبة رمادية، وبلا أيقونة Brain في صف
 *     Thinking، وتلميح Thinking ووسم «2.7» مزلان من i18n.
 *  3. الـToast: نمط زجاجي حديث + تنبيه offline بنص قصير.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

/** يقرأ أبعاد PNG ونوع الألوان من IHDR بلا أيdependency. */
const pngInfo = (rel) => {
  const buf = readFileSync(resolve(root, rel))
  assert.equal(buf.readUInt32BE(0), 0x89504e47, `${rel} is a PNG`)
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    colorType: buf.readUInt8(25),
  }
}

/* ---------- 1. الأيقونات ---------- */

test('ui-polish: new brand marks exist at 640px and old sora assets are gone', () => {
  for (const rel of ['src/assets/brand/mark-dark.png', 'src/assets/brand/mark-light.png']) {
    const info = pngInfo(rel)
    assert.equal(info.width, 640, `${rel} width`)
    assert.equal(info.height, 640, `${rel} height`)
  }
  for (const rel of ['src/assets/brand/sora-black.png', 'src/assets/brand/sora-white.png', 'src/assets/brand/sora-art.webp']) {
    assert.equal(existsSync(resolve(root, rel)), false, `${rel} should be removed`)
  }
  assert.ok(existsSync(resolve(root, 'src/assets/brand/brand-art.webp')), 'the sign-in hero art was replaced')
})

test('ui-polish: app icons keep required sizes and apple-touch-icon stays opaque RGB', () => {
  for (const [rel, size] of [
    ['src/assets/appicon-512.png', 512],
    ['src/assets/appicon-192.png', 192],
    ['src/assets/appicon-64.png', 64],
    ['src/assets/appicon-32.png', 32],
    ['src/assets/appicon-512-maskable.png', 512],
    ['src/assets/apple-touch-icon.png', 180],
  ]) {
    const info = pngInfo(rel)
    assert.equal(info.width, size, `${rel} width`)
    assert.equal(info.height, size, `${rel} height`)
  }
  assert.equal(pngInfo('src/assets/apple-touch-icon.png').colorType, 2, 'iOS touch icon must be opaque RGB (no alpha)')
})

test('ui-polish: mascot and sign-in card use the new mark assets', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  assert.ok(mascot.includes('brand/mark-dark.png'), 'light theme uses the dark artwork (pops on light surfaces)')
  assert.ok(mascot.includes('brand/mark-light.png'), 'dark theme uses the light artwork')
  const signIn = read('src/components/auth/SignInCard.tsx')
  assert.ok(signIn.includes('brand/mark-dark.png') && signIn.includes('brand/mark-light.png'), 'sign-in mascot updated too')
  assert.ok(signIn.includes('brand/brand-art.webp'), 'sign-in hero art updated')
})

/* ---------- 2. الـcomposer ونافذة الموديل/Thinking ---------- */

test('ui-polish: model trigger stays plain — transparent with no gray hover or open background', () => {
  const css = read('src/components/chatInput/ModelPicker.module.css')
  const trigger = css.slice(css.indexOf('.trigger {'), css.indexOf('.triggerLabel'))
  assert.ok(trigger.includes('background: transparent'), 'the default trigger background is transparent')
  assert.ok(!trigger.includes('border-radius: 999px'), 'the rounded gray frame is gone')
  assert.ok(!trigger.includes('gemo-control-bg'), 'the old gray control variables are not used')
  assert.ok(!trigger.includes('interactive-bg-hover'), 'no gray hover/open background — plain until focus')
})

test('ui-polish: thinking row loses the brain icon and the popup loses excess text', () => {
  const tsx = read('src/components/chatInput/ModelPicker.tsx')
  assert.ok(!tsx.includes('BrainIcon'), 'the brain icon next to Thinking is removed')
  assert.ok(!tsx.includes('optionGlyph'), 'the glyph wrapper styles are not referenced')
  assert.ok(!tsx.includes('thinkingMenuHint'), 'the long thinking hint is not rendered')
  assert.ok(!tsx.includes("tag: t('modelGemo27Tag')"), 'the redundant 2.7 tag next to the name is gone')
  const css = read('src/components/chatInput/ModelPicker.module.css')
  assert.ok(!css.includes('optionGlyph'), 'the glyph styles are deleted from the module')
})

test('ui-polish: i18n strings are shorter and dead keys are removed', () => {
  const i18n = read('src/i18n/en.ts')
  assert.ok(!i18n.includes('modelGemo27Desc'), 'the redundant model description is removed')
  assert.ok(!i18n.includes('attachPhotoDesc') && !i18n.includes('attachDocumentDesc') && !i18n.includes('attachCameraDesc'), 'attach cards keep only their labels')
  assert.ok(i18n.includes("connectionOfflineToast: 'Offline — your chats are saved'"), 'the offline toast is short')
  assert.ok(!i18n.includes('modelGemo27Tag'), 'the unused tag key is removed')
  assert.ok(!i18n.includes('thinkingMenuHint'), 'the unused hint key is removed')
})

/* ---------- 3. الـToast ---------- */

test('ui-polish: toast is a modern frosted pill with a phone breakpoint', () => {
  const css = read('src/components/base/Toast.module.css')
  assert.ok(css.includes('backdrop-filter: blur(12px)'), 'the frosted glass effect exists')
  assert.ok(css.includes('border-radius: 16px'), 'the modern radius exists')
  assert.ok(css.includes('@media not all and (min-width: 768px)'), 'a phone-specific refinement exists')
  assert.ok(css.includes('var(--dsw-alias-toast-bg)'), 'colors still come from theme tokens')
})
