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
const exists = (rel) => existsSync(resolve(root, rel))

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

test('v0.7.3: التميمة ونص Gemo أُزيلا تماماً من فوق صندوق الإرسال', () => {
  // v0.7.3 — أمر المستخدم: «زيلهن من هناك تمام — الزوز لي بي اطار تبع
  // gemo in text and gemo gif» — الملفات كلها محذوفة ولا أثر بصري فوق الصندوق.
  assert.ok(!exists('src/components/chatInput/GemoComposerMascot.tsx'), 'mascot component deleted')
  assert.ok(!exists('src/components/chatInput/GemoComposerMascot.module.css'), 'mascot css deleted')
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!input.includes('GemoComposerMascot') && !input.includes('gemo-mascot'), 'composer area is mascot-free')
})

test('v0.7.3: Reasoning/Source/TextShimmer من جذور prompt-kit', () => {
  // صف التفكير الجديد: مكون Reasoning (prompt-kit) + TextShimmer + مدة «Thought for».
  const reasoning = read('src/components/messages/timeline/Reasoning.tsx')
  assert.ok(reasoning.includes('ReasoningContext') && reasoning.includes('wasAutoOpened'), 'prompt-kit auto open/close logic')
  assert.ok(reasoning.includes('ResizeObserver'), 'max-height animated via ResizeObserver (prompt-kit)')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('<Reasoning isStreaming={active}>'), 'thinking row uses the new Reasoning')
  assert.ok(timeline.includes('reasoningThoughtFor'), 'Thought for {time} label')
  assert.ok(timeline.includes('TextShimmer'), 'prompt-kit TextShimmer in the timeline')
  // المصادر: ثلاثية Source (prompt-kit) داخل اقتباسات الرد.
  const source = read('src/components/search/Source.tsx')
  assert.ok(source.includes('SourceContext') && source.includes('SourceTrigger') && source.includes('SourceContent'), 'prompt-kit Source trio')
  const cite = read('src/components/search/CitationLink.tsx')
  assert.ok(cite.includes('showFavicon'), 'citation pill carries a favicon')
  // TextShimmer نفس واجهة prompt-kit (duration/spread).
  const shimmer = read('src/components/ui/TextShimmer.tsx')
  assert.ok(shimmer.includes('spread = 20') && shimmer.includes('dynamicSpread'), 'prompt-kit spread clamping 5-45')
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
