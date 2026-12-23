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
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('VoiceInputLangSetting'), 'voice input language row renders in General')
  // v2.5 — قراءة الردود بصوت أُزيلت من الجذور بطلب المستخدم.
  assert.ok(!dialog.includes('AutoReadAloudRow') && !dialog.includes('TtsVoiceSetting'), 'read-aloud rows are gone')
  assert.ok(read('src/i18n/en.ts').includes("settingsVoiceInputLang:"), 'i18n key required')
})

test('الموافقات: نظام الموافقات أُزيل — كل أداة تُنفّذ مباشرة', () => {
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!input.includes('ApprovalSelector'), 'composer must not render the approval hand')
  assert.ok(!existsSync(resolve(root, 'src/components/chatInput/ApprovalSelector.tsx')), 'old selector files must be deleted')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(
    !dialog.includes('ApprovalPolicySetting') && !dialog.includes('setPermissionMode'),
    'the general agent approval modes are gone from settings (v2 rebuild)'
  )
  const security = read('src/services/tools/core/security.ts')
  assert.ok(!security.includes('requiresUserConfirmation'), 'no confirmation gate remains')
  assert.ok(!security.includes('external-sensitive'), 'security carries no sensitive-risk branch')
  assert.ok(!security.includes('external-write'), 'security carries no write-risk branch')
})

test('منتقي النماذج: داخل صندوق الكتابة بجوار + (R11)', () => {
  const tsx = read('src/components/chatInput/ModelPicker.tsx')
  // R11 — الجهد غادر قائمة النموذج كلياً؛ القائمة للنماذج + صف التفكير فقط.
  assert.ok(!tsx.includes('effortTrack') && !tsx.includes('effortThumb'), 'effort left the model menu')
  assert.ok(!tsx.includes('effortPopover'), 'no side submenu at all')
  assert.ok(tsx.includes("setProviderDefaultModel"), 'selecting a model writes the provider default')
  assert.ok(tsx.includes("'thinking'"), 'DeepThink row stays at the menu tail')
  // v-next (أمر «زيل الأيقونة جنبها») — صف Thinking بلا أيقونة Brain، والمفتاح باقي.
  assert.ok(!tsx.includes('BrainIcon'), 'the thinking row no longer uses the brain icon')
  assert.ok(tsx.includes('styles.switch'), 'the thinking row keeps its real switch')
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes('<ModelPicker positionAnchor={composerRef} />'), 'composer mounts the picker beside + with the composer as position anchor')
  const css = read('src/components/chatInput/ModelPicker.module.css')
  assert.ok(!css.includes('position: fixed'), 'the model list renders inline inside the composer, not as a floating window')
  const inputCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(inputCss.includes('inlinePanelOpen') && inputCss.includes('grid-template-rows'), 'the composer panel expands inline like a slider')
  assert.ok(css.includes('body.motion-off') && css.includes('body.motion-reduced'), 'motion switches respected')
  // المكان القديم أُزيل من الجذر — لا منتقي في أي رأس.
  for (const header of ['src/components/session/SessionView.tsx', 'src/components/session/Welcome.tsx', 'src/components/session/MobileHeader.tsx']) {
    assert.ok(!read(header).includes('ModelSelectorTop'), `${header} no longer mounts the top selector`)
  }
  assert.ok(!existsSync(resolve(root, 'src/components/session/ModelSelectorTop.tsx')), 'old selector file deleted')
})

test('الجهد: يظهر فقط عند تفعيل التفكير + لوحة عائمة من الجذور (R11)', () => {
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes('<EffortControl positionAnchor={composerRef} />'), 'composer mounts the effort control next to send, anchored to the composer')
  const control = read('src/components/session/EffortControl.tsx')
  // البوابة المنطقية — إصلاح «التعارض العملاق»: لا متحكم جهد والتفكير مغلق.
  assert.ok(control.includes('useSettings((state) => state.thinking)'), 'the control reads the thinking switch')
  assert.ok(control.includes('effectiveThinking'), 'the gate uses the effective thinking state')
  assert.ok(control.includes('!effectiveThinking'), 'the gate hides the control while thinking is off (except always-on models)')
  assert.ok(control.includes('role="listbox"'), 'accessible options list')
  assert.ok(control.includes('setModelEffort'), 'writes the real effort setting')
  // المنزلق القديم (مسار/سحب/شبكات) أُزيل من الجذور.
  assert.ok(!control.includes('styles.track') && !control.includes('setPointerCapture'), 'the old slider is gone')
  const css = read('src/components/session/EffortControl.module.css')
  assert.ok(!css.includes('position: fixed'), 'the effort panel renders inline inside the composer too')
  assert.ok(css.includes('body.motion-off') && !css.includes('prefers-reduced-motion: reduce'), 'single motion-off switch respected')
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
  assert.ok(timeline.includes('<Reasoning isStreaming={active} open={open}'), 'thinking row uses the new Reasoning (controlled open since v2.24)')
  assert.ok(timeline.includes('reasoningThoughtFor'), 'Thought for {time} label')
  assert.ok(timeline.includes('TextShimmer'), 'prompt-kit TextShimmer in the timeline')
  // v2.14 — عقد المصادر الجديد (beUI 2026 «Citations»): العلامة المرقّمة
  // المضغوطة + مجموعة «Sources» القابلة للطي + فافيكون لكل موقع —
  // ثلاثية prompt-kit القديمة (HoverCard) أُزيلت من الجذور مع اللوحة الجانبية.
  const citations = read('src/components/search/Citations.tsx')
  assert.ok(citations.includes('export const Citation'), 'inline numbered citation marker')
  assert.ok(citations.includes('export const Citations'), 'collapsible Sources disclosure')
  assert.ok(citations.includes('CitationStack'), 'stacked favicons summary')
  assert.ok(citations.includes('CitationList'), 'numbered source rows')
  assert.ok(citations.includes('faviconUrl'), 'favicons derive from each source URL')
  assert.ok(citations.includes('focusCitation'), 'markers open + light their row')
  const citationsCss = read('src/components/search/Citations.module.css')
  assert.ok(citationsCss.includes('row-in'), 'progressive row reveal (beUI)')
  assert.ok(citationsCss.includes('row-lit'), 'row highlight when a marker leads to it')
  assert.ok(!citationsCss.includes('blur('), 'no blur from the roots')
  assert.ok(!exists('src/components/search/Source.tsx'), 'old prompt-kit Source trio deleted')
  assert.ok(!exists('src/components/search/SearchPanel.tsx'), 'old side sources panel deleted')
  assert.ok(!exists('src/components/search/searchPanelState.ts'), 'old panel store deleted')
})

test('v2.2: TextShimmer/TextGenerateEffect من الجذور على OpenCode ومتكاملة مع الثيمات', () => {
  // OpenCode text-shimmer بالحرفية: نافذة مسح متدرجة تمر عبر النص بلون
  // القمة، بطبقتين لكل حرف (أساس + شيمر)، تردد الحرف 45ms، دورة 1200ms،
  // واستقرار بتلاشي 220ms — كلها transforms على الـ compositor.
  const shimmerCss = read('src/components/ui/TextShimmer.module.css')
  assert.ok(shimmerCss.includes('text-shimmer-window') && shimmerCss.includes('text-shimmer-text'), 'compositor sweep keyframes')
  assert.ok(shimmerCss.includes('--text-shimmer-step: 45ms'), 'legacy stagger token kept')
  assert.ok(shimmerCss.includes('--text-shimmer-duration: 1200ms'), 'sweep duration token')
  assert.ok(shimmerCss.includes('background-clip: text'), 'ShiningText single-layer gradient clipped to the text')
  assert.ok(shimmerCss.includes('background-position: 200% 0'), 'ShiningText sweep travel (200% → -200%)')
  assert.ok(!shimmerCss.includes('position: absolute'), 'no overlay layers over the same glyphs')
  assert.ok(
    shimmerCss.includes('--dsw-alias-label-secondary') && shimmerCss.includes('--dsw-alias-label-primary'),
    'theme-integrated colors (weak base → strong peak), not broken tailwind tokens'
  )
  assert.ok(shimmerCss.includes('body.motion-off'), 'single-switch fallback')
  const shimmer = read('src/components/ui/TextShimmer.tsx')
  assert.ok(shimmer.includes('TEXT_SHIMMER_SWAP_MS'), '220ms settle cross-fade machine')
  assert.ok(shimmer.includes('RTL_TEXT_RE'), 'Arabic labels keep letter joining (single sweep unit)')

  // v2.14 — مكوّن TextGenerateEffect أُزيل من الجذور (بقايا سقالة shadcn
  // بلا أي مستهلك حي بعد منظومة v2.2؛ الكشف المُوقّت يعيش في usePacedText
  // داخل Markdown مباشرة). عقد البث النصي نفسه لم يتغير.
  assert.ok(!exists('src/components/ui/text-generate-effect.tsx'), 'dead scaffold component deleted')
  assert.ok(!exists('src/components/ui/text-generate-effect.module.css'), 'dead scaffold css deleted')
  // البث: عقد نص المحادثة لا تُغلّف الكلمات إطلاقاً — نص عادي قبل وبعد.
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(!renderer.includes('generateWordClass'), 'streaming words render as plain text nodes (no per-word spans)')

  // Code block من الجذور: اسم ملف + تبويبات Code|Preview + نسخ + ملء شاشة،
  // والمعاينة القديمة (artifacts/PlayIcon) أُزيلت.
  const codeBlock = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(!codeBlock.includes('openArtifact') && !codeBlock.includes('openLiveArtifact'), 'old artifact preview removed from the code block')
  assert.ok(codeBlock.includes('codeBlockTabCode') && codeBlock.includes('codeBlockTabPreview'), 'Code|Preview tabs')
  assert.ok(codeBlock.includes('fullscreen'), 'fullscreen overlay')
  assert.ok(!exists('src/components/ui/code-block.tsx'), 'dead shadcn shell deleted')

  // لوحة «/» للمهارات المفعّلة + شرائح الأدوات/المهارات في المحادثة.
  const slash = read('src/components/chatInput/SkillSlash.tsx')
  assert.ok(slash.includes('readSlashState') && slash.includes('filterSkills'), 'slash detect + filter')
  assert.ok(slash.includes('skill.enabled') || read('src/components/chatInput/ChatInput.tsx').includes('skill.enabled'), 'enabled-only skills source')
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('SkillSlashPalette') && chatInput.includes('selectSkill'), 'slash palette wired into the composer')
  const userMessage = read('src/components/messages/UserMessage.tsx')
  assert.ok(userMessage.includes('sentSkillChip'), 'pinned skill chip shows on the sent message')
  const userCss = read('src/components/messages/UserMessage.module.css')
  assert.ok(userCss.includes('sentToolChip') && userCss.includes('brand-primary'), 'light blue/gray tool chips in chat')
})

test('v0.7.2: أيقونات Beta mood + مقايس DeepSeek 2026 في الإرسال', () => {
  // 1) v2.4 — Heroicons الرسمية: لا تكبير بصري؛ الحجم المطلوب يُرسم كما هو
  //    ووزن الخط الرسمي 1.5 موحّد، فلا تزيح الأيقونة داخل مربعها.
  const hero = read('src/components/base/heroIcons.tsx')
  assert.ok(!hero.includes('OPTICAL_SCALE'), 'no optical inflation')
  assert.ok(hero.includes("from 'lucide-react'"), 'icons come from the official Lucide React package')
  assert.ok(hero.includes('width={px}') && hero.includes('height={box}'), 'requested px must drive the svg box')

  // 2) v3.4 (مرجع كلود): كل أزرار الصندوق دائرة واحدة بمقاس موحّد
  //    --gemo-control-size (38px مكتبي / 36px جوال / 34px ضيق)، والإرسال
  //    قرص صلب بلا أي ظل، ومربع الإيقاف 16px داخل دائرة رمادية.
  const css = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(css.includes('--gemo-control-size: 38px'), 'unified 38px control slot')
  assert.ok(css.includes('width: var(--gemo-control-size)') && css.includes('height: var(--gemo-control-size)'), 'send/stop/plus share one control size')
  assert.ok(css.includes('.stopButton svg') && css.includes('width: 16px'), 'stop square inside the light circle')
  assert.ok(!css.includes('inset 0 1px 0 rgba(255, 255, 255, 0.42)'), 'v2.8: liquid glass specular rim removed')
  assert.ok(!css.includes('inset 0 1px 0'), 'v2.8: no inset rim on the send button in any state')
  assert.ok(!css.includes('0 2px 8px rgba(20, 24, 34, 0.18)') && !css.includes('0 2px 6px rgba(20, 24, 34, 0.28)'), 'v2.8: no drop shadow around the send button')
  const sendRule = css.match(/\.sendButton \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(sendRule.includes('box-shadow: none'), 'v2.8: the send button is flat by contract')
  assert.ok(css.includes('scale(0.96)'), 'physical press feedback')

  const voice = read('src/components/chatInput/VoiceButton.module.css')
  assert.ok(voice.includes('var(--gemo-control-size'), 'mic slot matches the unified send button size')
})

test('v0.7.6: حركة النص تعمل دائماً — لا قفل Beta mood (أمر «Text Shimmer مش شغال، صلح من جذور»)', () => {
  // 1) مفتاح Motion أُزيل من الجذور: لا حقل ولا دوّال في settings ولا قسم في
  //    صفحة المظهر.
  const settings = read('src/services/settings.ts')
  assert.ok(!settings.includes('MotionSpeed'), 'MotionSpeed type removed from the roots')
  assert.ok(!settings.includes('setMotion'), 'setMotion removed from the roots')
  assert.ok(!settings.includes("'chat-demo:motion'") || settings.includes("removeItem('chat-demo:motion')"), 'legacy motion key purged, not read')
  const appearance = read('src/components/settings/AppearanceSettings.tsx')
  assert.ok(!appearance.includes('setMotion') && !appearance.includes('motionStudio'), 'Motion section deleted from Appearance settings')

  // 2) الحركات لا تقرأ مود الأيقونات إطلاقاً — تعمل دائماً، والقفل الوحيد
  //    هو مفتاح Reduce Motion (v0.7.8).
  const shimmerCss = read('src/components/ui/TextShimmer.module.css')
  assert.ok(!shimmerCss.includes('data-icon-mood'), 'shimmer must not be gated on Beta mood')
  assert.ok(shimmerCss.includes('text-shimmer-window') && shimmerCss.includes('text-shimmer-text'), 'sweep always composes')
  assert.ok(shimmerCss.includes('body.motion-off'), 'switch fallback kept')
  // v2.14 — قواعد مكوّن التأثير المُزال أُزيلت معه من الجذور (لا ملف = لا عقد).

  // 3) ذيل البث المضبّب أُزيل من الجذور: لا backdrop-filter blur على آخر عنصر.
  const mdCss = read('src/components/markdown/markdown.css')
  assert.ok(!mdCss.includes('backdrop-filter: blur(2.6px)'), 'blurry streaming tail removed')
  assert.ok(!mdCss.includes('animation: ds-block-in') && !mdCss.includes('@keyframes ds-block-in'), 'whole-block animation removed')
  assert.ok(!read('src/components/messages/timeline/ActivityTimeline.tsx').includes('ds-streaming-tail'), 'tail class gone from the thinking row')

  // 4) البث v2.2: كشف OpenCode المُوقّت — الدفعات الصغيرة فورية (لا typewriter)
  //    والتراكم الكبير يُكشف بشرائح 12ms (v2.24: ضعف السرعة) عند حدود الكلمات.
  const paced = read('src/services/chat/pacedText.ts')
  assert.ok(paced.includes('TEXT_RENDER_IMMEDIATE = 512'), 'small deltas render instantly (no artificial delay)')
  assert.ok(paced.includes('TEXT_RENDER_PACE_MS = 6'), 'paced catch-up steps (update-r6: 2x faster again)')
  assert.ok(!exists('src/components/messages/useSmoothStream.ts'), 'vestigial no-op smooth stream deleted')
  const hook = read('src/components/markdown/usePacedText.ts')
  assert.ok(hook.includes('usePacedText'), 'single reveal hook for all streaming text')
})

test('v0.7.5: صندوق الكود — زيل الشفافية و البطاقة الرمادية و الفراغ (أمر الصورة 1)', () => {
  // 1) data-slot="code-block" على الجذر يحمي الكود من أنماط code الخطية
  //    (البطاقة الرمادية inline-flex بحجم المحتوى + فراغ يمين الكود).
  const codeBlock = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(codeBlock.includes('data-slot="code-block"'), 'code block root carries data-slot guard')

  // 2) شفافية ذيل البث (mask + blur) مستثنية عن صناديق الكود نهائياً وعلى
  //    كل المودات — لا ضبابية ولا تلاشٍ فوق الكود أبداً (عيب الصورة 1).
  const mdCss = read('src/components/markdown/markdown.css')
  assert.ok(mdCss.includes(':last-child:not(.md-code-block)'), 'streaming tail never touches code blocks')

  // 3) الجودة كالمرجع: رأس بلا خط فاصل، تبويب نظيف بلا حدود مضافة، كود
  //    مرتب بعرض الصندوق، وطبقة ملء الشاشة تتحسم على المحتوى لا تمطّط.
  const css = read('src/components/markdown/CodeBlock.module.css')
  assert.ok(!css.includes('border-bottom'), 'flat header like the reference (no divider)')
  assert.ok(!css.includes('box-shadow: inset'), 'active tab pill has no inset border')
  assert.ok(css.includes('width: 100%') && css.includes('background: none'), 'code renders full width, never a gray content-sized card')
  assert.ok(css.includes('line-height: 1.7'), 'roomy 1.7 line height like the reference')
  // v0.8.1 — أمر المستخدم «مش نافذة منبثقة بل نافذة كاملة»: الطبقة تغطي
  // الشاشة كلها بلا حواف مستديرة ولا سقف 86vh.
  assert.ok(css.includes('.fullscreenPanel') && css.includes('height: 100%'), 'fullscreen panel fills the window')
  assert.ok(!css.includes('86vh'), 'old 86vh popup cap removed')

  // 4) v0.8.0: عاد مفتاح الحركة الوحيد body.motion-off — لكن لأنيميشن الظهور
  //    الجديد فقط (cb-in)، لا لقواعد ميتة. المفتاح الواحد يوقفه كما يوقف غيره.
  assert.ok(css.includes('body.motion-off'), 'single motion switch guards the mount animation')
  // v0.8.1 — «زيل الحركة تبع التمطّط»: تعتيم خالص بلا إزاحة/تحجيم
  assert.ok(css.includes('animation: cb-in'), 'mount animation kept (opacity only)')
  assert.ok(!/@keyframes cb-in \{[^}]*translateY/s.test(css), 'no stretch/offset keyframe')
})

test('v0.7.7: Reduce Motion واحد + صندوق الإدخال ينمو + كود بلا اسم ملف', () => {
  // 1) مفتاح Reduce Motion في settings وappearance يضبط body.motion-off.
  const settings = read('src/services/settings.ts')
  assert.ok(settings.includes('reduceMotion') && settings.includes('setReduceMotion'), 'reduceMotion setting + setter')
  const appearance = read('src/app/appearance.ts')
  assert.ok(appearance.includes("classList.toggle('motion-off'"), 'switch drives body.motion-off')
  assert.ok(appearance.includes('useSettings.getState().reduceMotion'), 'isMotionOff reads the switch')
  const appearanceUi = read('src/components/settings/AppearanceSettings.tsx')
  assert.ok(appearanceUi.includes('<Motion />') && appearanceUi.includes('setReduceMotion'), 'Reduce Motion section wired')

  // 2) صندوق الإدخال: textarea في التدفّق ويقاس من scrollHeight (نمو حقيقي).
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('textarea.scrollHeight'), 'textarea height measured from content')
  const chatCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(chatCss.includes('max-height: 200px'), 'growth cap at 200px (PromptBox v3, ~8 lines) then inner scroll')
  assert.ok(chatInput.includes('Math.min(textarea.scrollHeight, 200)'), 'TSX cap matches the CSS cap at 200px')

  // 3) صندوق الكود بلا اسم ملف — التبويبات اليسار والأزرار اليمين.
  const codeBlock = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(!codeBlock.includes('fileName'), 'file name label removed from the code header')
  assert.ok(!codeBlock.includes('FileCodeIcon size={15} strokeWidth={2} aria-hidden />\n            <span'), 'header still has no file name label')

  // 4) الخط الزمني له حركة فتح/تحديث، وصندوق التفكير يرث خطاً واحداً.
  const timelineCss = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.ok(timelineCss.includes('timeline-phase-in') && timelineCss.includes('tl-list-in'), 'timeline entry animations (v2.24: phase-based entry + list reveal)')
  const reasoningCss = read('src/components/messages/timeline/Reasoning.module.css')
  assert.ok(reasoningCss.includes(':global(.ds-markdown)') && reasoningCss.includes('font: inherit'), 'reasoning markdown inherits one font size')
})

test('v0.7.8: عقد حركة واحد — لا قفل نظام تشغيل يقتل الحركات', () => {
  // 1) لا كتلة @media (prefers-reduced-motion: reduce) في أي ملف CSS:
  //    كانت 26 كتلة توقف الحركة بنفسها فتموت كل الحركات على جهاز فيه
  //    «تقليل الحركة» مفعّل بينما الزر في التطبيق مطفأ.
  for (const rel of [
    'src/app/App.module.css',
    'src/app/motion.css',
    'src/components/ui/TextShimmer.module.css',
    'src/components/messages/timeline/ActivityTimeline.module.css',
    'src/components/chatInput/ChatInput.module.css',
    'src/components/session/Welcome.module.css',
    'src/components/chatInput/ModelPicker.module.css',
  ]) {
    const css = read(rel).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/@media[^{]*prefers-reduced-motion/.test(css), `no OS reduce-motion gate in ${rel}`)
  }

  // 2) الدوال لا تقرأ media query إطلاقاً — المفتاح وحده.
  const appearance = read('src/app/appearance.ts')
  assert.ok(!appearance.includes('matchMedia'), 'isMotionOff reads the switch only')
  assert.equal(existsSync(resolve(root, 'src/components/messages/ReadingBars.tsx')), false, 'dead ReadingBars component deleted from the roots')

  // 3) عقد motion-off واحد بلا الصنف الميت motion-reduced.
  const motion = read('src/app/motion.css')
  assert.ok(!motion.includes('body.motion-reduced'), 'dead motion-reduced contract purged')
  assert.ok(motion.includes('body.motion-off *'), 'wildcard stop stays on the real switch')

  // 4) الكلمة تبقى ظاهرة عند الإطفاء والحركة تعمل بلا قفل.
  const word = read('src/components/ui/TextShimmer.module.css')
  assert.ok(word.includes('text-shimmer-window'), 'sweep always ready')
  assert.ok(word.includes('body.motion-off'), 'label stays readable when switched off')
})

test('v0.7.9: أيقونات Freehand Duotone، زر واحد، نص أسرع بلا مؤقّت، وطيّ Notion', () => {
  // 1) v2.3 — مفتاح Icon mood حُذف من الجذور: الأيقونات Freehand Duotone
  //    دائماً، بلا زر ولا حالة. الاسم الناقص يسقط إلى دائرة مرئية.
  const settingsUi = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(!settingsUi.includes('IconMoodSetting'), 'icon mood toggle deleted from the roots')
  assert.ok(!settingsUi.includes('setIconMood'), 'no icon mood setter left')
  const settingsState = read('src/services/settings.ts')
  assert.ok(!settingsState.includes('iconMood'), 'no icon mood state left in the settings store')

  // 2) الاسم الناقص لا يُخفي الأيقونة (HeroIcon يسقط إلى أيقونة مرئية).
  const hero = read('src/components/base/heroIcons.tsx')
  assert.ok(hero.includes("FALLBACK_ICON = 'puzzle-piece'"), 'missing name falls back to a visible icon')
  assert.ok(hero.includes('const key = isHeroIconName(name) ? name : (alias as string | undefined)'), 'unknown aliases resolve before fallback')

  // 3) الخط الزمني: طيّ بارتفاع منساب (grid 0fr→1fr) بلا إعادة تشغيل صفوف
  //    (v2.2 — تتابع دخول الصفوف المتدرّج أُزيل: كان يعيد حركة كل صف عند كل فتح).
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('styles.collapse') && timeline.includes('styles.collapseOpen'), 'collapse wrapper wired')
  const timelineCss = read('src/components/messages/timeline/ActivityTimeline.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(timelineCss.includes('grid-template-rows: 0fr') && timelineCss.includes('grid-template-rows: 1fr'), 'height eases 0fr→1fr')
  assert.ok(!timelineCss.includes('tl-row-in'), 'per-row stagger replay removed (v2.2)')
  assert.ok(!timelineCss.includes('motion-reduced'), 'no dead motion-reduced contract in the timeline')
})
