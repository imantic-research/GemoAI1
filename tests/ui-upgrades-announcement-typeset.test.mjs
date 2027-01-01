#!/usr/bin/env node
/**
 * Regressions for announcement banners, chat typeset prose, compact mobile
 * model picker sizing, and unified modern image/file upload cards.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('announcement banner: four semantic variants, dark & light tokens, top-mounted in App', () => {
  const tsx = read('src/components/base/AnnouncementBanner.tsx')
  for (const variant of ['info', 'success', 'warning', 'error']) {
    assert.ok(tsx.includes(`'${variant}'`) || tsx.includes(`${variant}:`), `variant ${variant} defined`)
  }
  assert.ok(tsx.includes('ArrowRight') && tsx.includes('onDismiss'), 'action link arrow and dismiss control present')
  const css = read('src/components/base/AnnouncementBanner.module.css')
  assert.ok(css.includes(':global(body[data-ds-dark-theme]) .info'), 'dark info palette defined')
  assert.ok(css.includes(':global(body[data-ds-dark-theme]) .success'), 'dark success palette defined')
  assert.ok(css.includes(':global(body[data-ds-dark-theme]) .warning'), 'dark warning palette defined')
  assert.ok(css.includes(':global(body[data-ds-dark-theme]) .error'), 'dark error palette defined')
  assert.ok(css.includes('#071a2b') && css.includes('#061f1a') && css.includes('#251508') && css.includes('#240f12'), 'exact reference dark tones used')
  const update = read('src/components/base/UpdateBanner.tsx')
  assert.ok(update.includes('AnnouncementBanner'), 'UpdateBanner delegates to AnnouncementBanner')
  const app = read('src/app/App.tsx')
  assert.ok(app.indexOf('<UpdateBanner />') < app.indexOf('<div className={styles.content}>'), 'UpdateBanner sits at top of main above content')
})

test('chat typeset: minimalist hairline borderless table and crisp inline code chips', () => {
  const css = read('src/components/markdown/markdown.css')
  const wrapper = css.match(/\.markdown-table-wrapper \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(wrapper.includes('border: none;'), 'table wrapper drops heavy outer box border')
  assert.ok(wrapper.includes('border-radius: 0;'), 'table wrapper stays open and editorial')
  const evenRow = css.match(/\.ds-markdown tbody tr:nth-child\(even\) td \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(evenRow.includes('background: transparent;'), 'zebra stripe noise removed')
  const th = css.match(/\.ds-markdown th \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(th.includes('font-weight: 600;'), 'table headers use crisp semibold weight')
})

test('mobile model picker: bounded list height and compact rows on phones', () => {
  const css = read('src/components/chatInput/ModelPicker.module.css')
  assert.ok(css.includes('max-height: min(168px, 26dvh);'), 'tablet/phone list height capped')
  assert.ok(css.includes('max-height: min(154px, 25dvh);'), 'phone list height capped tightly')
  assert.ok(css.includes('max-height: min(138px, 23dvh);'), 'narrow phone list height capped')
  assert.ok(!css.includes('min-height: 44px;'), 'oversized 44px mobile model rows replaced with compact rows')
  const chatCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(chatCss.includes('max-height: min(62dvh,'), 'mobile composer wrapper is bounded so panels never fill screen')
})

test('unified uploads: DraftAttachments & MessageFile share FileCard with image thumb fallback and safe validation', async () => {
  const draft = read('src/components/chatInput/DraftAttachments.tsx')
  assert.ok(draft.includes('thumbnailUrl={item.isImage ? item.previewUrl : null}'), 'DraftAttachments passes image thumbnail into FileCard')
  assert.ok(!draft.includes('styles.localBadge'), 'cramped duplicate overlapping image badge removed')
  const msgFile = read('src/components/messages/MessageFile.tsx')
  assert.ok(msgFile.includes('thumbnailUrl={file.isImage && url ? url : null}'), 'MessageFile uses unified FileCard with image thumbnail')
  assert.ok(!msgFile.includes('window.open(') && !msgFile.includes('target="_blank"'), 'MessageFile opens previews in-app instead of target=_blank')
  const card = read('src/components/files/FileCard.tsx')
  assert.ok(card.includes('onError={() => setFailedThumbUrl(thumbnailUrl)}'), 'FileCard gracefully falls back to FileArt on broken image preview')
  const draftsService = read('src/services/chat/drafts.ts')
  assert.ok(draftsService.includes('URL.createObjectURL(file)') && draftsService.includes('catch'), 'createObjectURL wrapped safely')

  // Validate pure attachment rule using stripped source check (imports browser modules)
  const attachmentsSrc = read('src/services/attachments.ts')
  assert.ok(
    attachmentsSrc.includes('!isZipName(file.name) && !isAcceptedExt(file.name) && !isImage(resolveMimeType(file))'),
    'validateFiles accepts valid image/* blobs without extensions'
  )
  // Sanity-compile DraftAttachments/MessageFile/FileCard/AnnouncementBanner syntax via esbuild
  for (const rel of [
    'src/components/base/AnnouncementBanner.tsx',
    'src/components/files/FileCard.tsx',
    'src/components/chatInput/DraftAttachments.tsx',
    'src/components/messages/MessageFile.tsx',
  ]) {
    transformSync(read(rel), { loader: 'tsx', format: 'esm', target: 'node20' })
  }
})
