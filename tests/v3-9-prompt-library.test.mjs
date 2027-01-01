#!/usr/bin/env node
// v3.10 contract tests — Prompt Library (Settings → Prompts), updated by owner
// order («تبع Prompts في واجهة settings … وحتى من نظام زيله»): the twelve
// built-in prompt seeds are removed from the system (a fresh install seeds
// nothing; a stored copy from the old generation is purged once on read), and
// the section shows only the user's own prompts with full create / edit /
// delete. The ⌘K palette keeps inserting prompts as before.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const defaultExternals = ['react', 'react-dom', 'zustand', 'lucide-react']
// `tag` yields a distinct data: URL, so a tagged call evaluates a fresh module
// instance (same source, new store) — used to test rehydration from storage.
const loadModule = async (entry, externals = defaultExternals, tag = '') => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    external: externals,
  })
  const code = result.outputFiles[0].text + (tag ? `\n// module instance: ${tag}` : '')
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

/* The prompt store reads localStorage while the module is evaluated and writes
   it on every change, so a minimal shim must exist before the import runs. */
const storage = new Map()
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(key, String(value))
  },
  removeItem: (key) => {
    storage.delete(key)
  },
}
const STORAGE_KEY = 'chat-demo:prompt-library'
const persisted = () => JSON.parse(storage.get(STORAGE_KEY) ?? '[]')

const [store] = await Promise.all([loadModule('src/services/prompts/store.ts', [], 'first')])

/* -------------------------------------------------------------------------- */
/* The section is reachable: type, valid list, nav entries, deep link          */
/* -------------------------------------------------------------------------- */

test('section: "prompts" is a SettingsSection in the type and the valid list', () => {
  const state = read('src/components/settings/settingsDialogState.ts')
  assert.ok(/'prompts'/.test(state), 'the type includes prompts')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes("{ value: 'prompts',"), 'the section list includes prompts')
  assert.ok(dialog.includes("section === 'prompts' ? ("), 'the section renders its panel')
  assert.ok(read('src/services/nav.ts').includes("prompts: 'prompts'"), 'the deep link resolves')
})

/* -------------------------------------------------------------------------- */
/* v3.10: no built-in seeds in the system                                      */
/* -------------------------------------------------------------------------- */

test('store v3.10: a fresh install seeds nothing; the built-in list is gone from the roots', () => {
  assert.equal(store.usePrompts.getState().items.length, 0, 'no seeds on a fresh install')
  const source = read('src/services/prompts/store.ts')
  for (const gone of ['builtinPrompts', 'presetIds', 'builtIn: true', 'prompt-translate', 'prompt-summarize']) {
    assert.equal(source.includes(gone), false, `${gone} removed from the store`)
  }
  assert.equal(source.includes("typeof item.createdAt === 'number'"), true, 'stored items are validated strictly')
})

test('store v3.10: a stored copy from the built-in generation is purged once on read', async () => {
  storage.set(
    STORAGE_KEY,
    JSON.stringify([
      { id: 'prompt-translate', name: 'Translate', content: 'x', builtIn: true, createdAt: 0 },
      { id: 'prompt-summarize', name: 'Summarize', content: 'x', builtIn: true, createdAt: 0 },
      { id: 'p_custom_1', name: 'My prompt', content: 'hello', createdAt: 123 },
      { id: 'p_custom_2', name: 'Legacy shape', content: 'no createdAt' },
    ])
  )
  const reloaded = await loadModule('src/services/prompts/store.ts', [], 'purge-test')
  const items = reloaded.usePrompts.getState().items
  assert.equal(items.length, 1, 'only the user prompt survives')
  assert.equal(items[0].id, 'p_custom_1')
})

test('store v3.10: add → update → remove through the public API, persisted to localStorage', () => {
  assert.equal(store.addPrompt('  ', 'content'), false, 'an empty name is rejected')
  assert.equal(store.addPrompt('Daily plan', 'Plan my day:'), true)
  assert.equal(store.addPrompt('Review', 'Review this code:'), true)
  let items = store.usePrompts.getState().items
  assert.equal(items.length, 2)
  assert.equal(items[0].name, 'Review', 'newest first')
  assert.ok(persisted().length === 2, 'persisted')

  assert.equal(store.updatePrompt(items[1].id, 'Daily plan v2', 'Plan my day better:'), true)
  assert.equal(store.usePrompts.getState().items[1].name, 'Daily plan v2')

  assert.equal(store.removePrompt(items[0].id), undefined)
  items = store.usePrompts.getState().items
  assert.equal(items.length, 1)
  assert.equal(items[0].name, 'Daily plan v2', 'the user prompt is deletable — no built-in protection anymore')
  assert.ok(persisted().length === 1)
})

test('store: filterPrompts matches name or content, case-insensitively', () => {
  const items = store.usePrompts.getState().items
  assert.equal(store.filterPrompts(items, 'PLAN').length, 1, 'name match')
  assert.equal(store.filterPrompts(items, 'better').length, 1, 'content match')
  assert.equal(store.filterPrompts(items, 'nothing').length, 0)
  assert.equal(store.filterPrompts(items, '').length, items.length, 'empty query shows everything')
})

test('store: a fresh module instance rehydrates from localStorage', async () => {
  const reloaded = await loadModule('src/services/prompts/store.ts', [], 'rehydrate-test')
  assert.deepEqual(
    reloaded.usePrompts.getState().items.map((item) => item.name),
    store.usePrompts.getState().items.map((item) => item.name)
  )
})

/* -------------------------------------------------------------------------- */
/* The section UI: user prompts only, no filter tabs, no built-in badge        */
/* -------------------------------------------------------------------------- */

const ui = strip(read('src/components/settings/PromptLibrary.tsx'))
const css = read('src/components/settings/PromptLibrary.module.css')

test('component: the list wires the store; every prompt is editable and deletable', () => {
  for (const call of ['addPrompt(', 'updatePrompt(', 'removePrompt(', 'filterPrompts(']) {
    assert.ok(ui.includes(call), `${call} is wired`)
  }
  assert.equal(ui.includes('builtIn'), false, 'no built-in branches remain')
  assert.equal(ui.includes("value: 'builtIn'"), false, 'no built-in filter option')
  assert.equal(ui.includes('promptsBuiltIn'), false, 'no built-in badge')
  assert.equal(ui.includes('Segmented'), false, 'the All/Mine/Built-in filter tabs are gone')
})

test('component: empty states for "no prompts yet" and "no match"', () => {
  assert.ok(ui.includes("t('promptsEmpty')"), 'the empty state exists')
  assert.ok(ui.includes("t('promptsNoMatch', { query: keyword })"), 'the no-match state exists')
})

test('component: delete is a two-step confirm', () => {
  assert.ok(ui.includes('armedDeleteId'), 'the armed state exists')
  assert.ok(ui.includes("t('promptsDeleteHint')"), 'the confirm hint exists')
  assert.ok(ui.includes('variant="danger"'), 'the confirm is a danger button')
})

test('component: keyboard and accessibility contracts', () => {
  assert.ok(ui.includes('aria-label'), 'labelled controls')
  assert.ok(ui.includes('role="alert"'), 'validation errors alert')
  assert.ok(ui.includes('autoFocus'), 'focus management on the cancel path')
  assert.ok(css.includes('prefers-reduced-motion') === false, 'no OS lock overrides Settings Reduce Motion')
  assert.ok(css.includes('filter: blur') === false, 'no blur entry animations')
})
