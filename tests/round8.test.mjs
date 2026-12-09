#!/usr/bin/env node
// Round 8 contract tests — ثيم رباعي، ذاكرة مرئية، بريفيو متكامل، تميمة، تصميم Providers
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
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

test('الثيمات: رباعية — الدارك أصلي والناعم ثيم منفصل يتبع الواجهة', () => {
  const settings = read('src/services/settings.ts')
  assert.ok(settings.includes("'light' | 'dark' | 'soft' | 'system'"), 'ThemePreference must include soft')
  assert.ok(settings.includes("saved === 'light' || saved === 'dark' || saved === 'soft'"), 'stored-pref whitelist must accept soft')
  const theme = read('src/app/theme.ts')
  assert.ok(theme.includes("data-ds-soft-theme"), 'soft body attribute missing')
  assert.ok(theme.includes("preference === 'soft' ? 'dark' : preference"), 'soft must resolve to dark family')
  const css = read('src/app/theme.css')
  assert.ok(css.includes('body[data-ds-dark-theme][data-ds-soft-theme]'), 'soft block missing')
  // الجولة 10: قاعدة Soft جذرية — المتداخلة كانت تُترجم سلالياً ميتاً لا يطابق شيئاً
  assert.ok(!css.includes('body[data-ds-dark-theme] body[data-ds-dark-theme][data-ds-soft-theme]'), 'soft rule must NOT compile to a dead descendant selector')
  assert.ok(css.includes('rgb(36, 32, 25)'), 'soft warm base must match the ThemeCards preview #242019')
  const darkBlock = css.slice(css.indexOf('body[data-ds-dark-theme] {'), css.indexOf('الجولة 10 — الثيم «الناعم» من الجذور'))
  assert.ok(darkBlock.includes('--dsw-static-neutral-bluish-950'), 'dark must keep the ORIGINAL app palette')
  const cards = read('src/components/settings/ThemeCards.tsx')
  assert.ok(cards.includes("'soft'") && cards.includes('Coffee'), 'soft card missing')
  const cssCards = read('src/components/settings/ThemeCards.module.css')
  assert.ok(cssCards.includes('repeat(4, minmax(0, 1fr))'), 'cards grid must be overflow-safe 4 columns')
})

test('الذاكرة: سجل نشاط الوكيل + المفتاح الرئيسي ظاهر', () => {
  const extract = read('src/services/memory/extract.ts')
  assert.ok(extract.includes('useMemoryActivity') && extract.includes('finishActivity'), 'extraction must record activity')
  const studio = read('src/components/settings/MemoryStudio.tsx')
  assert.ok(studio.includes('<MemoryActivityLog />'), 'activity log must render')
  assert.ok(studio.includes('<MemoryMasterSwitch />'), 'master switch must render')
  assert.ok(studio.includes("setEngineSetting('memoryEnabled'"), 'switch must control memoryEnabled')
})

test('البريفيو: جسر الشات + إطار احترافي', () => {
  const bridge = read('src/services/preview/chatPreviewSync.ts')
  assert.ok(bridge.includes('syncLiveProjectFile'), 'updates must sync changed files only')
  assert.ok(bridge.includes('`chat-${sessionId}`'), 'session-scoped stable entry required')
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('syncChatDeliveryPreview'), 'stream must fire the bridge on reply done')
  const panel = read('src/components/artifacts/WebProjectPanel.module.css')
  assert.ok(!panel.includes('0 10px 30px'), 'bloom shadow ring must stay removed')
})

test('التميمة: كبسولة حالة دائمة فوق صندوق الإرسال (v0.7.1)', () => {
  const mascot = read('src/components/chatInput/GemoComposerMascot.tsx')
  assert.ok(mascot.includes('gemo-mascot-animated.webp'), 'animated mascot asset required')
  // v0.7.1 — الكبسولة تظهر دائماً ولا تُفكّك أبداً (أمر «يصير يظهر دائماً ما
  // يختفي»): لا mounted/unmount — حالات تتبدل crossfade والجذر ثابت.
  assert.ok(!mascot.includes('setMounted(false)'), 'the status capsule must never unmount')
  assert.ok(mascot.includes('statusOfPhase') && mascot.includes('MASCOT_STATUS_PHRASE'), 'status system must follow the agent runtime phase')
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes('runtimePhase') && input.includes('<GemoComposerMascot'), 'mascot must be driven by streaming + runtime phase')
})

test('Providers: تصميم كرياتيف + حاشية الخصوصية', () => {
  const tsx = read('src/components/settings/ProviderCenter.tsx')
  assert.ok(tsx.includes('pcSubtitle') && tsx.includes('pcSecurityNote'), 'header subtitle + security note required')
  const css = read('src/components/settings/ProviderCenter.module.css')
  assert.ok(css.includes('.itemActive::before'), 'active accent bar required')
  const en = read('src/i18n/en.ts')
  assert.ok(en.includes("pcSubtitle:") && en.includes("pcSecurityNote:"), 'en keys missing')
})

test('جودة التنفيذ: بروتوكول بأسلوب البحث العميق داخل DEV_LOOP', () => {
  const engine = read('src/services/chat/store/engine.ts')
  assert.ok(engine.includes('EXECUTION QUALITY PROTOCOL'), 'protocol missing')
  assert.ok(engine.includes('Bounded retries') && engine.includes('Batch independent tool calls'), 'retry/batch rules missing')
})

test('المزودون: لا تكرار للمزود المدمج عند الإقلاع بعد جلسة محفوظة', () => {
  const store = read('src/services/providers/store.ts')
  assert.ok(store.includes('for (const preset of builtinProviders()) {\n      byId.delete(preset.id)'), 'builtin ids must be removed from byId before merging locals')
})
