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

test('v0.8.2: تميمة واحدة فقط — شخصية الساحر نفسها في الثيمين (R11)', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('isNightHour') && !welcome.includes('night='), 'no day/night switch')
  assert.ok(!mascot.includes('night'), 'mascot component takes no night variant')
  // R11 (أمر «في وسط شات صوره غيررها بي هذذه بي دقه نفسها» + «تدقيق مع
  // ثيمات بي دقه»): نفس الشخصية (الساحر بالنجوم والهلال) في نسختين
  // متطابقتي التكوين — فاتحة وداكنة — والتبديل بثيم التطبيق نفسه عبر CSS.
  assert.ok(mascot.includes('gemo-wizard-light.png') && mascot.includes('gemo-wizard-dark.png'), 'the same wizard character, one art per theme')
  const mascotCss = read('src/components/session/GemoMascot.module.css')
  assert.ok(mascotCss.includes("body[data-ds-dark-theme]"), 'the switch is the app theme attribute')
  for (const art of ['src/assets/brand/gemo-wizard-light.png', 'src/assets/brand/gemo-wizard-dark.png']) {
    const bytes = readFileSync(resolve(root, art))
    assert.ok(bytes.length > 100_000, `${art} is the full-quality user art`)
  }
  // الأصل القديم لم يعد يُستخدم — الأصول الجديدة هي المرجع الوحيد.
  assert.ok(!mascot.includes('gemo-wizard.png'), 'the old single art is no longer referenced')
})

test('v2.3: التميمة بلا لوحة — أيقونة دائرية فقط (أمر «زيله خلي فقط ايقونه دائريه»)', () => {
  const css = read('src/components/session/GemoMascot.module.css')
  assert.ok(!css.includes('.plate'), 'the plate rule is deleted from the roots')
  assert.ok(!css.includes('border:'), 'no frame around the icon at all')
  assert.ok(!css.includes('background:'), 'no surface behind the icon')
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

test('v2.5: أيقونات Lucide الرسمية بمقاس موحّد وشبكة 24', () => {
  const hero = read('src/components/base/heroIcons.tsx')
  assert.ok(!hero.includes('OPTICAL_SCALE'), 'no optical size inflation')
  assert.ok(hero.includes('width={px}') && hero.includes('height={box}'), 'requested px drives the svg box')
  assert.ok(hero.includes('viewBox="0 0 24 24"'), 'the 24px Lucide grid is preserved')
  assert.ok(hero.includes("from 'lucide-react'"), 'Lucide React components render the icons')
})
