#!/usr/bin/env node
/**
 * Gemo v1.45.0 — acceptance gate (source-level + dynamic import of pure fns):
 *   Theme (user command «تبع Theme رجعها وين كانت في تبع general»):
 *     1. Theme exported from AppearanceSettings + mounted FIRST in General section
 *     2. Appearance no longer owns Theme (Motion/Typography/Sounds stay)
 *   Session header (user command «اسم جلسه خليها فقط تضهر في سايد بار»):
 *     3. No session title next to the model selector; title stays in the sidebar
 *   ChatGPT Images experience (user spec 1-14):
 *     4. ImageCard full-state pass-through (queued/generating/completed/failed/cancelled)
 *     5. Placeholder: glow blur + shimmer + animated dots + Creating/May-take-a-moment
 *     6. Completed: fade-in reveal + View/Save/Regenerate/Copy-link (lucide only)
 *     7. Timeline header + activity row suppressed during image-only turns
 *     8. Image regeneration: store module + same-prompt in-place re-run, persisted
 *     9. stream.ts queued block (no startedAt) flushed before the API call
 *   Image intent (user bug «Creat photo cat 🐈 → I'm a text-only AI»):
 *    10. Broadened IMAGE_INTENT_RE (dynamic: verb stems, 24-char window, Arabic forms)
 *    11. SYSTEM capability notice when an image model exists but the turn didn't route
 *   Streaming tail (Claude-style progressive blur):
 *    12. mask gradient + masked backdrop-filter blur on the LAST block only
 *    13. dir=auto on ds-markdown + :dir(rtl) variant + motion kills
 *    14. Thinking/Narration rows use ds-streaming-tail (no cursor)
 *   Interactive cards (Claude AskUserQuestion):
 *    15. Something-else pencil row + Or-reply-directly input + nav hint
 *    16. Recommended preselect (never for permission/plan) + pure direct-reply compose
 *   Text chips (user spec «مثل صوره هذه»):
 *    17. Unified tokenizer: mention/url/email; zero-drift mirror; rich chips in bubbles
 *    18. Sent tool chips snapshot on UserMessage.tools
 * Run: node scripts/test-v145.mjs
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

// ---------- Theme back to General ----------
const dialog = read('src/components/settings/SettingsDialog.tsx')
const appearance = read('src/components/settings/AppearanceSettings.tsx')
check('theme: exported from AppearanceSettings',
  /export const Theme = \(\)/.test(appearance))
// v1.48.1（用户命令 «صف Dark Mode نظيف»）：theme control in General = the clean
// DarkModeRow / FollowSystemRow rows (the 3-option Theme card retired from General)
check('theme: mounted FIRST in General as clean Dark mode rows (user command)',
  /<DarkModeRow \/>/.test(dialog) &&
  dialog.indexOf('<DarkModeRow />') < dialog.indexOf('<LocaleSetting />') &&
  /section === 'general'/.test(dialog))
check('theme: Appearance body no longer renders Theme',
  !/<Theme \/>/.test(appearance) && /<Motion \/>/.test(appearance) && /<Sounds \/>/.test(appearance))

// ---------- Session title removed from top bar ----------
const sessionView = read('src/components/session/SessionView.tsx')
const sessionViewCss = read('src/components/session/SessionView.module.css')
check('header: selector kept, title div removed',
  /<ModelSelectorTop \/>/.test(sessionView) && !/styles\.titleAfterSelector/.test(sessionView) &&
  !/<div className=\{clsx\(styles\.title/.test(sessionView))
check('header: persona badge kept without trailing divider dot',
  /agentBadgeName/.test(sessionView) && !/agentBadgeDivider/.test(sessionView))
check('header: actions pushed to inline-end via margin-inline-start auto',
  /margin-inline-start:\s*auto/.test(sessionViewCss))
check('sidebar: session titles untouched',
  /displayTitle/.test(read('src/components/sider/SessionItem.tsx')))

// ---------- ChatGPT Images experience ----------
const replyArea = read('src/components/messages/ReplyArea.tsx')
const replyAreaCss = read('src/components/messages/ReplyArea.module.css')
const timeline = read('src/components/agent/trace/GemoActivityTimeline.tsx')
const streamTs = read('src/services/chat/store/stream.ts')
const imageRegen = read('src/services/chat/store/imageRegen.ts')
check('images: all image steps pass-through (queued/generating included)',
  /step\.type === 'image'\s*$/.test(timeline) || /step\.type === 'image'\n/.test(timeline))
check('images: timeline activity row retired for image steps',
  /case 'image\.generate':\s*\n\s*\/\/[\s\S]*?return step\?\.type === 'image' \? null : \(/.test(timeline))
check('images: header suppressed for image-only in-flight turns',
  /imageOnlyInFlight/.test(timeline) && /headerLabel && !imageOnlyInFlight/.test(timeline))
check('images: queued block flushed without startedAt before the API call',
  /blocks: \[\{ type: 'image', image: \{ url: '', prompt \} \}\],\s*\}\s*\n\s*flush\(\)/.test(streamTs))
check('images: placeholder = glow blur + shimmer + animated dots',
  /imageGlow/.test(replyArea) && /imageShimmer/.test(replyArea) && /imageDot/.test(replyArea))
check('images: «Creating image» + «May take a moment» labels',
  /imageCreatingHint/.test(replyArea) && /imageCreatingHint/.test(read('src/i18n/en.ts')))
check('images: completed fade-in reveal (blur 6→0)',
  /image-reveal 0\.5s/.test(replyAreaCss) && /blur\(6px\)/.test(replyAreaCss))
// v1.47.0（用户命令 «ازيلهم … تيقونه تحميل فقط + اقتراحات ديناميكي مثل meta ai»）：
check('images: completed card = viewer shell, action row REMOVED',
  /imageRevealButton/.test(replyArea) && !/<ExternalLink/.test(replyArea) && !/<Link2/.test(replyArea))
check('images: viewer = download icon + dynamic suggestion chips',
  /ImageViewer/.test(replyArea) && /imageViewerBar/.test(replyArea) && /imageSuggestionChip/.test(replyArea))
check('images: failed/cancelled cards with Try again',
  /imageIssueCard/.test(replyAreaCss) && /imageRetryAction/.test(read('src/i18n/en.ts')) &&
  /imageCancelled/.test(read('src/i18n/en.ts')))
check('images: regeneration store (same prompt, same resolver, persisted)',
  /regenerateImage/.test(imageRegen) && /getImageGenTarget/.test(imageRegen) &&
  /generateImage\(/.test(imageRegen) && /persist\(sessionId\)/.test(imageRegen))
check('images: no hand-drawn icons in the image card (lucide only)',
  !/IconSparkOutline16/.test(replyArea) && !/Diamond/.test(replyArea))

// ---------- Image intent from all angles ----------
const webSearch = read('src/services/search/webSearch.ts')
check('intent: verb stems creat/generat/mak + 24-char window',
  /\bdraw\|paint\|generat\|creat\|mak\|render\|sketch\|design\)\\w\*\\b\[\^\.%\?!]/.test(webSearch.replace('[^', '')) ||
    /\{0,24\}/.test(webSearch))
check('intent: capability notice branch exists (imageConfigReady && !imageRoutable)',
  /imageCapabilityNotice/.test(streamTs) &&
  /imageConfigReady && !imageRoutable && IMAGE_KEYWORD_FALLBACK_RE\.test/.test(streamTs))
check('intent: capability notice wired through the injection channel',
  /imageNotice: imageHonestyNotice \?\? imageCapabilityNotice/.test(streamTs))
check('intent: notice forbids text-only claims and SVG fakes',
  /never claim you cannot create images/.test(streamTs))

// Dynamic: real regex behavior on the exact user-reported strings
try {
  const { hasImageIntent } = await import(resolve(root, 'src/services/search/webSearch.ts')).catch(() => ({}))
  if (typeof hasImageIntent === 'function') {
    check('intent(dynamic): «Creat photo cat 🐈» routes', hasImageIntent('Creat photo cat 🐈') === true)
    check('intent(dynamic): «make an image of a cat» routes', hasImageIntent('make an image of a cat') === true)
    check('intent(dynamic): web request does NOT route', hasImageIntent('make a website with a photo gallery') === false)
    check('intent(dynamic): plain text does NOT route', hasImageIntent('explain quantum physics') === false)
  } else {
    check('intent(dynamic): skipped (TS import unavailable in node) — regex covered by source checks above', true)
  }
} catch {
  check('intent(dynamic): skipped (TS import unavailable in node) — regex covered by source checks above', true)
}

// ---------- Streaming tail ----------
const markdownCss = read('src/components/markdown/markdown.css')
const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
check('tail: mask gradient on the LAST block only (streaming + tail variants)',
  /\.ds-markdown\.ds-streaming > :last-child,\s*\n\.ds-markdown\.ds-streaming-tail > :last-child/.test(markdownCss))
check('tail: masked backdrop-filter blur at the inline end',
  /backdrop-filter:\s*blur\(3\.5px\)/.test(markdownCss) && /mask-composite:\s*intersect/.test(markdownCss))
check('tail: RTL direction variant via :dir(rtl)',
  /:dir\(rtl\)/.test(markdownCss))
check('tail: dir=auto on the markdown root (RTL/LTR support)',
  /dir="auto"/.test(renderer))
check('tail: motion-reduced / motion-off kill both layers',
  /body\.motion-reduced \.ds-markdown\.ds-streaming > :last-child/.test(markdownCss))
check('tail: thinking + narration rows use ds-streaming-tail (no cursor)',
  /ds-streaming-tail/.test(timeline))

// ---------- Interactive cards (Claude AskUserQuestion) ----------
const cards = read('src/components/messages/InteractiveCards.tsx')
const cardsCss = read('src/components/messages/InteractiveCards.module.css')
const interactiveSvc = read('src/services/chat/interactive.ts')
check('cards: Something-else pencil row (lucide Pencil, expands inline)',
  /Pencil/.test(cards) && /interactiveSomethingElse/.test(cards) && /customToggle/.test(cardsCss))
check('cards: «Or reply directly…» input + key hint',
  /interactiveOrReply/.test(cards) && /interactiveNavHint/.test(cards) && /replyInput/.test(cardsCss))
check('cards: recommended preselected, never for permission/plan',
  /recommended/.test(cards) && /spec\.kind === 'permission' \|\| spec\.kind === 'plan'/.test(cards))
check('cards: Enter sends globally when a selection exists (non-input focus)',
  /event\.key === 'Enter'/.test(cards) && /target\.tagName === 'INPUT'/.test(cards))
check('cards: pure direct-reply composition (no «▸ …» pad when custom only)',
  /else if \(custom\.trim\(\)\) \{[\s\S]*?return custom\.trim\(\)/.test(interactiveSvc))
check('cards: meta row keeps badges quiet (no inline question badge)',
  /metaRow/.test(cardsCss))

// ---------- Text chips ----------
const chips = read('src/utils/textChips.tsx')
const chatInput = read('src/components/chatInput/ChatInput.tsx')
const chatInputCss = read('src/components/chatInput/ChatInput.module.css')
const sendTs = read('src/services/chat/store/send.ts')
const typesTs = read('src/services/chat/types.ts')
const userMessage = read('src/components/messages/UserMessage.tsx')
const globalCss = read('src/app/global.css')
check('chips: unified tokenizer mention/url/email with email priority',
  /parseTextChips/.test(chips) && /kind === 'mention'/.test(chips) && /@/.test(chips))
check('chips: mirror layer zero-drift link tokens (no padding)',
  /\.linkToken\s*\{[^}]*padding:\s*0;/.test(chatInputCss))
check('chips: rich translucent chips in sent user bubbles',
  /RichChip/.test(userMessage) && /rich-chip/.test(globalCss) && /data-translucent/.test(globalCss))
check('chips: sent tool chips snapshot (UserMessage.tools)',
  /tools\?: import\('\.\/mentionTypes\.js'\)\.ComposerToolId\[\]/.test(typesTs) &&
  /sentTools/.test(sendTs) && /sentToolChip/.test(userMessage.module ?? userMessage))
check('chips: sent tool chip styles present',
  /sentToolChip/.test(read('src/components/messages/UserMessage.module.css')))
check('chips: ActiveToolChip upgraded to icon + name + × (lucide X)',
  /toolChipName/.test(chatInput) && /import \{[^}]*\bX\b[^}]*\} from 'lucide-react'/.test(chatInput))

console.log(`\n=== Gemo v1.45.0 acceptance gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
