#!/usr/bin/env node
// v2.3 contract tests — الأوامر الجديدة: أيقونات Freehand Duotone حقيقية دائمة،
// حذف Background/Accent من صفحة المظهر، حذف إدارة الذاكرة المؤطّرة بالأحمر،
// تميمة بلا لوحة، ونظام صوت معاد البناء (إملاء حي أولاً + أنيميشن يتبع الصوت).
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

test('v2.3: منظومة Freehand Duotone دائمة — لا مفتاح Stable/Beta إطلاقاً', () => {
  // 1) لا حالة ولا زر ولا سمة: منظومة الأيقونات واحدة في كل الصفحات.
  const settings = read('src/services/settings.ts')
  assert.ok(!settings.includes('iconMood') && !settings.includes('IconMood'), 'icon mood state deleted from the roots')
  assert.ok(settings.includes("removeItem('chat-demo:icon-mood')"), 'legacy icon-mood key purged')
  const settingsUi = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(!settingsUi.includes('iconMood'), 'no icon mood toggle in General settings')
  const appearance = read('src/app/appearance.ts')
  // v2.3 — لا تطبيق لسمة المود؛ السمة القديمة فقط تُنظّف إن وُجدت.
  assert.ok(!appearance.includes("setAttribute('data-icon-mood'"), 'the icon-mood attribute is never applied')

  // 2) كل الأغلفة ترسم الـDuotone الحقيقي مباشرة بلا قراءة حالة.
  const wrappers = read('src/components/base/iconMood.tsx')
  assert.ok(wrappers.includes('DuotoneIcon name={duotoneName} size={size}'), 'makeMoodIcon always renders the duotone icon')
  const lucide = read('src/components/base/lucideMood.tsx')
  assert.ok(!lucide.includes('useIconMood'), 'lucide wrappers read no icon mood state')
  assert.ok(lucide.includes('<DuotoneIcon ref={ref} name={duotoneName}'), 'lucide wrappers always render the duotone icon')

  // 3) الخلفية المنقطة دائمة: طبقة زخرفية بلا أي شرط.
  const dots = read('src/components/session/DottedBackground.tsx')
  assert.ok(!dots.includes('useIconMood') && !dots.includes('return null'), 'dotted layer renders unconditionally')
})

test('v2.3: أيقونات Streamline Freehand Duotone الرسمية — مسارات حقيقية', () => {
  const duotone = read('src/components/base/duotoneIcons.tsx')
  // المسارات من ملفات SVG الرسمية: معبأة currentColor + طبقة تمييز بلون العلامة.
  assert.ok(duotone.includes("fill=\"currentColor\""), 'main layer = filled official paths in currentColor')
  assert.ok(duotone.includes("var(--dsw-alias-brand-primary, #3964fe)"), 'accent layer follows the theme brand color')
  // الأصل 24 شبكة رسمية.
  assert.ok(duotone.includes('viewBox="0 0 24 24"'), 'official 24px grid')
  // تحويلات هندسية للمشتقات (قلب أفقي/تدوير) على نفس الرسم.
  assert.ok(duotone.includes("mirror: 'translate(24 0) scale(-1 1)'"), 'mirror transform for derived icons')
  assert.ok(duotone.includes("r90: 'rotate(90 12 12)'"), 'rotation transform for derived icons')
  // فحص الأيقونات المطلوبة موجود في CI (npm run audit:icons) — هنا عقد الواجهة فقط.
  assert.ok(duotone.includes('DUOTONE_REGISTRY.circle'), 'missing names fall back to a visible icon')
})

test('v2.3: صفحة المظهر — Background و Accent حُذفا من الجذور', () => {
  const appearancePage = read('src/components/settings/AppearanceSettings.tsx')
  assert.ok(!appearancePage.includes('Background'), 'background section deleted')
  assert.ok(!appearancePage.includes('AccentColor'), 'accent section deleted')
  assert.ok(appearancePage.includes('Density') && appearancePage.includes('Motion'), 'density and reduce-motion remain')

  const settings = read('src/services/settings.ts')
  assert.ok(!settings.includes('backgroundStyle') && !settings.includes('BackgroundStyle'), 'background state deleted')
  assert.ok(!settings.includes('setAccent') && !settings.includes('AccentColor'), 'accent state deleted')
  assert.ok(settings.includes("removeItem('chat-demo:background-style')") && settings.includes("removeItem('chat-demo:accent-color')"), 'legacy keys purged')

  const appearance = read('src/app/appearance.ts')
  assert.ok(!appearance.includes('applyBackgroundStyle') && !appearance.includes('applyAccent'), 'appliers deleted')
  const app = read('src/app/App.tsx')
  assert.ok(!app.includes('bgCanvas') && !app.includes('bgLayer'), 'background layers removed from the app frame')
})

test('v2.3: صفحة الذاكرة — كتلة الإدارة اليدوية (المنطقة المؤطّرة بالأحمر) حُذفت', () => {
  const memory = read('src/components/settings/MemoryStudio.tsx')
  assert.ok(!memory.includes('AddPlaceholder'), 'add-memory input deleted')
  assert.ok(!memory.includes('SearchPlaceholder'), 'search box deleted')
  assert.ok(!memory.includes('filterChip'), 'filter chips deleted')
  assert.ok(!memory.includes('memoryList'), 'memory cards list deleted')
  assert.ok(!memory.includes('ClearConfirm'), 'clear-all dialog deleted')
  // المفتاح الرئيسي وسجل النشاط يبقيان: الذاكرة تعمل من الشات وتُرى هنا.
  assert.ok(memory.includes('MemoryMasterSwitch'), 'master switch stays')
  assert.ok(memory.includes('MemoryActivityLog'), 'activity log stays')
})

test('v2.3: التميمة — أيقونة دائرية فقط بلا لوحة', () => {
  const mascot = read('src/components/session/GemoMascot.tsx')
  assert.ok(!mascot.includes('plate'), 'plate wrapper deleted')
  const css = read('src/components/session/GemoMascot.module.css')
  assert.ok(!css.includes('border') && !css.includes('background'), 'no frame, no surface — the circular icon alone')
})

test('v2.3: الالتقاط — AudioWorklet + قيود ميكروفون كاملة + خطة بديلة', () => {
  const recorder = read('src/services/speech/recorder.ts')
  assert.ok(recorder.includes('AudioWorkletNode'), 'modern AudioWorklet capture')
  assert.ok(recorder.includes('createScriptProcessor'), 'script-processor fallback kept')
  assert.ok(recorder.includes('autoGainControl: true'), 'AGC keeps speech level steady')
  assert.ok(recorder.includes('startLevelProbe'), 'light level probe for live dictation animation')
})

test('v2.3: الإملاء الحي أولاً + أنيميشن الصوت يتبع الكلام الفعلي', () => {
  const hook = read('src/components/chatInput/useVoiceInput.ts')
  assert.ok(hook.includes("isBrowserDictationAvailable()"), 'checks the live browser engine first')
  assert.ok(hook.includes('startLevelProbe'), 'mic stays open as a level probe in live mode')
  assert.ok(hook.includes("'live'") && hook.includes("'asr'"), 'explicit session modes')

  const ui = read('src/components/chatInput/VoiceRecorder.tsx')
  assert.ok(ui.includes('--voice-level'), 'writes the live level into a CSS variable')
  assert.ok(ui.includes('getAnalyser'), 'reads the real analyser levels')

  const css = read('src/components/chatInput/VoiceRecorder.module.css')
  assert.ok(css.includes('blobA') && css.includes('blobB') && css.includes('blobC'), 'intertwined gradient blobs')
  assert.ok(css.includes('--voice-level'), 'glow and blobs breathe with the voice level')
  assert.ok(css.includes('body.motion-off'), 'reduce-motion stops the animation')
})

test('v2.3: صفحتا المزودين والشخصية بتفاصيل أيقونات Freehand', () => {
  const provider = read('src/components/settings/ProviderCenter.tsx')
  assert.ok(provider.includes('providerIdentityIcon'), 'every provider has a stable Freehand identity icon')
  assert.ok(provider.includes("return 'cloud'"), 'Gemo Cloud keeps its cloud icon')
  assert.ok(provider.includes('pcModelCount'), 'model count detail line')
  assert.ok(provider.includes('sectionBadge'), 'model sections carry icon badges')

  const personality = read('src/components/settings/CustomInstructions.tsx')
  assert.ok(personality.includes("icon: 'sparkles'"), 'personality cards carry Freehand icons')
  assert.ok(personality.includes('personalityCheck'), 'active card shows a check chip')
  assert.ok(personality.includes('STYLE_ICONS'), 'reply style options carry icons')
  assert.ok(personality.includes('fieldIcon'), 'field heads carry icon badges')
})
