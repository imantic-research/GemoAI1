#!/usr/bin/env node
// v2.4 contract tests — الأوامر الجديدة: أيقونات Heroicons الرسمية دائمة
// (Tailwind Labs — shadcn.io/icons/heroicons)، حذف Background/Accent من صفحة
// المظهر، حذف إدارة الذاكرة المؤطّرة بالأحمر، تميمة بلا لوحة، ونظام صوت
// معاد البناء (إملاء حي أولاً + أنيميشن يتبع الصوت).
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

test('v2.4: منظومة Heroicons الرسمية دائمة — لا مفتاح Stable/Beta إطلاقاً', () => {
  // 1) لا حالة ولا زر ولا سمة: منظومة الأيقونات واحدة في كل الصفحات.
  const settings = read('src/services/settings.ts')
  assert.ok(!settings.includes('iconMood') && !settings.includes('IconMood'), 'icon mood state deleted from the roots')
  assert.ok(settings.includes("removeItem('chat-demo:icon-mood')"), 'legacy icon-mood key purged')
  const settingsUi = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(!settingsUi.includes('iconMood'), 'no icon mood toggle in General settings')
  const appearance = read('src/app/appearance.ts')
  // v2.3 — لا تطبيق لسمة المود؛ السمة القديمة فقط تُنظّف إن وُجدت.
  assert.ok(!appearance.includes("setAttribute('data-icon-mood'"), 'the icon-mood attribute is never applied')

  // 2) كل الأغلفة ترسم HeroIcon الرسمي مباشرة بلا قراءة حالة.
  const wrappers = read('src/components/base/iconMood.tsx')
  assert.ok(wrappers.includes('<HeroIcon name={name} size={size}'), 'makeMoodIcon always renders the official icon')
  const lucide = read('src/components/base/lucideMood.tsx')
  assert.ok(!lucide.includes('useIconMood'), 'lucide wrappers read no icon mood state')
  assert.ok(lucide.includes('<HeroIcon ref={ref} name={heroName} size='), 'lucide wrappers always render the official icon')

  // 3) الخلفية المنقطة دائمة: طبقة زخرفية بلا أي شرط.
  const dots = read('src/components/session/DottedBackground.tsx')
  assert.ok(!dots.includes('useIconMood') && !dots.includes('return null'), 'dotted layer renders unconditionally')
})

test('v2.5: أيقونات Lucide الرسمية — من حزمة lucide-react المنشورة', () => {
  const hero = read('src/components/base/heroIcons.tsx')
  // v2.5 (أمر «Lucide Icons for React»): كل عنصر في السجل مكوّن Lucide رسمي.
  assert.ok(hero.includes('HERO_REGISTRY'), 'icon registry exists')
  assert.ok(hero.includes("from 'lucide-react'"), 'imports come from lucide-react')
  assert.ok(!hero.includes('<path'), 'no hand-drawn path data')
  assert.ok(hero.includes('viewBox="0 0 24 24"'), 'official 24px grid')
  assert.ok(hero.includes("FALLBACK_ICON = 'puzzle-piece'"), 'missing names fall back to a visible icon')
  assert.ok(hero.includes('DUOTONE_ALIASES'), 'legacy names resolve to official icons')
  assert.ok(hero.includes('LUCIDE_ALIASES'), 'lucide names resolve to official icons')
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
  // v2.4 (أمر «استعمل نفس تصميم تبع كلاود 2026 — زيل نضام قديم»): الهالات
  // الدوّارة أُزيلت؛ لغة صفحة Cloud نفسها — قرص هوية + مقياس مستوى رفيع.
  assert.ok(!css.includes('blobA') && !css.includes('blobB') && !css.includes('blobC'), 'rotating gradient blobs removed')
  assert.ok(css.includes('.identity'), 'Cloud identity disc language')
  assert.ok(css.includes('.levelTrack') && css.includes('.levelFill'), 'precise level meter follows the real voice')
  assert.ok(css.includes('--voice-level'), 'identity, meter and shadow breathe with the voice level')
  assert.ok(css.includes('body.motion-off'), 'reduce-motion stops the animation')

  const voiceBtn = read('src/components/chatInput/VoiceButton.module.css')
  assert.ok(!voiceBtn.includes('rippleOut') && !voiceBtn.includes('haloBreath'), 'sonar halo/ripple system removed')
  assert.ok(voiceBtn.includes('.recording'), 'recording state is a quiet brand identity disc')
})

test('v3.1: صفحتا المزودين والشخصية — شعارات رسمية ونقاء', () => {
  const provider = read('src/components/settings/ProviderCenter.tsx')
  // v3.1 (أمر «ماتستعمل ايونه في provider بل logo لي كل بي دقه») —
  // الأيقونات العامة استُبدلت بالشعارات الرسمية الحقيقية.
  assert.ok(provider.includes('ProviderIdentityTile'), 'providers render an identity tile')
  assert.ok(!provider.includes('providerIdentityIcon'), 'the old generic identity icons are gone')
  const logos = read('src/components/settings/providerLogos.tsx')
  assert.ok(logos.includes('providerBrandId') && logos.includes('ProviderBrandLogo'), 'official brand logo module exists')
  assert.ok(logos.includes('simple-icons'), 'the artwork source is documented (simple-icons/lobehub, never hand-drawn)')

  const personality = read('src/components/settings/CustomInstructions.tsx')
  // v3.1 (أمر «بي طريقه انضف صفحه من غير كلام كثير او ايقونات كثيرره») —
  // الصفحة نظيفة: لا شارات أيقونية على كل رأس، ولا أيقونات داخل الخيارات.
  assert.ok(!personality.includes('fieldIcon'), 'no icon badges on field heads')
  assert.ok(!personality.includes('personalityIcon'), 'no icons inside personality options')
  assert.ok(personality.includes('setPersonality'), 'personality selection still wired')
  assert.ok(personality.includes('setReplyStyle'), 'reply style still wired')
})
