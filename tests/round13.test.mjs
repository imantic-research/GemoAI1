#!/usr/bin/env node
// Round 13 contract tests — v0.8.2: تميمة واحدة بقبعة الساحر داخل لوحة ثيم،
// لوحة Providers أهدأ وأقل كلاماً، وأيقونات Beta بوزن ومقاس واحدين.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('v0.8.2: تميمة واحدة فقط — نفس شخصية السورا في الثيمين (v2.7)', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('isNightHour') && !welcome.includes('night='), 'no day/night switch')
  assert.ok(!mascot.includes('night'), 'mascot component takes no night variant')
  // v-next (أمر «حدّث الأيقونة في وسط الشات وفي كل مكان»): علامة Gemo
  // الجديدة في نسختين متطابقتين — داكنة للفاتح وفاتحة للداكن (الإسناد
  // بلون الرسم) — والتبديل بثيم التطبيق نفسه عبر CSS.
  assert.ok(mascot.includes('mark-light.png') && mascot.includes('mark-dark.png'), 'the same Gemo mark, one art per theme')
  const mascotCss = read('src/components/session/GemoMascot.module.css')
  assert.ok(mascotCss.includes("body[data-ds-dark-theme]"), 'the switch is the app theme attribute')
  for (const art of ['src/assets/brand/mark-light.png', 'src/assets/brand/mark-dark.png']) {
    const bytes = readFileSync(resolve(root, art))
    assert.ok(bytes.length > 10_000, `${art} is the full-quality user art`)
  }
  // كل أصول الشخصيات القديمة (الساحر والتميمة القديمة) لم تبقَ على القرص.
  assert.ok(!mascot.includes('gemo-wizard'), 'the old wizard art is no longer referenced')
  assert.ok(!existsSync(resolve(root, 'src/assets/brand/gemo-wizard-light.png')), 'old wizard light art deleted')
  assert.ok(!existsSync(resolve(root, 'src/assets/brand/gemo-wizard-dark.png')), 'old wizard dark art deleted')
  assert.ok(!existsSync(resolve(root, 'src/assets/brand/gemo-mascot.png')), 'old mascot art deleted')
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
  // v3.1 / Turn 5 — القشرة نفسها مفتوحة وهادئة بلا بطاقة أو خلفية رمادية زائدة
  const shell = css.match(/\.shell \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(
    shell.includes('background: transparent') || shell.includes('background: var(--dsw-alias-bg-elevated)'),
    'flat shell surface'
  )
  assert.ok(!css.match(/\.header \{/), 'the verbose header card is gone from the roots')
  const item = css.match(/\.item:hover \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(!item.includes('box-shadow') && !item.includes('translateY'), 'rows do not jump on hover')
})

test('v3.1: نصوص Providers نقية — بلا عنوان زائد ولا تلميحات', () => {
  const en = read('src/i18n/en.ts')
  const note = en.match(/pcSecurityNote: '([^']*)'/)?.[1] ?? ''
  assert.ok(note.split(' ').length <= 5, 'security note is a short line')
  // v3.1 (أمر «خليه تصميم جوده إحترافي نقي مافيه اللخبط») — لا عنوان
  // ولا شارات شارحة ولا زر setup ولا تلميحات نصية زائدة.
  assert.ok(!en.includes('pcSubtitle:'), 'the subtitle line is gone')
  assert.ok(!en.includes('providerBuiltInManaged:'), 'the Managed badge is gone')
  assert.ok(!en.includes('pcSetupButton:'), 'the Provider setup button is gone')
  assert.ok(!en.includes('pcTestConnection:'), 'the footer test button is gone')
  // وإصلاح «تتعاد مرتين تبع claude»: مفتاح رسالة العنوان المكرر موجود.
  assert.ok(en.includes('pcDuplicateUrl:'), 'duplicate endpoint message exists')
})

test('v2.5: أيقونات Lucide الرسمية بمقاس موحّد وشبكة 24', () => {
  const hero = read('src/components/base/heroIcons.tsx')
  assert.ok(!hero.includes('OPTICAL_SCALE'), 'no optical size inflation')
  assert.ok(hero.includes('width={px}') && hero.includes('height={box}'), 'requested px drives the svg box')
  assert.ok(hero.includes('viewBox="0 0 24 24"'), 'the 24px Lucide grid is preserved')
  assert.ok(hero.includes("from 'lucide-react'"), 'Lucide React components render the icons')
})
