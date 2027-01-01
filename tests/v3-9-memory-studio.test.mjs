#!/usr/bin/env node
// v3.10 contract tests — Settings → Memory redesigned by owner order
// («تصميم صلحه يظهر فقط واجه فيه فقرة بكل ملخصات التي يعرفها عليك النموذج
// مثل الموجودة في ChatGPT»): a quiet ChatGPT-style page — the memory switch,
// then the list of summaries the model knows about the user, each with a
// delete button, plus a two-step Clear all. The v3.9 bank browser (search,
// chips, export/import, activity log, stats) was retired with this order;
// the store itself is unchanged.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const loadModule = async (entry, externals = []) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    external: externals,
  })
  return import(`data:text/javascript;base64,${Buffer.from(`${result.outputFiles[0].text}\n// memory-studio`).toString('base64')}`)
}

const memory = await loadModule('src/services/memory/store.ts')

const studio = strip(read('src/components/settings/MemoryStudio.tsx'))
const css = strip(read('src/components/settings/MemoryStudio.module.css'))
const en = read('src/i18n/en.ts')

test('v3.10 memory page: the master switch and the summary list are the whole page', () => {
  assert.ok(studio.includes('<MemoryMasterSwitch />'), 'the memory switch stays')
  assert.ok(studio.includes('memoryList'), 'the summaries list is the page')
  assert.ok(studio.includes("t('memoryListTitle')"), 'the list has its title')
  assert.ok(studio.includes("t('memoryCount', { count: memories.length })"), 'the live count is shown')
  for (const retired of ['memoryBankSearchPlaceholder', 'fuzzySearch', 'highlightParts', 'buildExportPayload', 'parseImportPayload', 'MemoryActivity', 'sessionRecapCount', 'memoryStatsLine']) {
    assert.equal(studio.includes(retired), false, `${retired} retired with the ChatGPT-style redesign`)
  }
})

test('v3.10 memory page: each summary is a paragraph with its date and a delete button; superseded entries are not shown', () => {
  assert.ok(studio.includes('entry.content'), 'the summary text renders as the row body')
  assert.ok(studio.includes('entry.createdAt ? memoryDate(entry.createdAt)'), 'the date renders')
  assert.ok(studio.includes('removeMemory(entry.id)'), 'delete goes through the store')
  assert.ok(studio.includes("aria-label={t('memoryBankDelete')}"), 'the delete button is labelled')
  assert.ok(studio.includes('!entry.supersededBy'), 'superseded memories are not listed — the model no longer knows them')
  assert.ok(studio.includes('Number(b.pinned) - Number(a.pinned)'), 'pinned summaries sort first')
  assert.ok(studio.includes("t('memoryPinnedLabel')"), 'a pinned summary is marked')
})

test('v3.10 memory page: Clear all is a two-step confirm; the empty state explains how memories are learned', () => {
  assert.ok(studio.includes('clearAllMemory()'), 'clear all goes through the store')
  assert.ok(studio.includes('confirming ? ('), 'the confirm step exists before the destructive click')
  assert.ok(studio.includes("t('memoryClearConfirmBody')"), 'the confirm states the consequence')
  assert.ok(studio.includes("t('memoryEmptyTitle')") && studio.includes("t('memoryEmptyBody')"), 'the empty state exists')
  assert.ok(studio.includes("t('memoryEmptyBody')") && /emptyBody/.test(css), 'the empty state is styled')
})

test('v3.10 memory page: quiet design — theme tokens, logical properties, one motion switch, touch-friendly delete', () => {
  assert.ok(css.includes('var(--dsw-alias-'), 'theme tokens only')
  assert.ok(!/color:\s*#/.test(css), 'no hard-coded colours')
  assert.ok(css.includes('margin-inline-start'), 'logical properties for RTL')
  assert.equal(css.includes('prefers-reduced-motion'), false, 'no OS lock overrides Settings Reduce Motion')
  assert.ok(css.includes('body.motion-off'), 'the single motion switch is honored')
  assert.ok(css.includes('@media (hover: none)'), 'the delete button is always visible on touch')
  assert.ok(!css.includes('filter: blur'), 'no blur')
  assert.ok(en.includes('memoryListTitle') && en.includes('memoryPinnedLabel'), 'the new copy exists')
})

test('store contract (unchanged by the redesign): remove and clearAll still work through the public API', () => {
  memory.clearAllMemory()
  assert.equal(memory.addMemory('يفضل المستخدم الرد بالعربية العراقية', 'preference'), 'added')
  assert.equal(memory.addMemory('مشروع Gemo على React 19', 'project'), 'added')
  const before = memory.useMemoryBank.getState().entries
  assert.equal(before.length, 2)
  memory.removeMemory(before[0].id)
  assert.equal(memory.useMemoryBank.getState().entries.length, 1)
  memory.clearAllMemory()
  assert.equal(memory.useMemoryBank.getState().entries.length, 0)
})
