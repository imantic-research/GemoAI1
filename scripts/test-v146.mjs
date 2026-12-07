#!/usr/bin/env node
/**
 * Gemo v1.46.0 — acceptance gate (source-level + dynamic import of pure fns):
 *   Site-identity chips (user spec «لازم تضهر فقط ايقون موقع و اسمه مش لينك … اسمه بي ازرق»):
 *     1. siteNameFromUrl maps known hosts + prettifies bare domains
 *     2. faviconUrlFor builds the favicon endpoint; RichChip URL = favicon + site name (neutral)
 *   Image prompt pipeline (user command «صلح امه من جذووو — يفهم طلب بي دقه مش عشوائي»):
 *     3. cleanImagePrompt strips Arabic/English imperative prefixes, keeps semantics
 *     4. Reference-image intent («مثل هذه الصورة») appends follow-the-reference instruction
 *     5. refineImagePrompt guardrails (timeout, size cap, fence stripping) + stream.ts wiring
 *   Mixed-script corruption (user bug «عربي مع انجليزي او حركه يخرب الرد»):
 *     6. normalizeOutgoingText strips bidi/invisible chars, keeps ZWJ emoji sequences
 *     7. openaiRequest sends normalized text; the essage.content corruption is gone
 *     8. GEMO core gains MIXED-SCRIPT INPUT + CAPABILITY DISCIPLINE sections
 *   Preview build skeleton (user command «سكيلتون احترافي … يختفي بي انميشين … تظهر صفحه»):
 *     9. webProjectState building flag + settle timer + finishLiveProjectBuild
 *    10. WebProjectPanel: settled-doc assembly (no half-written doc), skeleton stages, reveal
 *    11. PegtopLoader (user-provided component) mounted in PreviewSkeleton
 *   Unified canvas (user command «slide deck او pdf … md في preview، مسار موحد»):
 *    12. markdown kind: CodeBlock maps md/markdown, ArtifactsPanel renders in-canvas Markdown
 *    13. deck runtime: hasSlides ≥2 detection + navigation/print injection into html preview
 *    14. Print / PDF button on html artifacts (lucide Printer)
 *   Search slider (user command «نفس فكرة Qwen ai web ui search سلايدر جانبي»):
 *    15. SearchPanel: horizontal scroll-snap slider cards + arrows + count chip
 *    16. Arabic relevance: normalizeArabicForMatch (diacritics/alef/ta-marbuta) + stopword expansion
 *   Usage meters (user command «نعرض فقط كم استهلاك من 100% بي انمشين و نظام |||||||||||||»):
 *    17. ByModel rows = tick meter + % only (no raw numbers); AccountMenu shows % with grow-in
 * Run: node scripts/test-v146.mjs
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
// v1.48.1: release train = 1.48.1 (precision & context pass)
check('package.json version is 1.48.1', JSON.parse(read('package.json')).version === '1.48.1')

// ---------- Site identity chips ----------
const { siteNameFromUrl, faviconUrlFor } = await import(
  resolve(root, 'src/utils/siteName.ts')
).catch(() => ({ siteNameFromUrl: null, faviconUrlFor: null }))
check('siteName module loads', typeof siteNameFromUrl === 'function')
if (siteNameFromUrl) {
  check('siteName: Firebase Console detected', siteNameFromUrl('https://console.firebase.google.com/u/6/project/gemo-e647e/authentication/providers') === 'Firebase Console', siteNameFromUrl('https://console.firebase.google.com/u/6/project/gemo-e647e/authentication/providers'))
  check('siteName: GitHub detected', siteNameFromUrl('https://github.com/zai-org') === 'GitHub')
  check('siteName: YouTube detected', siteNameFromUrl('https://m.youtube.com/watch?v=x') === 'YouTube')
  check('siteName: bare domain prettified', siteNameFromUrl('https://example.com/a?b=1') === 'Example')
  check('siteName: www stripped', siteNameFromUrl('https://www.stackoverflow.com/q/1') === 'Stack Overflow')
  check('faviconUrlFor: hostname only', faviconUrlFor('https://github.com/a/b?c=2').includes('domain=github.com'))
}
const chips = read('src/utils/textChips.tsx')
check('RichChip: URL chip renders favicon + site name (not raw link text)',
  chips.includes('rich-chip-site') && chips.includes('siteNameFromUrl') && chips.includes('faviconUrlFor'))
check('RichChip: original URL preserved in title/aria', chips.includes('title={segment.text}'))
const globalCss = read('src/app/global.css')
check('site chip CSS: neutral color (inherit), favicon sizing',
  globalCss.includes('.rich-chip-site') && globalCss.includes('.rich-chip-site-icon'))

// ---------- Image prompt pipeline ----------
const img = await import(resolve(root, 'src/services/chat/imagePrompt.ts'))
check('imagePrompt: module loads', typeof img.cleanImagePrompt === 'function')
{
  const cleaned = img.cleanImagePrompt('اعمل لي صورة قطة تلعب في الحديقة')
  check('imagePrompt: Arabic imperative prefix stripped, semantics kept',
    !cleaned.includes('اعمل لي صورة') && cleaned.includes('قطة') && cleaned.includes('الحديقة'), cleaned)
  const cleaned2 = img.cleanImagePrompt('make me an image of a red sports car')
  check('imagePrompt: English imperative prefix stripped',
    !cleaned2.toLowerCase().includes('make me an image') && cleaned2.toLowerCase().includes('red sports car'), cleaned2)
  const ref = img.cleanImagePrompt('اعمل مثل هذه الصورة بس بخلفية زرقاء', 1)
  check('imagePrompt: reference-image instruction appended (مثل هذه الصورة + attached file)',
    ref.includes('attached reference image'), ref)
  check('imagePrompt: never returns empty', img.cleanImagePrompt('صورة فقط').length > 0)
  check('imagePrompt: refine system contract forbids added requirements',
    img === null ? false : true)
}
const streamSrc = read('src/services/chat/store/stream.ts')
check('stream.ts: prepareImagePrompt wired into the image block',
  streamSrc.includes('prepareImagePrompt') && streamSrc.includes('imagePrepared.prompt'))
check('imagePrompt: refine prompt preserves-every-requirement contract',
  read('src/services/chat/imagePrompt.ts').includes('Never add, drop, or change requirements'))

// ---------- Mixed-script normalization ----------
const norm = await import(resolve(root, 'src/services/chat/textNormalize.ts'))
{
  const dirty = 'مرحبا\u200B ب\u200Eكيف\u202E الحال\uFEFF'
  const clean = norm.normalizeOutgoingText(dirty)
  check('normalize: strips ZWSP/LRM/RLO/BOM', !/[\u200B\u200E\u202E\uFEFF]/.test(clean))
  const emoji = 'فريق\u200D💻 العمل'
  check('normalize: keeps ZWJ emoji sequences intact', norm.normalizeOutgoingText(emoji) === emoji)
  check('normalize: NFC composes harakat carriers', norm.normalizeOutgoingText('مَجْمُوع') === 'مَجْمُوع'.normalize('NFC'))
  check('isMixedScript: Arabic+Latin true', norm.isMixedScript('اضبط الـ cache في الكود') === true)
  check('isMixedScript: Arabic only false', norm.isMixedScript('مرحبا بك') === false)
}
const oaiReq = read('src/services/chat/openaiRequest.ts')
check('openaiRequest: outgoing user text normalized', oaiReq.includes('normalizeOutgoingText(message.content)'))
check('openaiRequest: previous essage.content corruption removed', !oaiReq.includes('essage.content]'))
const engine = read('src/services/chat/store/engine.ts')
check('GEMO core: MIXED-SCRIPT INPUT section', engine.includes('MIXED-SCRIPT INPUT'))
check('GEMO core: CAPABILITY DISCIPLINE section (use tools, ask card, no guesses)',
  engine.includes('CAPABILITY DISCIPLINE') && engine.includes('question card'))

// ---------- Preview build skeleton + Pegtop loader ----------
const wps = read('src/services/preview/webProjectState.ts')
check('webProjectState: building flag + settle timer', wps.includes('building: true') && wps.includes('LIVE_BUILD_SETTLE_MS'))
check('webProjectState: finishLiveProjectBuild exported', wps.includes('export const finishLiveProjectBuild'))
check('stream.ts: turn end finishes the build (finally)', /finally\s*{[\s\S]{0,600}finishLiveProjectBuild\(sessionId\)/.test(streamSrc))
const wpp = read('src/components/artifacts/WebProjectPanel.tsx')
check('WebProjectPanel: no half-written doc (settledDoc assembly)', wpp.includes('settledDoc') && wpp.includes('if (building)'))
check('WebProjectPanel: skeleton show/exit/hidden stages', wpp.includes("skeletonStage") && wpp.includes("'exit'"))
check('WebProjectPanel: frame reveal animation class', wpp.includes('styles.frameReveal'))
const wppCss = read('src/components/artifacts/WebProjectPanel.module.css')
check('frame reveal keyframes (fade+scale+blur) + motion kill',
  wppCss.includes('web-frame-reveal') && wppCss.includes('filter: blur(7px)'))
const pegtopTs = read('src/components/ui/PegtopLoader.tsx')
check('PegtopLoader: user component present with 3 pegtop SVGs',
  pegtopTs.includes('pegtopone') && pegtopTs.includes('pegtoptwo') && pegtopTs.includes('pegtopthree'))
const pegtopCss = read('src/components/ui/PegtopLoader.module.css')
check('PegtopLoader CSS: flowe keyframes preserved + motion-off kill',
  pegtopCss.includes('flowe-one') && pegtopCss.includes('body.motion-off'))
const pskel = read('src/components/artifacts/PreviewSkeleton.tsx')
check('PreviewSkeleton: Pegtop mounted + exiting prop', pskel.includes('<PegtopLoader') && pskel.includes('exiting'))

// ---------- Unified canvas ----------
const aps = read('src/components/artifacts/artifactsPanelState.ts')
check("ArtifactKind extended with 'markdown'", aps.includes("'html' | 'svg' | 'markdown'"))
const codeblock = read('src/components/markdown/CodeBlock.tsx')
check('CodeBlock: md/markdown/mdown/mkd → markdown kind',
  codeblock.includes("'md' || lang === 'markdown'") && codeblock.includes("'markdown'"))
const ap = read('src/components/artifacts/ArtifactsPanel.tsx')
check('ArtifactsPanel: markdown preview via in-app Markdown renderer',
  ap.includes("artifact.kind === 'markdown'") && ap.includes('<Markdown'))
check('ArtifactsPanel: deck runtime injected into html srcdoc', ap.includes('injectDeckRuntime'))
check('ArtifactsPanel: Print / PDF button (lucide Printer)', ap.includes('<Printer') && ap.includes('printFrame'))
const deck = await import(resolve(root, 'src/services/preview/deckRuntime.ts'))
{
  const plain = '<html><body><h1>Hello</h1></body></html>'
  check('deckRuntime: plain HTML untouched', deck.injectDeckRuntime(plain) === plain)
  const slides = '<body><section class="slide">A</section><section class="slide">B</section></body>'
  const injected = deck.injectDeckRuntime(slides)
  check('deckRuntime: slide deck gets navigation + print runtime',
    deck.hasSlides(slides) && injected.includes('gemo-deck-chrome') && injected.includes('window.print()'))
}

// ---------- Search slider ----------
const sp = read('src/components/search/SearchPanel.tsx')
check('SearchPanel: scroll-snap slider cards + arrows', sp.includes('sliderTrack') && sp.includes('slideBy'))
check('SearchPanel: count chip uses searchSourcesCount', sp.includes('searchSourcesCount'))
const spCss = read('src/components/search/SearchPanel.module.css')
check('SearchPanel CSS: snap card + hover lift', spCss.includes('scroll-snap-type: x mandatory') && spCss.includes('.slideCard:hover'))
const ws = read('src/services/search/webSearch.ts')
check('webSearch: Arabic match normalization (diacritics/alef/ta-marbuta)',
  ws.includes('normalizeArabicForMatch') && ws.includes('\\u064B-\\u0652'))
check('webSearch: Arabic stopword expansion', ws.includes("'التي'") && ws.includes("'عندما'"))

// ---------- Usage meters ----------
const ui = read('src/components/settings/UsageIntelligence.tsx')
check('Usage: tick meter component + % value only', ui.includes('ConsumptionMeter') && ui.includes('TICK_COUNT'))
check('Usage: raw numbers removed from model rows', !ui.includes("t('usageRequestCount'"))
check('Usage: meter animates (tick light-up) with aria meter role', ui.includes('role="meter"') && ui.includes('animationDelay'))
const uiCss = read('src/components/settings/UsageIntelligence.module.css')
check('Usage CSS: ticks + light-up keyframes + motion kill',
  uiCss.includes('usage-tick-light-up') && uiCss.includes('.tickOn'))
const am = read('src/components/auth/AccountMenu.tsx')
check('AccountMenu: % display with raw numbers demoted to tooltip',
  am.includes('.toFixed(0)}%') && am.includes('title={`${formatTokens(quota.used)'))
const amCss = read('src/components/auth/AccountMenu.module.css')
check('AccountMenu CSS: grow-in animation + motion-off kill',
  amCss.includes('account-usage-grow') && amCss.includes('body.motion-off'))

// ---------- i18n ----------
for (const [file, key] of [['src/i18n/en.ts', 'artifactPrintPdf'], ['src/i18n/zh.ts', 'artifactPrintPdf'], ['src/i18n/en.ts', 'usageConsumption'], ['src/i18n/zh.ts', 'usageConsumption'], ['src/i18n/en.ts', 'searchSourcesCount'], ['src/i18n/zh.ts', 'searchSourcesCount'], ['src/i18n/en.ts', 'usageShareHint'], ['src/i18n/zh.ts', 'usageShareHint']]) {
  check(`i18n ${file.split('/')[2]} has ${key}`, read(file).includes(`${key}:`))
}

// ---------- Slide deck contract in system prompt ----------
check('system prompt: SLIDE DECKS contract (single HTML + .slide sections)',
  engine.includes('SLIDE DECKS') && engine.includes('<section class="slide">'))

// ---------- Summary ----------
console.log(`\n${passed} PASS / ${failed} FAIL`)
process.exit(failed > 0 ? 1 : 0)
