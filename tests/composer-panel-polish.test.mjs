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

test('panel polish: effort reset button is gone and the panel is full width with enter motion', () => {
  const tsx = read('src/components/session/EffortControl.tsx')
  for (const dead of ['RefreshCw', 'resetEffort', 'effortResetToAuto', 'styles.reset']) {
    assert.ok(!tsx.includes(dead), `${dead} removed from EffortControl`)
  }
  assert.ok(!read('src/i18n/en.ts').includes('effortResetToAuto'), 'the reset i18n key is deleted')
  const css = read('src/components/session/EffortControl.module.css')
  assert.ok(!css.includes('.reset'), 'the reset styles are deleted')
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

test('panel polish → v3.10: the effort panel is level rows, no slider, no Thinking label', () => {
  const tsx = read('src/components/session/EffortControl.tsx')
  assert.ok(!tsx.includes('styles.sub'), 'the adjacent Thinking label is removed')
  // v3.10 (owner: «تصميمها كامل») — rows replace the slider; the value line still animates.
  assert.ok(tsx.includes('role="option"'), 'levels are selectable rows')
  assert.ok(tsx.includes('styles.headValue'), 'the value line follows the selected level')
  for (const gone of ['previewLabel', 'styles.rail', 'styles.knob', 'styles.track', 'fractionFromClientX']) {
    assert.ok(!tsx.includes(gone), `${gone} removed with the slider`)
  }
  const css = read('src/components/session/EffortControl.module.css')
  assert.ok(css.includes('effort-value-in'), 'the value line has a dedicated enter animation')
})
