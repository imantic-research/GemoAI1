#!/usr/bin/env node
// v3.9 contract tests — Prompt Library (Settings → Prompts). The prompt store
// (services/prompts/store) was complete but the ⌘K palette could only insert a
// prompt; this section is the create / edit / delete surface over it.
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
    // A data: URL module cannot resolve bare specifiers, so anything the entry
    // needs (zustand for the stores) must be bundled in.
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

const [nav, store] = await Promise.all([
  // nav.ts only needs zustand; bundle it so the data: module is self-contained.
  loadModule('src/services/nav.ts', []),
  loadModule('src/services/prompts/store.ts', [], 'first'),
])

/* -------------------------------------------------------------------------- */
/* The section is reachable: type, valid list, nav entries, deep link          */
/* -------------------------------------------------------------------------- */

test('section: "prompts" is a SettingsSection in the type and the valid list', () => {
  const state = read('src/components/settings/settingsDialogState.ts')
  const union = state.slice(0, state.indexOf('export const useSettingsDialog'))
  assert.ok(/\|\s*'prompts'/.test(union), 'the SettingsSection union names prompts')
  const valid = state.slice(state.indexOf('const valid: SettingsSection[]'))
  assert.ok(valid.includes("'prompts',"), 'applySettingsSection accepts it (deep link → section)')
})

test('section: SettingsDialog lists it after Personality and renders PromptLibrary in the narrow wrapper', () => {
  const dialog = strip(read('src/components/settings/SettingsDialog.tsx'))
  const sections = dialog.slice(dialog.indexOf('const sections:'), dialog.indexOf('const SettingsContent'))
  const personality = sections.indexOf("{ value: 'personality', label: 'settingsSectionPersonality' },")
  const prompts = sections.indexOf("{ value: 'prompts', label: 'promptsTitle' },")
  assert.ok(personality !== -1 && prompts !== -1, 'both entries exist')
  assert.ok(prompts > personality, 'prompts follows personality')
  assert.ok(sections.indexOf("{ value: 'providers'") > prompts, '…and precedes providers')
  assert.ok(dialog.includes("import { PromptLibrary } from './PromptLibrary.js'"), 'the component is imported')
  const render = dialog.indexOf("{section === 'prompts' ? (")
  assert.ok(render !== -1, 'the tab panel has a prompts branch')
  const block = dialog.slice(render, render + 200)
  assert.ok(block.includes('<div className={styles.narrowSection}>') && block.includes('<PromptLibrary />'), 'rendered like CustomInstructions')
})

test('nav: /settings/prompts deep-links to the section', () => {
  const route = nav.parsePath('/settings/prompts')
  assert.equal(route.page, 'settings')
  assert.equal(route.settingsSection, 'prompts')
  assert.equal(nav.parsePath('/settings/not-a-section').page, 'not-found', 'unknown sections still 404')
  assert.ok(read('src/services/nav.ts').includes('prompts:'), 'SETTINGS_PATH_SECTIONS enumerates prompts')
})

/* -------------------------------------------------------------------------- */
/* The component wires the store's public API                                  */
/* -------------------------------------------------------------------------- */

const component = strip(read('src/components/settings/PromptLibrary.tsx'))
const palette = strip(read('src/components/palette/CommandPalette.tsx'))
const css = read('src/components/settings/PromptLibrary.module.css')
const cssStripped = strip(css)
const i18n = read('src/i18n/en.ts')

test('component: lists the store and wires addPrompt / updatePrompt / removePrompt / filterPrompts', () => {
  assert.ok(component.includes('usePrompts((state) => state.items)'), 'subscribes to the prompt list')
  assert.ok(component.includes('filterPrompts('), 'search goes through filterPrompts')
  assert.ok(component.includes('addPrompt(values.name, values.content)'), 'create calls addPrompt')
  assert.ok(component.includes('updatePrompt(id, values.name, values.content)'), 'edit saves through updatePrompt')
  assert.ok(component.includes('removePrompt(id)'), 'delete goes through removePrompt')
  assert.ok(component.includes("{ key: 'promptInsertedToast'"), 'insert confirms with the shared toast')
  assert.ok(component.includes('item.name') && component.includes('item.content') && component.includes('item.createdAt'), 'rows show name, preview and the created date')
})

test('component: the store limits drive the counters and the validation', () => {
  for (const limit of ['PROMPT_NAME_MAX', 'PROMPT_CONTENT_MAX']) {
    assert.ok(component.includes(`${limit},`), `${limit} is imported from the store`)
  }
  assert.ok(component.includes('name.length > PROMPT_NAME_MAX'), 'name is checked against the limit')
  assert.ok(component.includes('content.length > PROMPT_CONTENT_MAX'), 'content is checked against the limit')
  assert.ok(component.includes('{name.length}/{PROMPT_NAME_MAX}') && component.includes('{content.length}/{PROMPT_CONTENT_MAX}'), 'live counters')
  for (const key of ['promptsNameEmpty', 'promptsNameTooLong', 'promptsContentEmpty', 'promptsContentTooLong']) {
    assert.ok(component.includes(`'${key}'`), `${key} is raised by the form`)
    assert.ok(new RegExp(`^\\s*${key}:`, 'm').test(i18n), `${key} exists in en.ts`)
  }
  assert.ok(!/<input[^>]*maxLength=/.test(component), 'over-limit input stays editable so the too-long message is reachable')
})

test('component: empty states for "no prompts yet" and "no match"', () => {
  assert.ok(component.includes("t('promptsEmptyMine')") && component.includes("t('promptsEmpty')"), 'no prompts yet')
  assert.ok(component.includes("t('promptsNoMatch', { query: keyword })"), 'no match names the query')
  assert.ok(component.includes('visible.length > 0 ?'), 'the list and the empty state are exclusive')
})

test('component: "Use in chat" inserts through the exact palette mechanism', () => {
  const insert = 'setDraftText(useChatStore.getState().activeId, item.content)'
  assert.ok(palette.includes(insert), 'the palette action (paletteInsertPrompt) writes the active draft')
  assert.ok(component.includes(insert), 'the library uses the same call, not a second path')
  assert.ok(component.includes("import { setDraftText } from '../../services/chat/drafts.js'"), 'same import')
  assert.ok(component.includes("import { useChatStore } from '../../services/chat/store/index.js'"), 'same store')
  assert.ok(component.includes("t('promptsUseInChat')"), 'the action is labelled')
  assert.ok(component.includes('closeSettings()'), 'settings closes so the composer with the text is on screen')
})

test('component: delete is a two-step confirm and built-ins offer no delete', () => {
  assert.ok(component.includes("t('promptsDeleteHint')") && component.includes('role="alert"'), 'the armed state announces itself')
  assert.ok(component.includes('variant="danger" size="s" onClick={() => handleDelete(item.id)}'), 'the second click is the explicit danger button')
  assert.ok(component.includes('{item.builtIn ? null : ('), 'built-in rows have no delete (removePrompt keeps them)')
})

test('component: keyboard and accessibility contracts', () => {
  assert.ok(component.includes("event.key === 'Escape'") && component.includes('onCancel()'), 'Escape cancels the form')
  assert.ok(component.includes("if (event.key === 'Enter') {") && component.includes('contentRef.current?.focus()'), 'Enter in the name field moves to the content field')
  assert.ok(component.includes('aria-pressed={creating}'), 'the New prompt toggle exposes its state')
  assert.ok(component.includes('<label className={styles.fieldLabel} htmlFor={`${id}-name`}>'), 'the name field is labelled')
  assert.ok(component.includes('<label className={styles.fieldLabel} htmlFor={`${id}-content`}>'), 'the content field is labelled')
  assert.ok(component.includes('aria-invalid={nameError !== null}') && component.includes('aria-invalid={contentError !== null}'), 'invalid fields are marked')
  assert.ok(component.includes('role="alert"'), 'validation errors are alerts')
  assert.ok(component.includes("aria-label={t('promptsTitle')}"), 'the list is named')
  assert.ok(component.includes("ariaLabel={t('promptsFilterLabel')}"), 'the Segmented filter is named (its ariaLabel prop becomes aria-label)')
  // Every prompts* key the component names exists in en.ts.
  const used = new Set(component.match(/\bprompts[A-Z][A-Za-z]*/g) ?? [])
  assert.ok(used.size >= 20, 'the component uses the prompts copy')
  for (const key of used) {
    assert.ok(new RegExp(`^\\s*${key}:`, 'm').test(i18n), `${key} exists in en.ts`)
  }
})

/* -------------------------------------------------------------------------- */
/* Style contract: tokens, logical properties, motion rules                    */
/* -------------------------------------------------------------------------- */

test('css: design tokens only, no hard-coded colours, light and dark', () => {
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(cssStripped), 'no hex colours')
  assert.ok(!/\b(rgba?|hsla?)\(/.test(cssStripped), 'no rgb()/hsl() literals')
  assert.ok(!/[\s:](white|black)\s*[;,]/.test(cssStripped), 'no named colours')
  assert.ok((cssStripped.match(/var\(--dsw-/g) ?? []).length >= 20, 'colours come from the dsw tokens')
  assert.ok(cssStripped.includes(':global(body[data-ds-dark-theme]) .card'), 'the card adapts to the dark theme through tokens')
})

test('css: logical properties only (RTL)', () => {
  assert.ok(!/\b(margin|padding|border)-(left|right)\b/.test(cssStripped), 'no physical margin/padding/border sides')
  assert.ok(!/^\s*(left|right)\s*:/m.test(cssStripped), 'no physical left/right offsets')
  assert.ok(!/text-align:\s*(left|right)/.test(cssStripped), 'no physical text alignment')
  assert.ok(cssStripped.includes('margin-inline-start: auto') && cssStripped.includes('padding-inline: 12px 6px'), 'inline properties are used instead')
})

test('css: motion follows the single body.motion-off switch', () => {
  assert.ok(!/filter:\s*blur/.test(cssStripped), 'no blur entry animation')
  assert.ok(!css.includes('prefers-reduced-motion'), 'no reduced-motion media query')
  assert.ok(cssStripped.includes('var(--ds-ease-open)') && cssStripped.includes('var(--ds-dur-base)'), 'the entry animation uses the motion tokens')
  assert.ok(cssStripped.includes(':global(body.motion-off) .form'), 'body.motion-off stops it')
})

/* -------------------------------------------------------------------------- */
/* The store, through its public API (bundled with zustand, localStorage shim) */
/* -------------------------------------------------------------------------- */

test('store: seeds the twelve built-in prompts and writes nothing until a change', () => {
  const { items } = store.usePrompts.getState()
  assert.equal(items.length, 12)
  assert.ok(items.every((item) => item.builtIn && item.createdAt === 0))
  assert.equal(storage.size, 0)
})

test('store: add → update → remove through the public API, persisted to localStorage', () => {
  assert.equal(store.addPrompt('   ', 'text'), false, 'a blank name is rejected')
  assert.equal(store.addPrompt('Name', '   '), false, 'blank content is rejected')
  assert.equal(store.usePrompts.getState().items.length, 12, 'rejected adds change nothing')

  assert.equal(store.addPrompt('  Release notes  ', '  Draft release notes for:\n\n  '), true)
  const created = store.usePrompts.getState().items[0]
  assert.equal(created.name, 'Release notes', 'the name is trimmed')
  assert.equal(created.content, 'Draft release notes for:', 'the content is trimmed')
  assert.equal(created.builtIn, false)
  assert.ok(Number.isFinite(created.createdAt) && created.createdAt > 0, 'a creation time is stamped')
  assert.equal(store.usePrompts.getState().items.length, 13)
  assert.equal(persisted()[0].id, created.id, 'written through to localStorage')

  assert.equal(store.updatePrompt(created.id, '  Changelog  ', '  Summarise the changelog below:  '), true)
  const updated = store.usePrompts.getState().items.find((item) => item.id === created.id)
  assert.equal(updated.name, 'Changelog')
  assert.equal(updated.content, 'Summarise the changelog below:')
  assert.equal(updated.builtIn, false, 'the flag is kept')
  assert.equal(updated.createdAt, created.createdAt, 'the creation time is kept')
  assert.equal(persisted().find((item) => item.id === created.id).name, 'Changelog', 'the edit is persisted')
  assert.equal(store.updatePrompt(created.id, '', 'x'), false, 'an update needs both fields')
  assert.equal(store.usePrompts.getState().items.find((item) => item.id === created.id).name, 'Changelog', 'a rejected update changes nothing')

  store.removePrompt(created.id)
  assert.equal(store.usePrompts.getState().items.some((item) => item.id === created.id), false, 'removed from the state')
  assert.equal(persisted().some((item) => item.id === created.id), false, 'removed from storage')
  assert.equal(store.usePrompts.getState().items.length, 12)
})

test('store: built-ins cannot be removed; an edit to one is kept as an override', () => {
  const { items } = store.usePrompts.getState()
  store.removePrompt('prompt-translate')
  assert.ok(store.usePrompts.getState().items.some((item) => item.id === 'prompt-translate'), 'the built-in stays')
  assert.equal(store.usePrompts.getState().items.length, items.length)

  assert.equal(store.updatePrompt('prompt-translate', 'Translate (Arabic)', 'Translate to Arabic:\n\n'), true)
  const after = store.usePrompts.getState().items.find((item) => item.id === 'prompt-translate')
  assert.equal(after.name, 'Translate (Arabic)')
  assert.equal(after.content, 'Translate to Arabic:')
  assert.equal(after.builtIn, true, 'still a built-in, so the library still offers no delete for it')
})

test('store: filterPrompts matches name or content, case-insensitively', () => {
  const { filterPrompts, usePrompts } = store
  const items = usePrompts.getState().items
  assert.equal(filterPrompts(items, ''), items, 'a blank query returns the same list')
  assert.equal(filterPrompts(items, '   '), items)
  assert.deepEqual(filterPrompts(items, 'SUMmar').map((item) => item.id), ['prompt-summarize'], 'by name')
  assert.deepEqual(filterPrompts(items, 'sql query').map((item) => item.id), ['prompt-sql-query'], 'by content')
  assert.equal(filterPrompts(items, 'no-such-prompt-xyz').length, 0, 'no match is an empty list')
})

test('store: oversized values are clamped to PROMPT_NAME_MAX / PROMPT_CONTENT_MAX', () => {
  assert.equal(store.PROMPT_NAME_MAX, 40)
  assert.equal(store.PROMPT_CONTENT_MAX, 4000)
  assert.equal(store.addPrompt('n'.repeat(60), 'c'.repeat(4500)), true)
  const item = store.usePrompts.getState().items[0]
  assert.equal(item.name.length, 40)
  assert.equal(item.content.length, 4000)
  assert.equal(store.updatePrompt(item.id, 'm'.repeat(99), 'd'.repeat(99)), true)
  assert.equal(store.usePrompts.getState().items[0].name.length, 40)
  assert.equal(store.usePrompts.getState().items[0].content.length, 99, 'short values pass through untouched')
  store.removePrompt(item.id)
})

test('store: a fresh module instance rehydrates from localStorage', async () => {
  store.addPrompt('Reload check', 'Still here?')
  const fresh = await loadModule('src/services/prompts/store.ts', [], 'second')
  const items = fresh.usePrompts.getState().items
  const custom = items.find((item) => item.name === 'Reload check')
  assert.ok(custom, 'the custom prompt survives the reload')
  assert.equal(custom.content, 'Still here?')
  assert.equal(custom.builtIn, false)
  assert.equal(items.filter((item) => item.builtIn).length, 12, 'the built-ins are still there')
  assert.equal(items.find((item) => item.id === 'prompt-translate').name, 'Translate (Arabic)', 'the built-in override survives')

  // Corrupt storage must not throw: the store falls back to the built-ins.
  storage.set(STORAGE_KEY, '{not json')
  const broken = await loadModule('src/services/prompts/store.ts', [], 'third')
  assert.equal(broken.usePrompts.getState().items.length, 12)
  assert.equal(broken.usePrompts.getState().items.every((item) => item.builtIn), true)
})
