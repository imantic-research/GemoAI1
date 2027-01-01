#!/usr/bin/env node
/**
 * composer-panel-polish — الجولة الثالثة على اللوحات الداخلية:
 *  1. شيل زر إعادة التعيين من لوحة الإيفورت + عرضها بعرض كامل + أنميشن دخول.
 *  2. شيل الألوان الرمادية عند النقر/الفتح داخل الـ composer.
 *  3. تايملاين Thinking: فتح بحركة ناعمة + إقفال تلقائي عند انتهاء البث.
 *  4. تنظيف الترجمات + مقاسات دقيقة للهواتف الضيقة.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const block = (css, selector) => css.match(new RegExp(`\\${selector} \\{[^}]*\\}`, 's'))?.[0] ?? ''

test('panel polish: effort panel is full width with enter motion and motion-off support', () => {
  const tsx = read('src/components/session/EffortControl.tsx')
  assert.ok(tsx.includes('previewLabel'), 'the label follows the dragged effort level')
  assert.ok(!tsx.includes('frostSheen') && !tsx.includes('frostFlakes'), 'snow/frost elements are gone')
  const css = read('src/components/session/EffortControl.module.css')
  const menu = block(css, '.menu')
  assert.ok(menu.length > 0 && !menu.includes('max-width'), 'the effort panel spans the full composer width')
  assert.ok(css.includes('effort-panel-in'), 'the effort panel has a slide-fade enter animation')
  assert.ok(css.includes('body.motion-off'), 'the motion switch is respected')
})

test('panel polish: no gray highlight on click or open inside the composer', () => {
  const modelCss = read('src/components/chatInput/ModelPicker.module.css')
  assert.ok(!block(modelCss, '.triggerOpen').includes('background'), 'the model trigger has no gray open background')
  const option = block(modelCss, '.option')
  assert.ok(!option.includes('interactive-bg-hover'), 'model option rows have no gray hover/click background')
  const inputCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(!block(inputCss, '.plusButtonOpen').includes('background'), 'the + button has no gray open background')
  assert.ok(!block(inputCss, '.plusButton').includes('bg-hover'), 'the + button has no gray hover background')
})

test('panel polish: thinking timeline auto-opens smoothly and auto-closes on finish', () => {
  const tsx = read('src/components/messages/timeline/Reasoning.tsx')
  assert.ok(tsx.includes('wasAutoOpened'), 'the auto-open state contract stays')
  assert.ok(tsx.includes('prevStreamingRef') && tsx.includes('userToggledRef'), 'rising/falling edges with manual-toggle guard')
  // v2.24 timeline rework: the open state drives the 140ms grid fold
  // (0fr → 1fr) instead of the old contentOpen class — same contract,
  // better mechanics (no max-height flash).
  assert.ok(tsx.includes('styles.foldOpen'), 'the open class drives the fold animation')
  const css = read('src/components/messages/timeline/Reasoning.module.css')
  assert.ok(css.includes('grid-template-rows 140ms'), 'the thinking content has a crisp open animation')
  assert.ok(css.includes('body.motion-off'), 'the motion switch is respected')
})

test('panel polish: translations shortened and small-phone sizes are precise', () => {
  const i18n = read('src/i18n/en.ts')
  assert.ok(i18n.includes("modelThinkingUnsupported: 'Not supported'"), 'the unsupported note is short')
  assert.ok(i18n.includes("thinkingAlwaysOnNote: 'Always on for this model'"), 'the always-on note is short')
  for (const rel of ['src/components/chatInput/ChatInput.module.css', 'src/components/chatInput/ModelPicker.module.css']) {
    assert.ok(read(rel).includes('@media not all and (min-width: 360px)'), `${rel} has a narrow-phone refinement`)
  }
})

test('panel polish: effort label tracks selection and renders original clean capsule rail without frost', () => {
  const tsx = read('src/components/session/EffortControl.tsx')
  assert.ok(tsx.includes('previewLabel'), 'the label follows the dragged effort level')
  assert.ok(!tsx.includes('RefreshCw') && !tsx.includes('styles.sub'), 'no reset button or subtitle clutter')
  assert.ok(!tsx.includes('frostSheen') && !tsx.includes('frostFlakes'), 'snow/frost elements are gone')
  const css = read('src/components/session/EffortControl.module.css')
  assert.ok(css.includes('effort-value-in'), 'value enter animation is preserved')
  assert.ok(block(css, '.rail').includes('inset: 0'), 'the original capsule rail spans the slider track')
  assert.ok(css.includes('body.motion-off'), 'motion-off disables EffortControl animations')
})
