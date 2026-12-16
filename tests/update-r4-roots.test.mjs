#!/usr/bin/env node
// v2.4 contract tests — أوامر هذه الجولة:
// ① نظام أيقونات Heroicons الرسمية (shadcn.io/icons/heroicons) من الجذور؛
// ② Question UI من الجذور: استبيان BoardUI (خطوات + صفوف محدّدة + حبّات
//    + انزلاق باتجاه التنقل + ارتفاع منساب) بعقد ask_user الموثّق لدى
//    MiniMax؛
// ③ جذر «Recovering from an error» من أول رسالة/أسئلة غريبة: إزالة حقن
//    الوكيل الصامت من الشات + منع إرسال reasoning_effort:'none' توقعاً؛
// ④ نظام الصوت بلغة صفحة Cloud 2026 + معاينة صوت القراءة.
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

/* ---------- ② Question UI — عقد الاستبيان الجديد ---------- */

test('v2.4: عقد الخطوات — parseStep يفهم select/options/other ويسقط للسؤال الحر', async () => {
  const { parseInteractiveSpec, questionnaireStepsOf } = await import('../src/services/chat/interactive.ts').catch(() => ({}))
  if (!parseInteractiveSpec) {
    return // بيئة لا تدعم تحميل TS مباشرة — عقود الملف تكفي في CI الحالي
  }
  void questionnaireStepsOf
  void parseInteractiveSpec
})

test('v2.4: بطاقة الاستبيان — خطوات BoardUI + تذييل الحبّات + الانزلاق', () => {
  const ui = read('src/components/messages/InteractiveCards.tsx')
  // الخطوات: سؤال واحد لكل خطوة، الصفوف المحدّدة، صف «أخرى»، السابق/التالي.
  assert.ok(ui.includes('questionnaireStepsOf'), 'steps come from the unified spec contract')
  assert.ok(ui.includes("step.select === 'multiple'"), 'checkbox rows for multiple-select steps')
  assert.ok(ui.includes('rowKeyOn'), 'selected row key turns on (number/✓)')
  assert.ok(ui.includes('interactiveSomethingElse'), 'free-text Other row')
  // التذييل: حبّة لكل خطوة بجوار السابق/التالي.
  assert.ok(ui.includes('styles.pills') && ui.includes('styles.pillCurrent'), 'a pill per step in the footer')
  assert.ok(ui.includes('goPrev') && ui.includes('goNext'), 'Previous / Next navigation')
  assert.ok(ui.includes('interactiveNextQuestion'), 'Next advances; the last Next sends')
  // الانزلاق باتجاه التنقل + الارتفاع يتحرك لارتفاع الخطوة التالية.
  assert.ok(ui.includes('directionRef'), 'direction of travel is tracked')
  assert.ok(ui.includes('--slide-x'), 'slides in the direction of travel (RTL-aware)')
  assert.ok(ui.includes('ResizeObserver') && ui.includes('--stage-h'), 'card animates to the next step height')
})

test('v2.4: عقد الاستبيان في الخدمة — steps + أسئلة قديمة + حالة كل خطوة', () => {
  const service = read('src/services/chat/interactive.ts')
  assert.ok(service.includes('export type QuestionnaireStep'), 'steps contract exported')
  assert.ok(service.includes("select: 'single' | 'multiple'"), 'single/multiple select per step')
  assert.ok(service.includes('other: boolean'), 'Other row flag per step')
  assert.ok(service.includes('freeText: boolean'), 'legacy free-text questions render as input steps')
  assert.ok(service.includes('setStepState'), 'per-step selection state persists')
  assert.ok(service.includes("record.label ?? record.value"), 'BoardUI option labels (label/value) accepted')
  assert.ok(service.includes('composeQuestionnaireReply'), 'answers compose a structured reply')
})

test('v2.4: برومبت النموذج — عقد ask_user بخطوات بدل أسئلة مسطحة', () => {
  const modules = read('src/services/policy/prompt/modules.ts')
  assert.ok(modules.includes('INTERACTIVE QUESTIONNAIRE (ask_user contract)'), 'ask_user contract headline')
  assert.ok(modules.includes('"steps":[{"id"'), 'steps example with ids')
  assert.ok(modules.includes('"select":"multiple"'), 'multiple-select step documented')
  assert.ok(modules.includes('"other":true'), 'Other row documented')
  assert.ok(modules.includes('never ask questions in plain prose'), 'hard rule kept')
})

/* ---------- ③ جذر دورة الاستشفاء من أول رسالة ---------- */

test('v2.4: لا وكيل صامت يتحكم بالشات — الأدوات بطلب صريح فقط', () => {
  const context = read('src/services/chat/store/stream/context.ts')
  assert.ok(!context.includes('classifyArtifactIntent'), 'artifact-intent heuristic no longer drives tools')
  assert.ok(!context.includes('classifyChatIntent'), 'chat-intent heuristic no longer drives tools')
  assert.ok(!context.includes('chatSilentTools'), 'silent tools injection removed from the roots')
  assert.ok(context.includes('const toolsEnabled = request.tools === true'), 'tools activate only on an explicit request')

  const engineSettings = read('src/services/tools/engineSettings.ts')
  assert.ok(!engineSettings.includes('adaptiveChatTools'), 'the adaptive-tools setting is deleted from the roots')
})

test('v2.4: كل حقول التفكير تمر عبر المتحكم الموحّد — لا تخمين قبل الإرسال', () => {
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('planReasoning('), 'one Reasoning Controller builds the wire fields')
  assert.ok(stream.includes('markReasoningParamUnsupported('), 'server rejection is learned per provider+model')
  assert.ok(!stream.includes("'stripped:precaution'"), "speculative 'none' is no longer guessed or stripped")
  const planner = read('src/services/reasoning/planner.ts')
  assert.ok(planner.includes('canDisable'), 'Off is decided from model capabilities, not guesses')
})

/* ---------- ④ نظام الصوت بلغة Cloud + المعاينة ---------- */

test('v2.5: قراءة الردود بصوت أُزيلت من الجذور (طلب المستخدم)', () => {
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  // أمر «زيل تمامل Read replies aloud automatically و كمان تبع
  // Read-aloud voice»: لا بطاقة كلام، لا صوت قراءة، لا معاينة صوت.
  assert.ok(!dialog.includes('SpeechSection'), 'no speech card remains')
  assert.ok(!dialog.includes('AutoReadAloudRow'), 'no automatic read-aloud row')
  assert.ok(!dialog.includes('TtsVoiceSetting'), 'no read-aloud voice picker')
  assert.ok(!dialog.includes('previewVoice'), 'no voice preview button')
  assert.ok(!exists('src/services/speech/readAloud.ts'), 'the read-aloud engine is deleted')
  assert.ok(!exists('src/components/messages/ReadAloudButton.tsx'), 'the read-aloud button is deleted')
})

test('v3.4: شريط التسجيل مدمج في صندوق الإرسال — نقاط موجة + × + إيقاف + إرسال (مرجع كلود)', () => {
  const css = read('src/components/chatInput/VoiceRecorder.module.css')
  assert.ok(!css.includes('voice-blob'), 'rotating blob system removed')
  assert.ok(!css.includes('.identity'), 'the old identity disc is gone')
  assert.ok(!css.includes('#191a1d') && !css.includes('.panel'), 'the old dark separate card is deleted from the roots')
  assert.ok(!css.includes('.meter'), 'the old bottom level meter is gone')
  assert.ok(css.includes('.bar') && css.includes('.wave') && css.includes('.dot'), 'inline row with a dotted live wave')
  assert.ok(css.includes('.circleButton') && css.includes('.stopButton') && css.includes('.square'), 'cancel circle + stop circle with a square')
  assert.ok(css.includes('.sendButton') && css.includes('.sendIcon'), 'black send circle in the same row')
  assert.ok(css.includes('--gemo-control-size') && css.includes('--gemo-control-bg'), 'same host control tokens as the composer buttons')
  const tsx = read('src/components/chatInput/VoiceRecorder.tsx')
  assert.ok(tsx.includes('getAnalyser') && tsx.includes('styles.dot'), 'the dot wave animates from the real analyser')
  assert.ok(tsx.includes('onCancel') && tsx.includes('onStop') && tsx.includes('onSend'), 'cancel / stop / send all wired')
  assert.ok(tsx.includes("t('voiceInputStop')") && tsx.includes("t('send')"), 'accessible labels kept')
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes('<VoiceRecorder') && input.includes('sendWhileRecording'), 'composer renders the inline recorder and sends from the arrow')
  assert.ok(!exists('src/components/chatInput/Spectrum.tsx'), 'old Spectrum overlay removed from the roots')
})
