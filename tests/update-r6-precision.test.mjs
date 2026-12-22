#!/usr/bin/env node
/**
 * update-r6 — إصلاح الجذور الأربعة الكبرى (أوامر 2026-12-19):
 *
 *  1. بطاقة السؤال (الدائرة الصفراء): سطر «اكتب جوابك…» كان div بـ
 *     content-box فعرضه 100% + حشوة 20px كان يكسر حافة البطاقة اليمنى
 *     (زر الإرسال ملاصق للحد). الآن كل عنصر داخل البطاقة border-box.
 *  2. صفحة الإعدادات على الهاتف/الأيفون: نمط إعدادات iOS المعروف عالمياً —
 *     قائمة أقسام مكدّسة + زر عودة، بدل الشرائح الأفقية المقصوصة عند الحافة.
 *  3. صفحة المزودين من الصفر: بلا ارتفاع مقفول (لم يعد أسفل اللوحة يُقص)،
 *     حالة فراغ «No API providers yet» مع زر «Add provider» كما في الصورة،
 *     والقائمة يسار + لوحة يمين بمقاسات المرجع.
 *  4. سرعة الإخراج +100% ثانية (12ms → 6ms) + كاش الجلسات 8 → 12
 *     + راصد النسخة (/version) الذي ينهي جذر «التصليح لا يظهر على جهازي».
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { pacedText: pt } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

/* ---------- 1. بطاقة السؤال: جذر الفيض ---------- */

test('update-r6 question card: every element inside the card is border-box (the free-text row no longer breaks the right edge)', () => {
  const css = read('src/components/messages/InteractiveCards.module.css')
  assert.ok(
    css.includes('.card,\n.card *'),
    'the module declares box-sizing: border-box for the card and everything inside it'
  )
  const cardBlock = css.slice(css.indexOf('.card {'), css.indexOf('.cardDocked {'))
  assert.ok(cardBlock.includes('box-sizing: border-box'), 'the card keeps its own border-box root fix')
  const dock = read('src/components/messages/QuestionDock.module.css')
  assert.ok(dock.includes('margin-bottom: 10px'), 'the docked card keeps breathing room above the composer (no merge)')
})

/* ---------- 2. إعدادات الهاتف: نمط iOS المعروف ---------- */

test('update-r6 mobile settings: stacked section list + back navigation (the globally-known iOS pattern)', () => {
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('useIsMobile'), 'the settings page reads the app-wide mobile breakpoint')
  assert.ok(dialog.includes("mobileView"), 'a view state switches between the list and the section screen')
  assert.ok(dialog.includes('styles.mobileList'), 'the stacked section list is rendered')
  assert.ok(dialog.includes('styles.mobileRow'), 'each section is a quiet row')
  assert.ok(dialog.includes('styles.mobileBack'), 'a back button returns from a section to the list')
  const css = read('src/components/settings/Settings.module.css')
  assert.ok(css.includes('.mobileRow'), 'the mobile row style exists')
  const mobileBlock = css.slice(css.indexOf('.mobileList'))
  assert.ok(mobileBlock.includes('min-height: 52px'), 'rows are a comfortable touch target')
  assert.ok(css.includes('@media not all and (min-width: 768px)'), 'the phone media query exists')
})

/* ---------- 3. صفحة المزودين من الصفر ---------- */

test('update-r6 provider page: no locked height, reference rail, and the image-exact empty state', () => {
  const css = read('src/components/settings/ProviderCenter.module.css')
  const shell = css.slice(css.indexOf('.shell {'), css.indexOf('.rail {'))
  assert.ok(!/(^|\n\s{2})height: clamp/.test(shell), 'the locked height that clipped the panel bottom is gone')
  assert.ok(shell.includes('min-height: 0') || shell.includes('min-height: clamp'), 'open height prevents panel cutoff')
  const panel = css.slice(css.indexOf('.panel {'), css.indexOf('.panelHead'))
  assert.ok(!panel.includes('overflow-y: auto'), 'the panel no longer double-scrolls inside the page')
  assert.ok(css.includes('.emptyState'), 'the API providers empty state exists')
  assert.ok(css.includes('.emptyAdd'), 'the Add provider CTA exists')

  const component = read('src/components/settings/ProviderCenter.tsx')
  assert.ok(component.includes('ApiProvidersEmptyPanel'), 'the empty panel component is wired')
  assert.ok(component.includes("t('pcNoProvidersYet')"), 'the empty title uses the exact image wording')
  assert.ok(component.includes("t('pcAddProvider')"), 'the green CTA uses the exact image wording')
  assert.ok(component.includes('revealingForm'), 'Add provider reveals the add form in place')
  const i18n = read('src/i18n/en.ts')
  assert.ok(i18n.includes("pcNoProvidersYet: 'No API providers yet'"), 'empty-state copy matches the reference image')
  assert.ok(i18n.includes("pcAddProvider: 'Add provider'"), 'CTA copy matches the reference image')
})

/* ---------- 4. السرعة والكاش وراصد النسخة ---------- */

test('update-r6 speed: paced catch-up tick halved again 12ms → 6ms (+100%)', () => {
  assert.equal(pt.TEXT_RENDER_PACE_MS, 6, 'reveal interval 12ms → 6ms')
  assert.equal(pt.TEXT_RENDER_IMMEDIATE, 512, 'small deltas stay instant')
})

test('update-r6 cache: in-memory sessions 8 → 12', () => {
  const core = read('src/services/chat/store/core.ts')
  assert.ok(core.includes('const SESSION_CACHE_LIMIT = 12'), 'session cache limit raised to 12')
})

test('update-r6 version radar: the app reloads itself when a new build is live', () => {
  assert.ok(existsSync(resolve(root, 'src/services/versionCheck.ts')), 'the version-check service exists')
  const service = read('src/services/versionCheck.ts')
  assert.ok(service.includes("querySelector('meta[name=\"application-version\"]')"), 'the running build version is read from the HTML meta')
  assert.ok(service.includes("fetch('/version'"), 'the live version is polled from the public /version route')
  assert.ok(service.includes('sessionStorage.getItem(RELOAD_GUARD_KEY)'), 'a session guard prevents reload loops')
  assert.ok(service.includes('visibilitychange'), 'returning to the tab re-checks immediately')
  const app = read('src/app/App.tsx')
  assert.ok(app.includes('startVersionChecks'), 'the app starts the version radar')
  assert.ok(app.includes('setVersionCheckStreamProbe'), 'a stream probe keeps live replies safe from reloads')
})
