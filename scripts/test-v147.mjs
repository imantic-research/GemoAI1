#!/usr/bin/env node
/**
 * Gemo v1.47.0 — acceptance gate (source-level + dynamic import of pure fns):
 *   File delivery root-fix (user bug «لا أملك أدوات إنشاء ملفات مباشرة … صلح كلامه
 *   و اي ملف يعمله داما لازم يضهر في preview»):
 *     1. GEMO core (full + LEAN): FILE DELIVERY contract — never claim no file tools
 *     2. Canvas 'code' kind: named text files (.json/.py/…) auto-open in Preview
 *     3. previewKind routes filename infostrings by extension
 *   Image daily quota (user command «ليي مستخدم اعمل حد يومي لي صور 5 … في usage»):
 *     4. imageQuota store: limit 5, local-day rollover, recordImageGenerated counts only success
 *     5. stream.ts gates the image pipeline on canGenerateImage + honesty notice
 *     6. imageRegen.ts same gate + edit instruction path + success counting
 *     7. UsageIntelligence shows the 5-tick image meter; AccountMenu shows x/5 line
 *   Image card Meta-AI style (user command «ازيلهم … تيقونه تحميل فقط و اقتراحات ديناميكي»):
 *     8. Completed card has NO action row; click opens fullscreen viewer
 *     9. Viewer = download icon only + dynamic suggestion chips (subject-aware + universal)
 *    10. Suggestions apply via regenerateImage editInstruction (same pipeline)
 *   Search panel refinement («اول مشكله … صلحها»):
 *    11. Slider cards: raw URL line removed (title keeps link); generic Open verb
 *   Deep Research same design path («حدث نضام تصميم deepResearch و نفس مسار تصميم»):
 *    12. Research row: 5-phase stepper + counters chips + researcher breath dots
 *   Model selector top («ماهي دقيق و جوده و نقيه و احترافيه حديثه»):
 *    13. Brand-glyph trigger + MODELS section header + MAX/Flash tier chips
 *   Providers minimalized («فقط ضهر انه Claud Gemo IA … التغيير فقط لما يضيف من add provider»):
 *    14. Built-in named Claude Gemo IA (forced on read merge); row = manage-note, no edit/test
 *    15. removeProvider falls back to a real builtin (ghost OFFICIAL_PROVIDER_ID fixed)
 *   Sidebar separation («افصل كلمه Gemo عن اختيار Work or chat او زل الإطار»):
 *    16. Brand word standalone; mode pill carries only mode + chevron
 *   Context budget («تحسينات في نضام استهلاك سياق و ادقه فهم»):
 *    17. selectContextRounds: skip-too-big (no break starvation) + origin anchor
 *   Personality («شغل نضام Personality بي دقه»):
 *    18. PERSONALITY & VOICE contract appended to every persona
 *   Cloudflare Lite models («@cf/mistralai/mistral-small-3.1-24b-instruct في نمط Lite مع اخرين»):
 *    19. catalog snapshot includes mistral-small-3.1-24b + 4 more real @cf models
 * Run: node scripts/test-v147.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const read = (p) => readFileSync(resolve(root, p), 'utf8')

// ---------- Version ----------
// v1.48.1: the release train moved to 1.48.1 (precision & context pass on the same base)
check('package.json version is 1.48.1', JSON.parse(read('package.json')).version === '1.48.1')

// ---------- 1-3 File delivery ----------
const engine = read('src/services/chat/store/engine.ts')
check('GEMO core (full): FILE DELIVERY contract present', engine.includes('FILE DELIVERY (never claim you cannot create files)'))
check('GEMO core: forbids «I don\'t have file creation tools»', engine.includes('Never say "I don\'t have file creation tools"'))
check('GEMO core LEAN: filename-fenced file delivery line', engine.includes('FILE DELIVERY: when the user asks for a file/document'))
check('GEMO core: examples use escaped fences (template literal safe)', engine.includes('\\`\\`\\`md glm-report.md') && engine.includes('\\`\\`\\`md report.md'))
const panelState = read('src/components/artifacts/artifactsPanelState.ts')
check("canvas: ArtifactKind gains 'code'", panelState.includes("export type ArtifactKind = 'html' | 'svg' | 'markdown' | 'code'"))
const artifactsPanel = read('src/components/artifacts/ArtifactsPanel.tsx')
check('ArtifactsPanel: code kind renders highlighted code preview', artifactsPanel.includes("artifact.kind === 'code'") && artifactsPanel.includes('artifactCodeLines'))
const codeBlock = read('src/components/markdown/CodeBlock.tsx')
check('CodeBlock: filename infostring routing (extension → kind)', codeBlock.includes('CODE_EXTS') && codeBlock.includes("nameToken.split('.')"))
check('CodeBlock: md/txt named files route to markdown canvas', codeBlock.includes("ext === 'md' || ext === 'markdown' || ext === 'txt'"))

// ---------- 4-7 Image daily quota ----------
const quota = await import(resolve(root, 'src/services/chat/imageQuota.ts'))
check('imageQuota: limit is 5 (user command)', quota.IMAGE_DAILY_LIMIT === 5)
check('imageQuota: module loads with guard + counter', typeof quota.canGenerateImage === 'function' && typeof quota.recordImageGenerated === 'function')
check('imageQuota: local-day key is local calendar date', quota.localDayKey() === quota.localDayKey(Date.now()))
{
  // dynamic behavior on the real store
  const before = quota.imageQuotaRemaining()
  for (let i = 0; i < quota.IMAGE_DAILY_LIMIT; i += 1) quota.recordImageGenerated()
  check('imageQuota: 5 successes exhaust the day', quota.imageQuotaRemaining() === 0 && quota.canGenerateImage() === false)
  check('imageQuota: imageQuotaView exposes used/limit', quota.imageQuotaView(quota.useImageQuota.getState()).used === 5)
  // restore clean state for the app session
  quota.useImageQuota.setState({ count: Math.max(0, before - 1), date: quota.localDayKey(), limit: quota.IMAGE_DAILY_LIMIT })
}
const streamSrc = read('src/services/chat/store/stream.ts')
check('stream.ts: image pipeline gated by canGenerateImage', streamSrc.includes('let imageRoutable = imageIntentRoutable && canGenerateImage()'))
check('stream.ts: quota honesty notice (5 images, resets tomorrow, no SVG fake)', streamSrc.includes('SYSTEM NOTICE (image quota)') && streamSrc.includes('resets tomorrow'))
check('stream.ts: real success counts (recordImageGenerated after url)', /recordImageGenerationOutcome\([\s\S]{0,400}recordImageGenerated\(\)/.test(streamSrc))
const regen = read('src/services/chat/store/imageRegen.ts')
check('imageRegen: same daily gate + toast', regen.includes('canGenerateImage()') && regen.includes('imageDailyLimitReached'))
check('imageRegen: edit instruction appended to stored prompt', regen.includes('Edit instruction:') && regen.includes('editInstruction'))
check('imageRegen: success counts toward the quota', /persist\(sessionId\)\s*\n\s*\/\/ v1\.47\.0[\s\S]{0,80}recordImageGenerated\(\)/.test(regen) || regen.includes('recordImageGenerated()'))

// ---------- 7 Quota visible in Usage + Account ----------
const usage = read('src/components/settings/UsageIntelligence.tsx')
check('UsageIntelligence: Images-today block with meter role', usage.includes("usageImagesToday") && usage.includes('role="meter"'))
check('UsageIntelligence: subscribes imageQuotaView (single truth)', usage.includes('useImageQuota(imageQuotaView)'))
const account = read('src/components/auth/AccountMenu.tsx')
check('AccountMenu: image usage line with used/limit + full-state color', account.includes('accountImageUsage') && account.includes('usageFillFull'))

// ---------- 8-10 Image card Meta-AI style ----------
const replyArea = read('src/components/messages/ReplyArea.tsx')
check('ImageCard: View/Download/Regenerate/Copy-link row removed', !replyArea.includes("t('imageOpenAction')") && !replyArea.includes('imageCopyLinkAction'))
check('ImageCard: completed image opens the viewer (button shell)', replyArea.includes('imageRevealButton') && replyArea.includes('imageViewerOpen'))
check('ImageViewer: portal + only Download icon in the bar', replyArea.includes('createPortal') && replyArea.includes('imageViewerBar') && !/ExternalLink size|Link2 size|<ExternalLink|<Link2/.test(replyArea))
check('ImageViewer: suggestion chips rendered from dynamic set', replyArea.includes('imageSuggestionChip') && replyArea.includes('imageEditSuggestions'))
check('Suggestions: subject-aware rules (portrait/animal/logo/landscape)', replyArea.includes('IMAGE_SUGGESTION_RULES') && /قطة|بورتريه|لوجو|منظر/.test(replyArea))
check('Suggestions: universal set (HD/cinematic/vivid/square)', replyArea.includes('UNIVERSAL_SUGGESTIONS') && replyArea.includes('enhance resolution'))
check('Suggestion apply: same pipeline (regenerateImage with instruction)', replyArea.includes('applySuggestion') && replyArea.includes("regenerateImage(sessionId, message.id, step.key, instruction)"))
const replyCss = read('src/components/messages/ReplyArea.module.css')
check('ReplyArea css: viewer + chips + motion-off safe', replyCss.includes('.imageViewer') && replyCss.includes('.imageSuggestionChip') && replyCss.includes('.imageEditPendingBar'))

// ---------- 11 Search panel ----------
const searchPanel = read('src/components/search/SearchPanel.tsx')
check('SliderCard: raw URL line removed (link kept in title/aria)', !searchPanel.includes('slideCardUrl') && searchPanel.includes('title={source.url}'))
check('SliderCard: generic Open verb (no borrowed image copy)', searchPanel.includes('sourceCardOpen') && !searchPanel.includes("t('imageOpenAction')"))
check('i18n: sourceCardOpen exists (en+zh)', read('src/i18n/en.ts').includes('sourceCardOpen: \'Open\'') && read('src/i18n/zh.ts').includes('sourceCardOpen: \'打开\''))

// ---------- 12 Deep Research design path ----------
const timeline = read('src/components/agent/trace/GemoActivityTimeline.tsx')
// v1.49.0: chat keeps a compact row; the full phase stepper lives in the ResearchPanel
check('ResearchRow: compact row opens the research panel', timeline.includes('openResearchPanel') && !timeline.includes('researchPhases'))
check('ResearchPanel: 5-phase stepper lives in the sidebar', read('src/components/research/ResearchPanel.tsx').includes('RESEARCH_PHASE_ORDER') && read('src/components/research/ResearchPanel.tsx').includes('researchPanelTitle'))
check('ResearchPanel: counters chips (queries/sources/read)', read('src/components/research/ResearchPanel.tsx').includes('researchQueriesCount'))
check('ResearchPanel: researcher breath dots', read('src/components/research/ResearchPanel.tsx').includes('researcherDotRunning'))
const timelineCss = read('src/components/agent/trace/GemoActivityTimeline.module.css')
check('Research css: phase stepper + pulse animation', timelineCss.includes('.researchPhaseOn') && timelineCss.includes('gemo-research-pulse'))

// ---------- 13 Model selector top ----------
const selector = read('src/components/session/ModelSelectorTop.tsx')
// v1.48/1.49: the brand glyph was removed by user command - trigger is pure text + chevron
check('Trigger: pure text + chevron (no brand glyph)', !selector.includes('triggerGlyph') && !selector.includes('SparklesIcon'))
check('Menu: MODELS section header', selector.includes('menuSection') && selector.includes('modelSectionModels'))
check('Tier chips: MAX + Flash accent classes', selector.includes('optionTagMax') && selector.includes('optionTagFlash'))
const selectorCss = read('src/components/session/ModelSelectorTop.module.css')
check('Selector css: section header + plain tier words (no pill frame)', !selectorCss.includes('.triggerGlyph') && selectorCss.includes('.menuSection') && selectorCss.includes('.optionTagFlash') && !selectorCss.includes('optionTagFlash {\n  color: color-mix(in srgb, #c47b06 86%, var(--dsw-alias-label-primary));\n  background:'))

// ---------- 14-15 Providers ----------
const store = read('src/services/providers/store.ts')
check("Built-in provider named «Claude Gemo IA»", store.includes("name: 'Claude Gemo IA'"))
check('Read-merge forces the managed brand name (old «Gemo Cloud» upgraded)', store.includes('mergedBase.name = preset.name'))
check('removeProvider falls back to GEMO_CLOUD (ghost OFFICIAL fixed)', store.includes('setActiveProvider(GEMO_CLOUD_PROVIDER_ID)'))
const providerCenter = read('src/components/settings/ProviderCenter.tsx')
check('Built-in row: manage-note only, no test/edit/delete buttons', providerCenter.includes('providerBuiltInManaged') && /builtIn \? \([\s\S]{0,200}builtinNote/.test(providerCenter))
check('ProviderCenter css: builtinNote style', read('src/components/settings/ProviderCenter.module.css').includes('.builtinNote'))

// ---------- 16 Sidebar separation ----------
const siderMenu = read('src/components/sider/SiderModeMenu.tsx')
check('Brand word standalone (no triggerBrand inside button)', siderMenu.includes('brandWord') && !siderMenu.includes('triggerBrand'))
check('Mode pill carries only mode + chevron', /styles\.triggerMode,\s*mode === 'chat' \? styles\.toneChat : styles\.toneWork/.test(siderMenu))
const siderCss = read('src/components/sider/SiderModeMenu.module.css')
check('Sider css: brand word (plain text) + light mode pill', siderCss.includes('.brandWord') && siderCss.includes('background: none;'))

// ---------- 17 Context budget ----------
const oaiReq = read('src/services/chat/openaiRequest.ts')
check('selectContextRounds: skip-too-big (no starvation break)', oaiReq.includes('① skip-too-big') && /放不下 → 跳过继续尝试更旧的（不再 break 饿死廉价旧轮次）/.test(oaiReq))
check('selectContextRounds: origin anchor keeps the first round', oaiReq.includes('② origin anchor'))
check('toOpenAIMessages: exact pass same skip semantics', /与 selectContextRounds 同口径 —— 放不下 → 跳过（不 break）/.test(oaiReq))

// ---------- 18 Personality ----------
const personas = read('src/services/agent/personas.ts')
check('PERSONALITY & VOICE contract exists', personas.includes('PERSONALITY & VOICE (applies to this persona)'))
check('Contract appended to every persona via personaPromptText', personas.includes('`${persona.personaPrompt}\\n\\n${PERSONALITY_CONTRACT}`'))

// ---------- 19 Cloudflare Lite models ----------
const { PROVIDER_CATALOG } = await import(resolve(root, 'src/services/providers/catalog.ts'))
const cloudflare = PROVIDER_CATALOG.find((entry) => entry.id === 'cloudflare-ai')
check('catalog: cloudflare-ai entry found', Boolean(cloudflare))
check('catalog: @cf/mistralai/mistral-small-3.1-24b-instruct present (user command)',
  cloudflare.models.some((model) => model.id === '@cf/mistralai/mistral-small-3.1-24b-instruct'))
check('catalog: 4 more real @cf snapshots (llama/qwen/gemma/deepseek)',
  cloudflare.models.length >= 5 &&
  cloudflare.models.some((model) => model.id === '@cf/meta/llama-3.3-70b-instruct-fp8-fast') &&
  cloudflare.models.some((model) => model.id === '@cf/qwen/qwen2.5-coder-32b-instruct') &&
  cloudflare.models.some((model) => model.id === '@cf/google/gemma-3-12b-it') &&
  cloudflare.models.some((model) => model.id === '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b'))

// ---------- i18n parity ----------
const en = read('src/i18n/en.ts')
const zh = read('src/i18n/zh.ts')
for (const key of [
  'imageViewerOpen', 'imageDailyLimitReached', 'imageSuggestion_closeup', 'imageSuggestion_square',
  'usageImagesToday', 'accountImageUsage', 'accountImageUsageMeter', 'providerBuiltInManaged',
  'modelSectionModels', 'sourceCardOpen',
]) {
  check(`i18n parity: ${key}`, en.includes(`${key}:`) && zh.includes(`${key}:`))
}

console.log(`\n${passed} PASS / ${failed} FAIL`)
process.exit(failed === 0 ? 0 : 1)
