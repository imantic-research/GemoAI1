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

test('لسان «Gemo is typing» كما كان: دائم ونازل خلف الصندوق (v0.7.2)', () => {
  const css = read('src/components/chatInput/GemoComposerMascot.module.css')
  assert.ok(!css.includes('.dots'), 'no legacy three-dot class')
  // v0.7.2 — أمر المستخدم: «رجّعه نفسه، فقط نزّل فيه شوي ويصير خلف صندوق
  // الإرسال» — التصميم السابق (لسان 40px + صف التميمة 40px + نص روماني 15px)
  // بحروفه، مع هامش سالب يُدخل أسفل اللسان خلف حافة الصندوق، والطبقة z1
  // تحت الصندوق (z2) — «خلف الصندوق» بلا تموضع مطلق.
  assert.ok(css.includes('z-index: 1'), 'tab layer sits below the composer (z1 < z2)')
  assert.ok(css.includes('margin-bottom: -12px'), 'tab bottom slides behind the composer edge (lowered)')
  assert.ok(css.includes('.tab') && css.includes('height: 40px'), 'restored 40px typing tab')
  assert.ok(css.includes('.mascotRow') && css.includes('height: 40px'), 'mascot row above the tab')
  assert.ok(css.includes('.flow') && css.includes('margin-inline: 16px'), 'in-flow root with 16px side margins')
  assert.ok(css.includes('border-radius: 20px 20px 0 0'), 'top-only 20px tab corners')
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced motion respected')
  const tsx = read('src/components/chatInput/GemoComposerMascot.tsx')
  assert.ok(tsx.includes('styles.flow') && tsx.includes('styles.tab'), 'single in-flow root: mascot row + tab')
  assert.ok(tsx.includes('styles.mascotRow') && tsx.includes('styles.mascot'), 'mascot stands on the tab top edge')
  assert.ok(tsx.includes('styles.sizer'), 'hidden sizer keeps the tab width stable')
  assert.ok(tsx.includes('busy ? phraseOf(status)'), 'phase phrase shows only while busy — resting shows Gemo only')
  assert.ok(!tsx.includes('setMounted(false)') && !tsx.includes('closing'), 'always visible — never unmounts')
})

test('نصوص حالات Gemo الأربع مطابقة للمواصفة', () => {
  const phrases = read('src/components/chatInput/mascotStatusText.ts')
  for (const phrase of ['Analysing', 'Creating', 'is typing', 'Waiting for your approval']) {
    assert.ok(phrases.includes(phrase), `missing status phrase: ${phrase}`)
  }
  const tsx = read('src/components/chatInput/GemoComposerMascot.tsx')
  assert.ok(tsx.includes('MASCOT_STATUS_PHRASE'), 'status pill must render the product phrases')
})

test('v0.7.2: أيقونات Beta mood أكبر + مقايس DeepSeek 2026 في الإرسال', () => {
  // 1) التعويض البصري لأيقونات Duotone (أمر «ليش تحسّها صغيرة تبع مود beta»):
  //    رسم Freehand يُعرض بحجم أكبر 15% ليطابق الوزن البصري للمود المستقر.
  const duotone = read('src/components/base/duotoneIcons.tsx')
  assert.ok(duotone.includes('OPTICAL_SCALE = 1.15'), 'optical scale x1.15 required')
  assert.ok(duotone.includes('width={px}') && duotone.includes('height={px}'), 'scaled px must drive the svg box')

  // 2) مقايس DeepSeek 2026 (أمر «استعمل نفس مقايس لي يستعملها DeepSeek 2026»):
  //    زر إرسال 32px بدل 34، + زر 28px بدل 32، زوايا صندوق 16px، ومعالجة
  //    Liquid Glass (نمط 21st.dev): حافة علوية لامعة + ظل داخلي سفلي + رفع ناعم.
  const css = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(css.includes('width: 32px') && css.includes('height: 32px'), '32px DeepSeek send button')
  assert.ok(css.includes('inset 0 1px 0 rgba(255, 255, 255, 0.42)'), 'liquid glass specular rim')
  assert.ok(css.includes('scale(0.96)'), 'physical press feedback')

  const voice = read('src/components/chatInput/VoiceButton.module.css')
  assert.ok(voice.includes('width: 32px'), 'mic slot matches the 32px send button')
})
