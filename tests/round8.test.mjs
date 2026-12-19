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
import { existsSync } from 'node:fs'
const exists = (rel) => existsSync(resolve(root, rel))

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
  /* v2.22 — خيارات الثيم نص فقط بلا أيقونات؛ بطاقة Soft تُعرف بمعرّفها ولوحتها الدافئة */
  assert.ok(
    cards.includes("'soft'") && cards.includes('avatarMenuSettingsDialogThemeSelectSoftOption') && cards.includes('#242019'),
    'soft card missing (icon-free, identified by label + warm palette)'
  )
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

test('البريفيو: v2.18 — أُزيلت لوحتا المعاينة الجانبيتان من الواجهة (المعاينة داخل الصندوق نفسه)', () => {
  const app = read('src/app/App.tsx')
  assert.ok(!app.includes('ArtifactsPanel'), 'artifacts side panel is not mounted')
  assert.ok(!app.includes('WebProjectPanel'), 'web project side panel is not mounted')
  assert.ok(!exists('src/components/artifacts'), 'artifacts panel components deleted')
  const tools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(!tools.includes('openLiveArtifact'), 'delivered files no longer auto-open a preview panel')
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(!stream.includes('syncChatDeliveryPreview'), 'stream no longer pushes delivered files into a side preview panel')
  assert.ok(!stream.includes('finishLiveProjectBuild'), 'stream no longer finalises a live project panel')
  const codeBlock = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(codeBlock.includes('PreviewPane'), 'inline Code|Preview stays the one preview surface')
})

test('التميمة: أُزيلت تماماً من فوق صندوق الإرسال (v0.7.3)', () => {
  // v0.7.3 — أمر المستخدم: لا تميمة ولا نص «Gemo» فوق صندوق الإرسال إطلاقاً.
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!input.includes('GemoComposerMascot'), 'mascot must not render above the composer')
  // v2.2 — أمر المستخدم: «Generating…» كان يظهر مرتين (صندوق الإرسال +
  // منطقة الرد). سطر الحالة الحي أُزيل من صندوق الإرسال من الجذور؛ مصدره
  // الوحيد الآن منطقة الرد (رأس الخط الزمني/التفكير) عبر toolLiveStatus
  // الذي يستمد طور المحرك الحقيقي (T2 محفوظ هناك لا هنا).
  assert.ok(!input.includes('liveStatusTitle'), 'composer must not render a live status title (v2.2)')
  assert.ok(!input.includes('liveRow'), 'composer live status row removed from the roots (v2.2)')
  const replyArea = read('src/components/messages/timeline/toolLiveStatus.ts')
  assert.ok(replyArea.includes('runtimePhase'), 'reply-area live status must derive from the real engine phase (T2)')
  assert.ok(!exists('src/components/chatInput/GemoComposerMascot.tsx'), 'mascot component deleted')
  assert.ok(!exists('src/components/chatInput/mascotStatusText.ts'), 'status phrases file deleted')
  const en = read('src/i18n/en.ts')
  assert.ok(!en.includes('mascotStatus'), 'mascot status i18n keys removed')
})

test('Providers: تصميم كرياتيف + حاشية الخصوصية', () => {
  const tsx = read('src/components/settings/ProviderCenter.tsx')
  // v3.1 — العنوان الزائد أُزيل من الجذور؛ حاشية الأمان تبقى.
  assert.ok(tsx.includes('pcSecurityNote'), 'security note required')
  assert.ok(!tsx.includes('pcSubtitle'), 'verbose header subtitle removed')
  const css = read('src/components/settings/ProviderCenter.module.css')
  assert.ok(css.includes('.itemActive::before'), 'active accent bar required')
  const en = read('src/i18n/en.ts')
  assert.ok(en.includes("pcSecurityNote:"), 'en key missing')
})

test('جودة التنفيذ: بروتوكول بأسلوب البحث العميق — حُذفت وحدة DEV_LOOP الميتة', () => {
  // v0.9.0 — وحدة DEV_LOOP حُذفت بالكامل (تحيل لأدوات غير موجودة في السجل
  // مثل write_file). الوحدات الحية تبقى في prompt/modules.ts.
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  assert.ok(!modulesSrc.includes('DEV_LOOP'), 'DEV_LOOP must be deleted')
  assert.ok(!modulesSrc.includes('write_file'), 'no phantom tool names in prompt modules')
  assert.ok(modulesSrc.includes("xml('tool_policy'"), 'live modules stay')
})

test('المزودون: لا تكرار للمزود المدمج عند الإقلاع بعد جلسة محفوظة', () => {
  const store = read('src/services/providers/store.ts')
  assert.ok(store.includes('for (const preset of builtinProviders()) {\n      byId.delete(preset.id)'), 'builtin ids must be removed from byId before merging locals')
})
