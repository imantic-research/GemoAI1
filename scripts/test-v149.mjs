#!/usr/bin/env node
/**
 * Gemo v1.49.0 — acceptance gate (source-level contract checks):
 * كل أمر صادر من المستخدم له فحص مصدر واحد على الأقل هنا — بوابة الجودة
 * لهذه الإصدار (تعمل ضمن npm run test:all). تشغيل مباشر: node scripts/test-v149.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

let pass = 0
let fail = 0
const check = (label, ok) => {
  if (ok) {
    pass += 1
    console.log(`PASS  ${label}`)
  } else {
    fail += 1
    console.log(`FAIL  ${label}`)
  }
}

// ---------- 0 Release ----------
const pkg = JSON.parse(read('package.json'))
// v1.48.1: release train = 1.48.1 (precision & context pass)
check('package.json version is 1.48.1', pkg.version === '1.48.1')

// ---------- 1 Effort segmented control (v1.48.1 user order «استبدل الـ Slider بأزرار Segmented») ----------
const selector = read('src/components/session/ModelSelectorTop.tsx')
const selectorCss = read('src/components/session/ModelSelectorTop.module.css')
check('Effort slider: dot-card grid removed from roots', !selector.includes('effortOption') && !selectorCss.includes('.effortOption'))
check('Effort: real segmented structure (radiogroup + pills + active fill)', selector.includes('role="radiogroup"') && selector.includes('effortPill') && selectorCss.includes('.effortPillActive') && selectorCss.includes('background: var(--effort-c'))
check('Effort: pill click + keyboard stepping commit to the same store', selector.includes('commitStop') && selector.includes('onClick={() => commitStop(index)}'))
check('Effort: keyboard stepping (arrows + Escape)', selector.includes('ArrowRight') && selector.includes('ArrowLeft'))
check('Effort slider: violet Auto + per-level colors', selector.includes("auto: '#7c5cff'") && selector.includes("medium: '#f5a623'") && selector.includes("high: '#ef4460'"))
check('Effort css: framed panel + ltr geometry kept', selectorCss.includes('.effortPanel') && selectorCss.includes('direction: ltr'))
check('Effort css: tier words are plain colored text (no chip/frame)', selectorCss.includes('.effortPlainTier') && !selectorCss.includes('.effortChip'))
check('Effort: dynamic per-tier hints present in both locales', read('src/i18n/en.ts').includes('modelEffortHintHigh') && read('src/i18n/zh.ts').includes('modelEffortHintHigh'))

// ---------- 2 Tool approvals icons + color root-fix ----------
const approvals = read('src/components/chatInput/ApprovalSelector.tsx')
const approvalsCss = read('src/components/chatInput/ApprovalSelector.module.css')
// v1.48.1（用户命令 «Full access لا يجب أن يكون أخضر»）：Book/Hand/LockOpen + risk colors
check('Approvals: each mode has its own lucide icon (Book/Hand/LockOpen)', approvals.includes('BookOpenIcon') && approvals.includes('HandIcon') && approvals.includes('LockOpenIcon') && approvals.includes('icon: LucideIcon'))
check('Approvals: trigger icon follows the active mode', approvals.includes('<current.icon'))
check('Approvals: full access is DANGER RED (never green)', /id: 'full'[\s\S]*?color: '#ef4444'/.test(approvals))
check('Approvals: zero green anywhere in the surface (green = safety only)', !/#22c55e|#16a34a|#4ade80/i.test(approvals + approvalsCss.replace(/\/\*[\s\S]*?\*\//g, '')))
check('Approvals: icon tiles replace plain dots', approvals.includes('styles.optionIcon') && !approvals.includes('styles.optionDot'))
check('Approvals: popover portals to body (no transformed-ancestor displacement)', approvals.includes("createPortal(") && approvals.includes('document.body'))

// ---------- 3 Voice: no language chips + never self-closes + live text ----------
const voiceRecorder = read('src/components/chatInput/VoiceRecorder.tsx')
const voiceRecorderCss = read('src/components/chatInput/VoiceRecorder.module.css')
const voiceInput = read('src/components/chatInput/useVoiceInput.ts')
const browserSpeech = read('src/services/speech/browserSpeech.ts')
const recorder = read('src/services/speech/recorder.ts')
check('Voice: language chip row removed from roots', !voiceRecorder.includes('LANGS') && !voiceRecorder.includes('onLangChange') && !voiceRecorderCss.includes('.langChip'))
check('Voice: Auto = system detection (no Whisper language hint)', !voiceInput.includes('asrLanguageHint') && !voiceInput.includes('VoiceLang'))
check('Voice: dictation is continuous + silent auto-restart', browserSpeech.includes('recognition.continuous = true') && browserSpeech.includes('scheduleRestart') && browserSpeech.includes("detail === 'no-speech'"))
check('Voice: only the user closes the panel (manualStop gate)', browserSpeech.includes('manualStop'))
check('Voice: 120s auto-stop raised to 600s safety valve', recorder.includes('MAX_SECONDS = 600'))
check('Voice: live interim transcript line', voiceRecorder.includes('liveText') && voiceRecorderCss.includes('.liveText'))

// ---------- 4 Image Prompt Studio (ChatGPT Images-style rewrite layer) ----------
const imagePrompt = read('src/services/agent/imagePrompt.ts')
const toolsSrc = read('src/services/agent/tools.ts')
const streamSrc = read('src/services/chat/store/stream.ts')
check('Image: prompt studio module exists with faithful-semantics system prompt', imagePrompt.includes('enhanceImagePrompt') && imagePrompt.includes('Preserve the user'))
check('Image: image_generate executor rewrites before generation with fallback', toolsSrc.includes('enhanceImagePrompt(context.provider, context.model, prompt, context.signal)') && toolsSrc.includes('const finalPrompt = enhanced ?? prompt'))
check('Image: dedicated Make-an-image path rewrites too', streamSrc.includes('await enhanceImagePrompt(\n              requestContext'))
check('Image: agent path pre-places generating canvas (toolRef)', streamSrc.includes('toolRef: imageToolRef') && streamSrc.includes("imageToolRef = `toolimg_${call.id}`"))
check('Image: failed/cancelled placeholder is honestly removed', streamSrc.includes('!result.ok && imageToolRef'))
check('Image: ImagePart type carries toolRef', read('src/services/chat/types.ts').includes('toolRef?: string'))

// ---------- 5 Deep research speed + reliability ----------
const research = read('src/services/agent/research.ts')
check('Research: researcher budget aligned with METHOD (5 steps)', research.includes('const RESEARCHER_STEPS = 5') && research.includes('read_link AT MOST ONE page'))
check('Research: page reads 12->8 at concurrency 6', research.includes('const MAX_PAGES = 8') && research.includes('const PAGE_CONCURRENCY = 6'))

// ---------- 6 Research results sidebar (auto-open, chat stays compact) ----------
const researchPanel = read('src/components/research/ResearchPanel.tsx')
const researchPanelState = read('src/components/research/researchPanelState.ts')
const appSrc = read('src/app/App.tsx')
const timeline = read('src/components/agent/trace/GemoActivityTimeline.tsx')
check('Research panel: component + state exist', researchPanel.includes('export const ResearchPanel') && researchPanelState.includes('openResearchPanel'))
check('Research panel: mounted in App + session-scoped close', appSrc.includes('<ResearchPanel />') && appSrc.includes('closeResearchPanel'))
check('Research panel: auto-opens when research starts', streamSrc.includes('openResearchPanel(sessionId'))
check('Research panel: user dismiss is respected (no re-pop)', researchPanelState.includes('dismissed'))
check('Chat: compact research row opens the panel (no researcher/source dump)', timeline.includes('openResearchPanel') && !timeline.includes('researcherRow') && !timeline.includes('sourceIndex'))
check('Research panel: sources + verification + researchers live there', researchPanel.includes('styles.sources') && researchPanel.includes('block.verification') && researchPanel.includes('researcherDotRunning'))
check('Research panel i18n in both locales', read('src/i18n/en.ts').includes('researchPanelTitle') && read('src/i18n/zh.ts').includes('researchPanelTitle'))

// ---------- 7 Model tags: plain colored words (no pill frame) ----------
check('Model tags: pill background removed from roots', !selectorCss.includes('background: color-mix(in srgb, #6d5cff 13%') && !selectorCss.includes('optionTag {\n  flex-shrink: 0;\n  padding: 1.5px 8px;'))

// ---------- 8 Default font: Geist ----------
check('Font: Geist is the default font choice', read('src/services/settings.ts').includes("      'geist'"))
check('Font: theme.css stack starts with Geist (first paint)', read('src/app/theme.css').includes("'Geist', system-ui"))

// ---------- 9 Voice recorder props wiring ----------
const chatInput = read('src/components/chatInput/ChatInput.tsx')
check('Voice: ChatInput passes interim and no language props', chatInput.includes('interim={voice.interim}') && !chatInput.includes('onLangChange'))

// ---------- Result ----------
console.log(`\n=== Gemo v1.49.0 acceptance gate: ${pass} PASS / ${fail} FAIL ===`)
if (fail > 0) {
  process.exit(1)
}
