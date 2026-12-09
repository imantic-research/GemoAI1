#!/usr/bin/env node
// Round 10 contract tests — ثيم Soft الحي، نظام حالات التميمة، توحيد الصوت،
// الأيقونة الجديدة، منتقي النماذج بالشرائح، والموافقات في الإعدادات لا الصندوق
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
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

test('الصوت: لغة إدخال صوتي صريحة + قراءة تتبع لغة المحتوى + مفتاح قراءة تلقائية ظاهر', () => {
  const settings = read('src/services/settings.ts')
  assert.ok(settings.includes("voiceInputLang: VoiceInputLang"), 'settings state must carry voiceInputLang')
  assert.ok(settings.includes("export const setVoiceInputLang"), 'setter required')
  const voice = read('src/components/chatInput/useVoiceInput.ts')
  assert.ok(voice.includes("fixed === 'ar'") && voice.includes("'ar-SA'"), 'fixed Arabic must pin ar-SA recognition')
  const speech = read('src/services/speech/browserSpeech.ts')
  assert.ok(speech.includes('export const detectSpeechLang'), 'content language detection required')
  const aloud = read('src/services/speech/readAloud.ts')
  assert.ok(aloud.includes('detectSpeechLang(text)'), 'browser read-aloud fallback must follow the text language')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('VoiceInputLangSetting') && dialog.includes('AutoReadAloudRow'), 'voice rows must render in General')
  assert.ok(read('src/i18n/en.ts').includes("settingsVoiceInputLang:"), 'i18n key required')
})

test('الموافقات: خارج صندوق الإرسال، متحكم ثلاثي في الإعدادات', () => {
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!input.includes('ApprovalSelector'), 'composer must not render the approval hand')
  assert.ok(!existsSync(resolve(root, 'src/components/chatInput/ApprovalSelector.tsx')), 'old selector files must be deleted')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('ApprovalPolicySetting') && dialog.includes('setPermissionMode'), 'settings must own the permission mode control')
  assert.ok(dialog.includes("'readonly'") && dialog.includes("'standard'") && dialog.includes("'full'"), 'three modes required')
})

test('منتقي النماذج: شرائح قوة مدمجة بلا قائمة فرعية + إصلاح عرض الهاتف', () => {
  const tsx = read('src/components/session/ModelSelectorTop.tsx')
  assert.ok(tsx.includes('effortTrack') && tsx.includes('effortThumb'), 'inline segmented effort track required')
  assert.ok(!tsx.includes('effortPopover'), 'the side submenu must be gone (phone overflow root)')
  const css = read('src/components/session/ModelSelectorTop.module.css')
  assert.ok(!css.includes('.effortPopover'), 'dead submenu CSS removed')
  assert.ok(css.includes('max-width: 520px') && css.includes('left: 8px !important'), 'phone menu stretches edge-to-edge')
})

test('الأيقونة: أصول جديدة بلون علامة السبلاش', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  // v1.60.0: the splash/window color follows the app's dark base, not the icon blue —
  // Android paints any uncovered window area (system navigation strip) with this color,
  // which is where the bright blue band at the bottom came from.
  assert.equal(manifest.background_color, '#151517', 'window color matches the app base')
  assert.equal(manifest.theme_color, '#151517', 'theme color must not be the bright brand blue')
  for (const size of ['32', '64', '192', '512']) {
    const png = readFileSync(resolve(root, `src/assets/appicon-${size}.png`))
    assert.ok(png.length > 200, `appicon-${size} must exist`)
    // توقيع PNG
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG', 'must be a real PNG')
  }
})

test('الإيموجي الحديثة بدل النقاط الثلاث + اللسان في التدفق الطبيعي (الجولة 16)', () => {
  const css = read('src/components/chatInput/GemoComposerMascot.module.css')
  assert.ok(!css.includes('.dots'), 'three-dot indicator must be gone')
  // الجولة 16 — المواصفة: لا عنصر عائم إطلاقاً. التميمة واللسان في التدفق
  // الطبيعي للواجهة داخل جذر .flow واحد (صف تميمة 40px + لسان 40px)؛ اللسان
  // يلتصق بحافة الصندوق العلوية تماماً (margin-bottom: 0) بهامش 16px من كل
  // طرف (12px على الهاتف) — لا تغطية لسطر Generating response ولا لأي محتوى.
  assert.ok(!css.includes('z-index'), 'no floating stack anywhere — nothing may cover other content')
  assert.ok(!css.includes('bottom: calc('), 'no absolute offsets anchored to the composer box')
  assert.ok(css.includes('.mascotRow'), 'mascot lives in its own in-flow band')
  assert.ok(css.includes('height: 40px'), '40px mascot band + 40px tongue, both fully in flow')
  assert.ok(css.includes('margin-inline: 16px') && css.includes('margin-inline: 12px'), 'flow inset 16px (12px on mobile)')
  assert.ok(css.includes('border-radius: 20px 20px 0 0'), 'tab top corners 20px')
  assert.ok(css.includes('margin-bottom: 0'), 'tongue sits flush on the composer top edge (precise spacing)')
  assert.ok(css.includes('mascot-emoji'), 'modern breathing emoji animation required')
  const tsx = read('src/components/chatInput/GemoComposerMascot.tsx')
  assert.ok(tsx.includes('styles.flow') && tsx.includes('styles.mascotRow') && tsx.includes('styles.tab'), 'single in-flow root: mascot band + tongue')
  assert.ok(!tsx.includes('Fragment'), 'component returns one real DOM root, not floating siblings')
  assert.ok(tsx.includes('🫧') && tsx.includes('🪄') && tsx.includes('💬'), 'status emojis present')
})

test('نصوص حالات Gemo الأربع مطابقة للمواصفة', () => {
  const phrases = read('src/components/chatInput/mascotStatusText.ts')
  for (const phrase of ['Analysing', 'Creating', 'is typing', 'Waiting for your approval']) {
    assert.ok(phrases.includes(phrase), `missing status phrase: ${phrase}`)
  }
  const tsx = read('src/components/chatInput/GemoComposerMascot.tsx')
  assert.ok(tsx.includes('MASCOT_STATUS_PHRASE'), 'status pill must render the product phrases')
})
