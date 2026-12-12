#!/usr/bin/env node
// Round 13 contract tests — v0.8.2: تميمة واحدة بقبعة الساحر داخل لوحة ثيم،
// لوحة Providers أهدأ وأقل كلاماً، وأيقونات Beta بوزن ومقاس واحدين.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('v0.8.2: تميمة واحدة فقط — صورة الساحر دائماً، بلا نسخة ليل/نهار', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('isNightHour') && !welcome.includes('night='), 'no day/night switch')
  assert.ok(!mascot.includes('night'), 'mascot component takes no night variant')
  // v2.2.0-update (R6) — صورة المستخدم (الساحر الدائري) هي النسخة الوحيدة،
  // منسوخة حرفيًا (نفس md5) وغير معدّلة — الاختبار يثبّت البصمة حتى لا
  // يعيد أي تحديث لاحق ضغطها أو تعديلها دون قصد.
  assert.ok(mascot.includes('gemo-wizard.png'), 'the wizard image is the single mascot')
  const wizard = readFileSync(resolve(root, 'src/assets/brand/gemo-wizard.png'))
  const fingerprint = createHash('md5').update(wizard).digest('hex')
  assert.equal(fingerprint, 'df3c3d6cac6339ff6ca6d1ac3f29cbaa', 'the wizard image is byte-identical to the user upload')
})

test('v0.8.2: التميمة داخل لوحة مستديرة لا دائرية، بلا ظل أو فلتر', () => {
  const css = read('src/components/session/GemoMascot.module.css')
  const plate = css.match(/\.plate \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(plate.includes('border-radius: 30px'), 'rounded square plate, not a circle')
  assert.ok(plate.includes('background: var(--dsw-alias-bg-elevated)'), 'plate follows the theme surface')
  assert.ok(!/border-radius:\s*50%/.test(css), 'no circular crop')
  assert.ok(!css.includes('box-shadow') && !css.includes('filter') && !css.includes('animation'), 'no effects')
})

test('v0.8.2: لوحة Providers هادئة — بلا تدرّج أو ظل', () => {
  const css = read('src/components/settings/ProviderCenter.module.css')
  assert.ok(!css.includes('linear-gradient'), 'no decorative gradients')
  const header = css.match(/\.header \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(header.includes('background: var(--dsw-alias-bg-elevated)'), 'flat header surface')
  const item = css.match(/\.item:hover \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(!item.includes('box-shadow') && !item.includes('translateY'), 'rows do not jump on hover')
})

test('v0.8.2: نصوص Providers أقصر', () => {
  const en = read('src/i18n/en.ts')
  const subtitle = en.match(/pcSubtitle: '([^']*)'/)?.[1] ?? ''
  const note = en.match(/pcSecurityNote: '([^']*)'/)?.[1] ?? ''
  assert.ok(subtitle.length > 0 && subtitle.split(' ').length <= 6, 'subtitle is a short line')
  assert.ok(note.split(' ').length <= 5, 'security note is a short line')
  assert.ok(en.includes("providerBuiltInManaged: 'Managed'"), 'built-in note shortened')
})

test('v0.8.2: أيقونات Beta بوزن ومقاس موحّدين', () => {
  const duotone = read('src/components/base/duotoneIcons.tsx')
  assert.ok(!duotone.includes('OPTICAL_SCALE'), 'no optical size inflation')
  assert.ok(duotone.includes('strokeWidth={SW}'), 'one stroke weight for every icon')
  assert.ok(!/strokeWidth=\{(strokeWidth|strokeWidth \?\?)/.test(duotone), 'call-site weights do not leak in')
})
