#!/usr/bin/env node
// Round 12 contract tests — v0.8.1: أيقونات بلا خلفية مملوءة، النقاط محصورة في
// عمود الشات (لا تصل إلى السايدبار)، صندوق الكود بمقاس ثابت وبلا تمطّط،
// والعرض الكامل نافذة كاملة لا منبثقة.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('v2.3: أيقونات Freehand Duotone حقيقية — مسارات SVG الرسمية معبأة', () => {
  const duotone = read('src/components/base/duotoneIcons.tsx')
  // v2.3 (أمر «جيبها بي دقه و بي اعلي جوده من streamlinehq»): مسارات المجموعة
  // الرسمية معبأة (fill) بلا خطوط — نفس ملفات SVG الأصلية.
  assert.ok(!duotone.includes('opacity={0.22}'), 'no 22% fake fill behind the art')
  assert.ok(/fill="currentColor"/.test(duotone), 'main layer renders as filled paths in currentColor')
  assert.ok(duotone.includes('ACCENT_FILL'), 'duotone accent layer uses the brand color variable')
  assert.ok(duotone.includes('spec.s.map'), 'registry paths are rendered')
  assert.ok(!duotone.includes('strokeWidth={SW}'), 'no fake stroke weights — the real fills carry the art')
})

test('v0.8.1: النقاط لا تخرج من عمود الشات إلى السايدبار', () => {
  const dots = read('src/components/session/DottedBackground.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(!dots.includes('100vw'), 'no viewport-wide layer')
  assert.ok(dots.includes('left: 0') && dots.includes('width: 100%'), 'layer follows the chat column')
  const welcomeCss = read('src/components/session/Welcome.module.css')
  assert.ok(/\.container \{[^}]*overflow: hidden/s.test(welcomeCss), 'welcome container clips the layer')
})

test('v0.8.1: صندوق الكود بمقاس المعاينة نفسه وبلا حركة تمطّط', () => {
  const css = read('src/components/markdown/CodeBlock.module.css')
  const body = css.match(/\.body \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(body.includes('height: 380px'), 'code body has the preview height (fixed size)')
  const preview = css.match(/\.previewFrame \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(preview.includes('380px'), 'preview keeps the same 380px box')
  const keyframes = css.slice(css.indexOf('@keyframes cb-in')).split('\n}')[0] ?? ''
  assert.ok(keyframes.includes('opacity') && !keyframes.includes('translateY') && !keyframes.includes('scale'), 'entrance is opacity only')
  assert.ok(/\.pre \{[^}]*min-height: 0/s.test(css), 'long code scrolls inside the fixed box')
})

test('v0.8.1: العرض الكامل نافذة كاملة لا نافذة منبثقة', () => {
  const css = read('src/components/markdown/CodeBlock.module.css')
  const panel = css.match(/\.fullscreenPanel \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(panel.includes('width: 100%') && panel.includes('height: 100%'), 'panel fills the window')
  assert.ok(panel.includes('border-radius: 0') && panel.includes('border: none'), 'no floating card frame')
  const layer = css.match(/\.fullscreenLayer \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(layer.includes('inset: 0') && !layer.includes('backdrop-filter'), 'full overlay, no dimmed popup backdrop')
  assert.ok(/> iframe \{[^}]*flex: 1 1 auto/s.test(css), 'preview fills the full window height')
})

test('v0.8.1: التميمة صورة المستخدم داخل لوحة الثيم وبلا تأثير', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  // v2.2.0-update (R6) — الصورة الأصلية كما هي داخل لوحة الثيم؛ لا إعادة رسم
  assert.ok(mascot.includes('gemo-wizard.png') && mascot.includes('<img'), 'the wizard image is rendered as-is')
  const mascotCss = read('src/components/session/GemoMascot.module.css')
  assert.ok(!mascotCss.includes('filter') && !mascotCss.includes('box-shadow'), 'no filter/shadow over the image')
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('titleMark'), 'the extra mark under the greeting is gone')
})
