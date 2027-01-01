#!/usr/bin/env node
/**
 * composer-inline-panel — v-next: لوحات المودل والجهد صارت داخلية داخل الـ
 * composer (سلايد يتمدد مع الصندوق) بدل النوافذ المنبثقة العائمة.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('composer inline panel: shared store keeps one panel with a delayed close', () => {
  const store = read('src/components/chatInput/composerPanelState.ts')
  assert.ok(store.includes("'model' | 'effort' | 'attach'"), 'one panel at a time: model, effort, or attach')
  assert.ok(store.includes('slot: HTMLElement | null'), 'the slot lives inside the composer')
  assert.ok(store.includes('open: false'), 'close keeps the content mounted for the slide-out')
  assert.ok(store.includes('toggleComposerPanel'), 'the trigger toggles the inline panel')
  assert.equal(existsSync(resolve(root, 'src/components/chatInput/effortMenuState.ts')), false, 'the old popup store is deleted')
})

test('composer inline panel: model, effort, and attach render into the slot, never document.body', () => {
  for (const rel of [
    'src/components/chatInput/ModelPicker.tsx',
    'src/components/session/EffortControl.tsx',
    'src/components/chatInput/Mentions.tsx',
  ]) {
    const tsx = read(rel).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(tsx.includes('useComposerPanel'), `${rel} reads the inline panel store`)
    assert.ok(tsx.includes('createPortal') && /\bslot\s*,?\s*\)/.test(tsx), `${rel} portals into the composer slot`)
    assert.ok(!tsx.includes('document.body'), `${rel} never portals to document.body`)
    assert.ok(!tsx.includes('useAnchoredPosition'), `${rel} drops the floating positioning`)
  }
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes('registerComposerPanelSlot'), 'the composer owns the slot')
  assert.ok(input.includes('inlinePanelOpen'), 'the slot wrapper gets the open class')
  assert.ok(input.includes('closeComposerPanel'), 'send/plus/Escape close the inline panel')
})

test('composer inline panel: styles are inline expansion with no floating frame', () => {
  const inputCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(inputCss.includes('.inlinePanel {'), 'the inline panel wrapper exists')
  assert.ok(inputCss.includes('grid-template-rows: 0fr') && inputCss.includes('grid-template-rows: 1fr'), 'slide open/close')
  assert.ok(inputCss.includes('body.motion-off'), 'the single motion switch is respected')
  for (const rel of ['src/components/chatInput/ModelPicker.module.css', 'src/components/session/EffortControl.module.css']) {
    const css = read(rel)
    assert.ok(!css.includes('position: fixed'), `${rel} has no fixed floating window`)
    assert.ok(!css.includes('menu-pop-in'), `${rel} no longer pops like a popup`)
    const menu = css.match(/\.menu \{[^}]*\}/s)?.[0] ?? ''
    assert.ok(menu.length > 0, `${rel} keeps the inline .menu block`)
    assert.ok(!menu.includes('box-shadow') && !menu.includes('border:') && !menu.includes('background'), `${rel} .menu has no floating frame`)
  }
})

test('composer inline panel: attach opens three cards inside the composer', () => {
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(input.includes("toggleComposerPanel('attach')"), 'the plus button uses the shared panel store')
  assert.ok(input.includes("content={plusOpen ? undefined : t('plusToolsLabel')}"), 'the tooltip cannot cover the open attach panel')
  assert.ok(!input.includes('plusPhase'), 'the old floating-menu phase is removed')
  const mentions = read('src/components/chatInput/Mentions.tsx')
  assert.ok(!mentions.includes('document.body'), 'attach never portals to document.body')
  assert.ok(!mentions.includes('useAnchoredPosition'), 'attach has no floating positioning')
  assert.ok(mentions.indexOf("id: 'camera'") < mentions.indexOf("id: 'photo'"), 'camera is the first card')
  assert.ok(mentions.indexOf("id: 'photo'") < mentions.indexOf("id: 'document'"), 'photo is before document')
  assert.ok(mentions.includes('Paperclip'), 'document uses the reference paperclip icon')
  const css = read('src/components/chatInput/Mentions.module.css')
  assert.ok(css.includes('grid-template-columns: repeat(3'), 'photo, document, and camera are three equal items')
  assert.ok(css.includes('gap: 0') && css.includes('border-inline-start: 1px solid'), 'attach items are separated by crisp vertical hairlines')
  const inputCss = read('src/components/chatInput/ChatInput.module.css')
  assert.ok(inputCss.includes('inlinePanelAttach') && inputCss.includes('padding-inline: 0'), 'attach panel is full-bleed inside the composer frame')
  assert.ok(!css.includes('margin-inline-start: -1px') && css.includes('width: 100%'), 'items touch through layout instead of a negative-margin hack')
  assert.ok(css.includes('border-bottom: 1px solid') && css.includes('border-radius: 0'), 'attach strip uses a straight flat bottom hairline divider with no rounded bottom corners')
  assert.ok(!css.includes('border-end-end-radius') && !css.includes('border-end-start-radius'), 'no rounded bottom corners inside the composer')
  assert.ok(css.match(/\.palette \{[^}]*padding: 0;/s), 'the panel has no residual vertical inset')
  assert.ok(!css.includes('aspect-ratio: 1 / 1'), 'attach items stay compact horizontal buttons')
  assert.ok(!css.includes('position: fixed'), 'attach has no fixed popup')
  assert.ok(css.includes('attach-panel-in'), 'attach uses the same smooth enter motion')
})

test('composer attach strip: theme tokens and compact fixed geometry prevent crowding', () => {
  const css = read('src/components/chatInput/Mentions.module.css')
  const card = css.match(/\.toolRow \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(card.includes('var(--dsw-alias-label-primary)'), 'attach buttons use the theme label token')
  assert.ok(card.includes('transparent'), 'attach buttons sit cleanly on the composer surface')
  assert.ok(card.includes('height: 58px') && card.includes('min-height: 0'), 'desktop attach strip stays sleek and compact')
  assert.ok(css.includes('grid-auto-rows: 52px') && css.includes('grid-auto-rows: 56px'), 'phone rows keep compact stable geometry')
  const fileCard = read('src/components/files/FileCard.module.css')
  assert.ok(fileCard.includes('var(--dsw-alias-bg-elevated)'), 'file cards use the same theme surface')
  assert.ok(!fileCard.includes('var(--dsw-specific-input-major)'), 'the mismatched input token is removed')
})

test('composer attach panel: closing stays mounted, animates out, and restores focus', () => {
  const tsx = read('src/components/chatInput/Mentions.tsx')
  assert.ok(tsx.includes("const mounted = panel === 'attach' && slot !== null"), 'the delayed close keeps the panel mounted')
  assert.ok(tsx.includes('styles.paletteClosing'), 'the closing state is rendered')
  assert.ok(tsx.includes('aria-hidden={!open}'), 'the closing panel is hidden from assistive technology')
  assert.ok(tsx.includes('previousFocus'), 'focus returns to the trigger')
  const css = read('src/components/chatInput/Mentions.module.css')
  assert.ok(css.includes('attach-panel-out'), 'the exit animation exists')
  assert.ok(css.includes('pointer-events: none'), 'the closing panel cannot be clicked')
})
