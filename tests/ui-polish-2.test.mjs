#!/usr/bin/env node
/**
 * ui-polish-2 — الجولة الثانية (أوامر 2026-12-20):
 *  1. صفحة تسجيل الدخول: شُيل كلام الحشو (quota note + صف Help/Terms/Privacy)
 *     والـ subtitle صار سطراً واحداً، وصورة الـ art استُبدلت بالمرجع الجديد.
 *  2. التميمة في وسط الشات كبرت على الديسكتوب (72px) والهاتف بقي 48px.
 *  3. أيقونا رأس السايدبار صارا Lucide رسميين (ListChecks / PanelLeftClose).
 *  4. الـ wordmark «Gemo» بخط Montserrat المحلي.
 *  5. سطر Thinking في الشات رمادي هادئ ولمعانه بقاعدة رمادية.
 *  6. التايملاين على الهاتف: صفوف أوضح للمس وشريط شجرة أضيق على الشاشات الضيقة.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

/* ---------- 1. صفحة تسجيل الدخول ---------- */

test('ui-polish-2: sign-in card lost the filler and legal rows', () => {
  const tsx = read('src/components/auth/SignInCard.tsx')
  for (const dead of ['authQuotaNote', 'authFooterHelp', 'authFooterTerms', 'authFooterPrivacy', 'legalRow', 'styles.legal']) {
    assert.ok(!tsx.includes(dead), `${dead} is not rendered in SignInCard`)
  }
  assert.ok(tsx.includes('brand/brand-art.webp'), 'the new reference art still renders')
  const css = read('src/components/auth/SignInCard.module.css')
  assert.ok(!css.includes('.legal'), 'the legal styles are deleted from the module')
  const i18n = read('src/i18n/en.ts')
  for (const key of ['authQuotaNote', 'authFooterHelp', 'authFooterTerms', 'authFooterPrivacy']) {
    assert.ok(!i18n.includes(key), `${key} removed from i18n`)
  }
  assert.ok(i18n.includes("authSubtitle: 'Sign in to continue to Gemo.'"), 'the subtitle is one short line')
})

test('ui-polish-2: the sign-in art file is a real WebP from the user reference', () => {
  const rel = 'src/assets/brand/brand-art.webp'
  assert.ok(existsSync(resolve(root, rel)), 'brand-art.webp exists')
  const buf = readFileSync(resolve(root, rel))
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF', 'webp RIFF header')
  assert.equal(buf.toString('ascii', 8, 12), 'WEBP', 'webp payload')
})

/* ---------- 2. التميمة على الديسكتوب ---------- */

test('ui-polish-2: mascot grows on desktop only, phone stays 48px', () => {
  const css = read('src/components/session/GemoMascot.module.css')
  const art = css.match(/\.art \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(art.includes('width: 84px') && art.includes('height: 84px'), 'desktop art is 84px')
  const mobile = css.match(/@media not all and \(min-width: 768px\) \{[\s\S]*\}/)?.[0] ?? ''
  assert.ok(mobile.includes('width: 48px') && mobile.includes('height: 48px'), 'phone art stays 48px')
  assert.ok(!css.includes('filter') && !css.includes('box-shadow'), 'still no filter/shadow over the image')
})

/* ---------- 3. أيقونات رأس السايدبار ---------- */

test('ui-polish-2: sider top actions use official Lucide icons', () => {
  const sider = read('src/components/sider/Sider.tsx')
  assert.ok(sider.includes('ListChecks') && sider.includes('PanelLeftClose'), 'the new lucide icons are used')
  assert.ok(!sider.includes('IconSelectListOutline16') && !sider.includes('IconPanelLeftOutline16'), 'the old glyphs are gone')
  const registry = read('src/components/base/heroIcons.tsx')
  assert.ok(registry.includes("'list-checks': pick('ListChecks')"), 'list-checks resolves to official Lucide')
  assert.ok(registry.includes("'panel-left-close': pick('PanelLeftClose')"), 'panel-left-close resolves to official Lucide')
  const mood = read('src/components/base/lucideMood.tsx')
  assert.ok(mood.includes("defineHero('list-checks')") && mood.includes("defineHero('panel-left-close')"), 'lucideMood exports both')
})

/* ---------- 4. خط Montserrat للـ wordmark ---------- */

test('ui-polish-2: the Gemo wordmark uses the local Montserrat font', () => {
  const fonts = read('src/app/fonts.css')
  assert.ok(fonts.includes("font-family: 'Montserrat'"), 'Montserrat @font-face exists')
  const buf = readFileSync(resolve(root, 'src/assets/fonts/montserrat.woff2'))
  assert.equal(buf.toString('ascii', 0, 4), 'wOF2', 'montserrat.woff2 is a real woff2')
  const siderCss = read('src/components/sider/Sider.module.css')
  const appName = siderCss.match(/\.appName \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(appName.includes("'Montserrat'"), 'the wordmark font-family is Montserrat')
})

/* ---------- 5. سطر Thinking الرمادي ---------- */

test('ui-polish-2: the thinking line is quiet gray with a gray shimmer base', () => {
  const css = read('src/components/messages/timeline/Reasoning.module.css')
  const trigger = css.match(/\.trigger \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(trigger.includes('color: var(--dsw-alias-label-tertiary)'), 'the trigger line is gray')
  const label = css.match(/\.triggerLabel \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(label.includes('color: inherit'), 'the trigger label inherits the gray trigger color')
  assert.ok(css.includes('.triggerLabel [data-active]'), 'the shimmer root is targeted directly (its own vars would win otherwise)')
  assert.ok(css.includes('--text-shimmer-base-color: var(--dsw-alias-label-tertiary)'), 'the live shimmer base is gray too')
})

/* ---------- 6. التايملاين على الهاتف ---------- */

test('ui-polish-2: timeline phone rows are touch-friendly and narrow screens get a thinner rail', () => {
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')
  const phone = css.match(/@media \(max-width: 600px\) \{[\s\S]*?\n\}/)?.[0] ?? ''
  assert.ok(phone.includes('min-height: 36px'), 'rows get a taller touch target on phones')
  assert.ok(css.includes('@media (max-width: 420px)'), 'a narrow-phone breakpoint exists')
  const narrow = css.slice(css.indexOf('@media (max-width: 420px)'))
  assert.ok(narrow.includes('width: 20px') && narrow.includes('padding-inline-start: 24px'), 'the rail narrows with more text space')
  // عقد الحركات ما انلمست
  assert.ok(css.includes('tl-row-in') && css.includes('tl-list-in'), 'timeline animations contract kept')
})

test('ui-polish-2: sidebar selection keeps rows neutral and only marks select mode edges', () => {
  const sider = read('src/components/sider/Sider.tsx')
  assert.ok(sider.includes("tooltip={selecting ? t('selectExit') : undefined}"), 'the normal-mode Select tooltip is hidden')
  const item = read('src/components/sider/SessionItem.tsx')
  assert.ok(item.includes('selecting && styles.itemSelecting'), 'selection-mode edges are conditional')
  assert.ok(item.includes('selecting && selected && styles.selected'), 'selected rows do not leak into normal mode')
  const css = read('src/components/sider/SessionItem.module.css')
  const selected = css.match(/\.item\.selected \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(selected.includes('background-color: transparent'), 'selected rows have no blue fill')
  assert.ok(!selected.includes('brand-primary'), 'selected rows have no brand-blue highlight')
  assert.ok(css.includes('.itemSelecting'), 'select-mode edges have their own state')
  const checked = css.match(/\.checkboxChecked \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(!checked.includes('brand-primary'), 'checkboxes use neutral selection color')
})
