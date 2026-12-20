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
  assert.ok(store.includes("'model' | 'effort'"), 'one panel at a time: model or effort')
  assert.ok(store.includes('slot: HTMLElement | null'), 'the slot lives inside the composer')
  assert.ok(store.includes('open: false'), 'close keeps the content mounted for the slide-out')
  assert.ok(store.includes('toggleComposerPanel'), 'the trigger toggles the inline panel')
  assert.equal(existsSync(resolve(root, 'src/components/chatInput/effortMenuState.ts')), false, 'the old popup store is deleted')
})

test('composer inline panel: model and effort render into the slot, never document.body', () => {
  for (const rel of ['src/components/chatInput/ModelPicker.tsx', 'src/components/session/EffortControl.tsx']) {
    const tsx = read(rel).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(tsx.includes('useComposerPanel'), `${rel} reads the inline panel store`)
    assert.ok(tsx.includes('createPortal') && tsx.includes('slot,'), `${rel} portals into the composer slot`)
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
