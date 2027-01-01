#!/usr/bin/env node
// Round 12 contract tests — v0.8.1: أيقونات بلا خلفية مملوءة، النقاط محصورة في
// عمود الشات (لا تصل إلى السايدبار)، صندوق الكود بمقاس ثابت وبلا تمطّط،
// والعرض الكامل نافذة كاملة لا منبثقة.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

test('v2.5: أيقونات Lucide Icons for React الرسمية — بلا رسم يدوي', () => {
  const hero = read('src/components/base/heroIcons.tsx')
  // v2.5 (أمر «Lucide Icons for React»): كل أيقونة مكوّن رسمي من حزمة
  // lucide-react المنشورة؛ السجل يسمّي المكوّن فقط ولا يحوي مساراً مرسوماً.
  assert.ok(hero.includes('HERO_REGISTRY'), 'the icon registry exists')
  assert.ok(hero.includes("from 'lucide-react'"), 'the artwork is imported from lucide-react')
  assert.ok(!hero.includes('<path'), 'no hand-drawn path data')
  assert.ok(hero.includes("FALLBACK_ICON = 'puzzle-piece'"), 'missing names fall back to a visible icon')
})

test('v2.24: طبقة النقاط المتقاعدة لا تعود إلى عمود الشات', () => {
  // DottedBackground retired with the v2.24 timeline rework — pin removal.
  assert.equal(exists('src/components/session/DottedBackground.module.css'), false, 'styles retired')
})

test('v3.6.0: صندوق الكود بمقاس محتواه حتى سقف ثابت وبلا حركة تمطّط (كان بارتفاع ثابت 380px)', () => {
  const css = read('src/components/markdown/CodeBlock.module.css')
  const body = css.match(/\.body \{[^}]*\}/s)?.[0] ?? ''
  // v3.6.0 (أمر «تخطيط الهاتف مكسور بالكامل»): الارتفاع الثابت ترك فراغاً
  // رمادياً بحجم نصف شاشة الهاتف تحت سطرين كود. الجسم الآن بمقاس محتواه
  // حتى سقف 380px ثم يمرّر داخلياً (سلوك ChatGPT/Claude).
  assert.ok(body.includes('height: auto'), 'code body follows its content')
  assert.ok(body.includes('max-height: 380px'), 'long code is capped and scrolls inside the box')
  assert.ok(!/\n\s+height: 380px/.test(body), 'the fixed 380px body is gone')
  const mobile = css.slice(css.indexOf('@media (max-width: 640px)'))
  assert.ok(/\.body \{[^}]*max-height: 320px/s.test(mobile), 'phones cap the code body at 320px instead of a fixed 300px')
  const preview = css.match(/\.previewFrame \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(preview.includes('380px'), 'preview keeps its own definite 380px box')
  const keyframes = css.slice(css.indexOf('@keyframes cb-in')).split('\n}')[0] ?? ''
  assert.ok(keyframes.includes('opacity') && !keyframes.includes('translateY') && !keyframes.includes('scale'), 'entrance is opacity only')
  assert.ok(/\.pre \{[^}]*min-height: 0/s.test(css), 'long code scrolls inside the capped box')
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
  // v-next — صورتا العلامة الجديدة كما هما داخل الثيم؛ لا إعادة رسم.
  assert.ok(
    mascot.includes('mark-light.png') && mascot.includes('mark-dark.png') && mascot.includes('<img'),
    'the user mark art renders as-is (theme pair)'
  )
  const mascotCss = read('src/components/session/GemoMascot.module.css')
  assert.ok(!mascotCss.includes('filter') && !mascotCss.includes('box-shadow'), 'no filter/shadow over the image')
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('titleMark'), 'the extra mark under the greeting is gone')
})
