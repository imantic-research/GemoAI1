#!/usr/bin/env node
/**
 * Regressions for the live phase loader (red swirl / orange sphere, crisp dither)
 * and the reference-grade attachment cards shared by the composer and chat.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('loader: shapes stay inside the canvas and dither cells follow CSS pixels on every DPR', () => {
  const loader = read('src/components/ui/loader.tsx')
  assert.ok(loader.includes("variant === 'blur' ? 0.52 : 0.6"), 'reference scale keeps the orb unclipped')
  assert.equal(loader.includes('0.94'), false, 'old oversized scale that clipped the orb is gone')
  assert.ok(loader.includes('scale?: number') && loader.includes('pxSize?: number'), 'scale and pixel size are tunable')
  const shaders = read('src/components/ui/loader-utils/shaders.ts')
  assert.ok(shaders.includes('uniform float u_dpr;'), 'dither shader knows the device pixel ratio')
  assert.ok(shaders.includes('devicePx') && shaders.includes('floor(basePx * max(u_dpr, 1.0))'), 'dither cells snap to device pixels from CSS px')
  assert.equal(shaders.includes('clamp(basePx, 1.5, max(2.0, minRes / 16.0))'), false, 'old resolution-dependent cells removed')
  assert.ok(shaders.includes('threshold * 0.82 + 0.04'), 'crisp Bayer dots replace the wide blurry spread')
  const mount = read('src/components/ui/loader-utils/shader-mount.tsx')
  assert.ok(mount.includes("getUniformLocation(program, 'u_dpr')"), 'WebGL passes the DPR uniform')
  assert.ok(mount.includes('shapeField2D') && mount.includes('bayer4') && mount.includes('fillRect'), '2D fallback draws the same dither shapes')
})

test('live phase loader: red swirl for thinking and orange sphere for responding, used in chat row and timeline header', () => {
  const live = read('src/components/ui/LivePhaseLoader.tsx')
  assert.ok(live.includes("thinking: { color: '#e11d48', shape: 'swirl'"), 'thinking is red swirl')
  assert.ok(live.includes("responding: { color: '#ea580c', shape: 'sphere'"), 'responding is orange sphere')
  assert.ok(live.includes('variant="dither"'), 'both phases use the crisp dither style')
  assert.ok(live.includes('pxSize={1}') && live.includes('scale={0.82}'), 'small loader uses a fine, unclipped grid')
  const reply = read('src/components/messages/ReplyArea.tsx')
  assert.ok(reply.includes('<LivePhaseLoader') && reply.includes("phase={loaderPhase}"), 'chat live row uses the shared loader')
  assert.ok(reply.includes('thinkingActive={isThinkingActive}'), 'reply area tells the timeline which phase is active')
  assert.equal(reply.includes("from '@/components/ui/loader.js'"), false, 'reply area no longer wires colors/shapes itself')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  // v3.7.0: the loader lives in the orb slot (the AI face takes it over once the group settles).
  const headerArea = timeline.slice(timeline.indexOf('headerOrbSlot'), timeline.indexOf('LiveSub text={liveSub}'))
  assert.ok(headerArea.includes("<LivePhaseLoader") && headerArea.includes("thinkingActive ? 'thinking' : 'responding'"), 'timeline header loader switches phase')
  assert.ok(headerArea.includes("header.phase === 'working'") && headerArea.includes('streaming ?'), 'header loader runs only while live')
  const timelineCss = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.ok(timelineCss.includes('.headerLoader') && timelineCss.includes('flex: none'), 'header loader keeps its box')
})

test('file art: covers the reference formats with colored badges and detailed previews', () => {
  const art = read('src/components/files/FileArt.tsx')
  for (const key of ['doc', 'pdf', 'md', 'mdx', 'csv', 'xls', 'xlsx', 'txt', 'ppt', 'pptx', 'zip', 'rar', 'tar', 'gz', 'code', 'html', 'js', 'jsx', 'tsx', 'css', 'json', 'img', 'png', 'jpg', 'jpeg', 'video']) {
    assert.ok(art.includes(`'${key}'`), `format ${key} is defined`)
  }
  assert.ok(art.includes('FILE_BADGE_COLORS') && art.includes("pdf: '#ef4444'") && art.includes("xlsx: '#059669'"), 'type badges use crisp reference colors')
  assert.ok(art.includes('MarkdownArt') && art.includes('TableArt') && art.includes('ArchiveArt') && art.includes('SlideArt') && art.includes('PictureArt') && art.includes('VideoArt') && art.includes('CodeArt') && art.includes('CssArt') && art.includes('JsonArt'), 'each format has a real placeholder illustration')
  const css = read('src/components/files/FileArt.module.css')
  assert.ok(css.includes('.badge') && css.includes('var(--file-badge'), 'badge paints from the type color')
  assert.ok(css.includes('box-shadow') && css.includes('border-radius: 8px'), 'sheet has a precise rounded card surface')
  assert.equal(css.includes('bg-orange-'), false, 'no tailwind utility dependency in the art')
})

test('file card: shared rich card keeps behavior, keyboard access, and touch-friendly actions', () => {
  const card = read('src/components/files/FileCard.tsx')
  assert.ok(card.includes("import { FileArt, fileFormatOf } from './FileArt.js'"), 'card renders the format art')
  assert.ok(card.includes('compact = false') && card.includes('compact && styles.compact'), 'composer gets a compact variant')
  assert.ok(card.includes("t('uploadFileStatusLocal')"), 'local-only state preserved')
  assert.ok(card.includes("role={onClick ? 'button' : undefined}") && card.includes('onKeyDown'), 'openable cards are keyboard accessible')
  assert.ok(card.includes('onPreview') && card.includes('onRemove') && card.includes('onRetry'), 'preview, remove and retry actions remain')
  const css = read('src/components/files/FileCard.module.css')
  assert.ok(css.includes('var(--dsw-alias-bg-elevated)'), 'uses the shared theme surface')
  assert.equal(css.includes('var(--dsw-specific-input-major)'), false, 'old mismatched token stays gone')
  assert.ok(css.includes('@media (hover: none)'), 'actions stay visible on touch devices')
  assert.ok(css.includes('@media (max-width: 380px)'), 'small phones get a tighter card width')
  assert.ok(css.includes('.caption') && css.includes('text-overflow: ellipsis'), 'long file names stay tidy')
  assert.ok(css.includes(':global(body.motion-off)'), 'single motion switch respected')
})

test('attachments: composer and chat both use the upgraded card and polished image thumbs', () => {
  const draft = read('src/components/chatInput/DraftAttachments.tsx')
  assert.ok(draft.includes('<FileCard') && /\bcompact\b/.test(draft), 'composer passes the compact card')
  const message = read('src/components/messages/MessageFile.tsx')
  assert.ok(message.includes("from '../files/FileCard.js'"), 'chat files use the same card')
  const composerCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(composerCss.includes('backdrop-filter: blur(6px)'), 'image attachment controls use crisp glass chrome')
  assert.ok(composerCss.includes('@media (hover: none)'), 'composer remove control is reachable on touch')
  assert.ok(composerCss.includes('inset-inline-end: 5px') && composerCss.includes('inset-block-end: 5px'), 'preview and local badge no longer overlap')
  const messageCss = read('src/components/messages/MessageFile.module.css')
  assert.ok(messageCss.includes('border-radius: 18px') && messageCss.includes('scale(1.03)'), 'chat image thumbnails are polished with a subtle hover zoom')
  const harness = read('src/app/DesignHarness.tsx')
  assert.ok(harness.includes("import { FileCard } from '../components/files/FileCard.js'"), 'design harness shows attachment cards')
  assert.ok(harness.includes("import { LivePhaseLoader } from '../components/ui/LivePhaseLoader.js'"), 'design harness shows both live phases')
})
