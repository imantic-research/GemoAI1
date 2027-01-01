#!/usr/bin/env node
// v3.9 contract tests — the memory bank browser in Settings → Memory and its
// import / export route. The studio is a React component, so its wiring is
// checked as source contracts; the pure modules it leans on (the fuzzy kernel,
// memoryIO and the store's public API) are loaded with esbuild and exercised.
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
    // A data: URL module cannot resolve bare specifiers, so zustand is bundled in.
    external: externals,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const [fuzzy, memoryIO, memory, i18n] = await Promise.all([
  loadModule('src/services/search/fuzzyMatch.ts'),
  loadModule('src/services/memory/memoryIO.ts'),
  loadModule('src/services/memory/store.ts'),
  loadModule('src/i18n/en.ts'),
])

const studio = strip(read('src/components/settings/MemoryStudio.tsx'))
const studioRaw = read('src/components/settings/MemoryStudio.tsx')
const cssRaw = read('src/components/settings/MemoryStudio.module.css')
const css = strip(cssRaw)
const en = read('src/i18n/en.ts')

/* -------------------------------------------------------------------------- */
/* The browser                                                                */
/* -------------------------------------------------------------------------- */

test('v3.9 memory bank: the studio renders search, category chips and the list between the stats and the activity log', () => {
  assert.ok(studio.includes('<MemoryMasterSwitch />'), 'the master switch stays')
  assert.ok(studio.includes('<MemoryBank entries={entries} />'), 'the bank browser is mounted with the live entries')
  assert.ok(studio.includes('<MemoryActivityLog />'), 'the activity log stays')
  assert.ok(
    studio.indexOf('<MemoryBank entries={entries} />') > studio.indexOf('styles.statsBar') &&
      studio.indexOf('<MemoryBank entries={entries} />') < studio.indexOf('<MemoryActivityLog />'),
    'the bank sits after the stats bar and before the activity log'
  )

  // Search field → local fuzzy filter → highlighted rows.
  assert.ok(studio.includes('from \'../../services/search/fuzzyMatch.js\''), 'the shared fuzzy kernel is used')
  assert.ok(studio.includes('fuzzySearch(query, byRecency, (entry) => entry.content)'), 'the query filters the entries locally')
  assert.ok(studio.includes('highlightParts(item.content, ranges)'), 'matches are highlighted from the kernel ranges')
  assert.ok(studio.includes('<mark') && studio.includes('styles.bankMark'), 'matched text is marked')
  assert.ok(studio.includes('aria-label={t(\'memoryBankSearchPlaceholder\')}'), 'the search field is labelled')
  assert.ok(studio.includes("event.key === 'Escape'"), 'Escape clears the search')

  // Category chips: one per store category plus All, each a real toggle button.
  assert.ok(studio.includes('role="group"') && studio.includes('aria-label={t(\'memoryBankFilterLabel\')}'), 'the chips are a labelled group')
  assert.equal((studio.match(/aria-pressed=\{activeCategory === /g) ?? []).length, 2, 'All and every category chip expose aria-pressed')
  for (const category of ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary']) {
    assert.ok(studio.includes(`${category}: 'memoryCat`), `the ${category} chip maps to its label`)
  }
  assert.ok(studio.includes("useState<MemoryCategory | 'all'>('all')"), 'the filter is typed against the store category union')

  // Rows carry content, category, pin state and age.
  for (const className of ['bankList', 'bankRow', 'bankContent', 'bankCategory', 'bankMetaText']) {
    assert.ok(studio.includes(`styles.${className}`), `the list renders styles.${className}`)
  }
  assert.ok(studio.includes('<ul') && studio.includes('<li'), 'the entries are a real list')
  assert.ok(studio.includes("t('memoryBankCreated'") && studio.includes("t('memoryBankLastUsed'"), 'created and last-used dates are shown')
  assert.ok(studio.includes('dir="auto"'), 'memory text keeps its own writing direction')
})

test('v3.9 memory bank: both empty states exist and there is still no manual "add a memory" form', () => {
  assert.ok(studio.includes("t('memoryEmptyTitle')") && studio.includes("t('memoryEmptyBody')"), 'no memories yet')
  assert.ok(studio.includes("t('memorySearchEmpty', { query: query.trim() })"), 'no match for the current search')
  assert.equal((studio.match(/styles\.bankEmpty\b/g) ?? []).length >= 2, true, 'both states render the empty block')
  assert.equal(studio.includes('AddPlaceholder'), false, 'the v2.3 manual add input stays removed')
  assert.equal(studio.includes('memoryAddButton'), false, 'no "Remember" button')
  assert.equal(studio.includes('<textarea'), false, 'no text entry for memories — they are learned in chat')
})

test('v3.9 memory bank: pin, delete and clear all go through the store, and pinned entries sort first', () => {
  assert.ok(studio.includes('from \'../../services/memory/store.js\''), 'the store is the only writer')
  assert.ok(studio.includes('setMemoryPinned(entry.id, !pinned)'), 'pin toggles through setMemoryPinned')
  // `pinned` is optional on stored entries; React drops aria-pressed for undefined,
  // so the row normalises it and every pin button states "true" or "false".
  assert.ok(studio.includes('const pinned = entry.pinned === true'), 'the optional pinned flag is normalised')
  assert.ok(studio.includes('aria-pressed={pinned}'), 'the pin button always exposes its state')
  assert.ok(studio.includes('removeMemory(entry.id)'), 'delete goes through removeMemory')
  assert.ok(studio.includes('aria-label={t(\'memoryBankDelete\')}'), 'the delete button is labelled')

  // Pinned first: the pinned partition is spread before the unpinned one.
  const pinnedAt = studio.indexOf('...hits.filter((hit) => hit.item.pinned), ...hits.filter((hit) => !hit.item.pinned)')
  assert.ok(pinnedAt !== -1, 'pinned hits are ordered before the rest')

  // Clear all is a two-step confirm: the first click only arms it.
  const armedAt = studio.indexOf('clearArmed ? (')
  const clearAt = studio.indexOf('clearAllMemory()')
  assert.ok(armedAt !== -1 && clearAt > armedAt, 'clearAllMemory runs only inside the armed branch')
  assert.equal((studio.match(/clearAllMemory\(\)/g) ?? []).length, 1, 'exactly one call site')
  assert.ok(studio.includes('onClick={() => setClearArmed(true)}'), 'the resting button arms the confirm step')
  assert.ok(studio.includes("t('memoryBankClearPrompt')") && studio.includes("t('memoryBankClearConfirm')"), 'the prompt and the confirm label are shown')
  assert.ok(studio.includes('t(\'cancel\')'), 'the confirm step can be cancelled')

  // The real API does what the labels promise.
  memory.clearAllMemory()
  const first = memory.addMemoryDetailed('I prefer TypeScript over JavaScript for new files', 'preference', {})
  const second = memory.addMemoryDetailed('Our backend API pagination limit is 100 items', 'project', {})
  const third = memory.addMemoryDetailed('I review PRs on Fridays', 'workflow', {})
  assert.equal(memory.useMemoryBank.getState().entries.length, 3)
  memory.setMemoryPinned(third.id, true)
  assert.equal(memory.useMemoryBank.getState().entries.find((entry) => entry.id === third.id).pinned, true, 'setMemoryPinned pins')
  memory.setMemoryPinned(third.id, false)
  assert.equal(memory.useMemoryBank.getState().entries.find((entry) => entry.id === third.id).pinned, false, 'setMemoryPinned unpins')
  memory.removeMemory(second.id)
  assert.deepEqual(
    memory.useMemoryBank.getState().entries.map((entry) => entry.id).sort(),
    [first.id, third.id].sort(),
    'removeMemory drops exactly that entry'
  )
  memory.clearAllMemory()
  assert.equal(memory.useMemoryBank.getState().entries.length, 0, 'clearAllMemory empties the bank')
})

/* -------------------------------------------------------------------------- */
/* Export / import                                                            */
/* -------------------------------------------------------------------------- */

test('v3.9 memory bank: export builds the payload with buildExportPayload and downloads a dated JSON file', () => {
  assert.ok(studio.includes('buildExportPayload(entries)'), 'the payload comes from memoryIO')
  assert.ok(studio.includes('new Blob(') && studio.includes("type: 'application/json'"), 'the payload is a JSON blob')
  assert.ok(studio.includes('URL.createObjectURL(blob)') && studio.includes('URL.revokeObjectURL(url)'), 'the blob is downloaded through an object URL that is released')
  assert.ok(studio.includes('link.download = memoryBankFileName(new Date())'), 'the file name is stamped at download time')
  assert.ok(
    studio.includes('`gemo-memory-bank-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`'),
    'the file name is gemo-memory-bank-YYYY-MM-DD.json'
  )

  // A real payload round-trips through the parser.
  memory.clearAllMemory()
  const pinned = memory.addMemoryDetailed('My production database is PostgreSQL 16 on AWS RDS', 'project', { pinned: true })
  memory.addMemoryDetailed('I collect vinyl records as a weekend hobby', 'preference', {})
  const payload = memoryIO.buildExportPayload(memory.useMemoryBank.getState().entries)
  assert.equal(payload.magic, memoryIO.MEMORY_IO_MAGIC)
  assert.equal(payload.version, memoryIO.MEMORY_IO_VERSION)
  assert.equal(payload.count, 2)
  const verdict = memoryIO.parseImportPayload(JSON.stringify(payload))
  assert.equal(verdict.ok, true)
  assert.equal(verdict.entries.length, 2)
  assert.equal(verdict.entries.find((entry) => entry.id === pinned.id).pinned, true, 'the pinned state survives the export')
  memory.clearAllMemory()
})

test('v3.9 memory bank: import shows the verdict first and only adds on confirm, through addMemoryDetailed', () => {
  assert.ok(studio.includes('type="file"') && studio.includes('accept=".json,application/json"'), 'a JSON file picker')
  assert.ok(studio.includes("onClick={() => fileInput.current?.click()}"), 'the Import button opens the picker')
  assert.ok(studio.includes('event.target.value = \'\''), 'the picker resets so the same file can be picked again')
  assert.ok(studio.includes('parseImportPayload(await file.text())'), 'the file text goes through parseImportPayload')
  assert.ok(studio.includes('verdict.ok'), 'the verdict gates the flow')
  assert.ok(studio.includes("kind: 'import-ready'") && studio.includes("kind: 'import-invalid'"), 'ready and invalid are separate states')
  assert.ok(studio.includes("noticeIsError ? 'alert' : 'status'"), 'errors are announced as alerts, verdicts as status')
  assert.ok(studio.includes("t('memoryBankImportInvalid', { file: notice.fileName, reason: notice.reason })"), 'an invalid file shows the parser reason')
  assert.ok(studio.includes("t('memoryBankImportReady', { file: notice.fileName, count: notice.entries.length })"), 'a valid file shows how many entries would be added')
  assert.ok(studio.includes('onClick={confirmImport}'), 'the count is confirmed before anything is written')
  assert.ok(studio.includes('if (notice?.kind !== \'import-ready\')'), 'confirm only acts on a ready verdict')
  assert.ok(studio.includes('tally[importMemory(entry)] += 1'), 'every entry is added one by one')
  assert.ok(studio.includes('addMemoryDetailed(entry.content,'), 'entries go through the store public API')
  assert.ok(studio.includes("isMemoryCategory(entry.category) ? entry.category : 'summary'"), 'an unknown category falls back like the store loader does')
  assert.ok(studio.includes('pinned: entry.pinned === true,'), 'the pinned state is carried into the store')
  assert.ok(studio.includes("return result.status === 'rejected-sensitive' || result.status === 'rejected-invalid' ? 'skipped' : 'updated'"), 'rejections are counted as skipped, merges as updated')
  assert.ok(studio.includes("t('memoryBankImportDone', {"), 'the result reports added / updated / skipped')
  // The read is wrapped: a bad file becomes a notice, never an exception.
  const readAt = studio.indexOf('const readImportFile = async (file: File) => {')
  const body = studio.slice(readAt, studio.indexOf('const onImportFile'))
  assert.ok(readAt !== -1 && body.includes('try {') && body.includes('} catch (error) {'), 'file reads and parsing are guarded')
})

test('v3.9 memory bank: parseImportPayload never throws and explains every rejected file', () => {
  const bad = [
    '',
    'not json',
    'null',
    '42',
    '[]',
    '"text"',
    '{}',
    JSON.stringify({ magic: 'other', version: 'v1.18.0', entries: [] }),
    JSON.stringify({ magic: memoryIO.MEMORY_IO_MAGIC, entries: [] }),
    JSON.stringify({ magic: memoryIO.MEMORY_IO_MAGIC, version: 'v2.0.0', entries: [] }),
    JSON.stringify({ magic: memoryIO.MEMORY_IO_MAGIC, version: 'v1.18.0', entries: 'nope' }),
  ]
  const wrongMagic = `wrong magic: expected ${memoryIO.MEMORY_IO_MAGIC}`
  const expectedReasons = [
    'payload is not valid JSON',
    'payload is not valid JSON',
    'payload is not an object',
    'payload is not an object',
    // An array is an object in JavaScript, so the parser rejects it one check later.
    wrongMagic,
    'payload is not an object',
    wrongMagic,
    wrongMagic,
    'unsupported payload version: undefined',
    'unsupported payload version: v2.0.0',
    'entries is not an array',
  ]
  bad.forEach((raw, index) => {
    const verdict = memoryIO.parseImportPayload(raw)
    assert.deepEqual(verdict, { ok: false, error: expectedReasons[index] }, `input ${index} is rejected with its reason`)
  })

  const mixed = memoryIO.parseImportPayload(
    JSON.stringify({
      magic: memoryIO.MEMORY_IO_MAGIC,
      version: 'v1.18.0',
      entries: [
        { id: 'a', content: 'I review PRs on Fridays', category: 'workflow', pinned: true },
        { id: 'a', content: 'I review PRs on Fridays', category: 'workflow' },
        { id: 'b', content: 'short' },
        'not an entry',
        { content: 'Answer technical questions in English, then add an Arabic summary', category: 'instruction' },
      ],
    })
  )
  assert.equal(mixed.ok, true)
  assert.equal(mixed.entries.length, 2, 'the duplicate id, the short content and the non-entry are dropped')
  assert.equal(mixed.skipped, 3)
  assert.equal(mixed.entries[0].pinned, true)
  assert.ok(mixed.entries[1].id.startsWith('imp_'), 'an entry without an id gets one')
  // The parser warns about the short content and the duplicate id; a non-object
  // item is only counted in `skipped` (the UI reports that count, not the warnings).
  assert.equal(mixed.warnings.length, 2, 'the content drop and the duplicate id are reported as warnings')
})

test('v3.9 memory bank: the store API the import relies on keeps category, pin and source, and merges duplicates', () => {
  memory.clearAllMemory()
  const added = memory.addMemoryDetailed('Our current deployment target is AWS ECS Fargate', 'decision', {
    source: 'auto',
    pinned: true,
    baseScore: 0.5,
  })
  assert.equal(added.status, 'added')
  const stored = memory.useMemoryBank.getState().entries.find((entry) => entry.id === added.id)
  assert.equal(stored.category, 'decision')
  assert.equal(stored.pinned, true)
  assert.equal(stored.source, 'auto')
  assert.equal(stored.baseScore, 0.5)

  // Importing the same bank twice must not double it: the second pass merges.
  const again = memory.addMemoryDetailed('Our current deployment target is AWS ECS Fargate', 'decision', { pinned: true })
  assert.notEqual(again.status, 'added', 'a duplicate is merged, not added')
  assert.equal(memory.useMemoryBank.getState().entries.length, 1)

  const sensitive = memory.addMemoryDetailed('My api_key = sk-abcdefghijklmnopqrstuvwx', 'instruction', {})
  assert.equal(sensitive.status, 'rejected-sensitive', 'secrets are rejected on import exactly as in chat')
  const short = memory.addMemoryDetailed('short', 'summary', {})
  assert.equal(short.status, 'rejected-invalid')

  const working = memory.addMemoryDetailed('The scratch dir for this one-off task is /tmp/gemo-x42', 'summary', { sessionId: 'session-A' })
  assert.equal(memory.useMemoryBank.getState().entries.find((entry) => entry.id === working.id).layer, 'working', 'a session-scoped entry stays session-scoped')
  const recalled = memory.retrieveRelevantMemories('what is the scratch directory for the current task', 8)
  // Pinned memories are always recalled (the decision above); the contract here is
  // that the session-scoped entry is never among them.
  assert.equal(
    recalled.some((entry) => entry.id === working.id || entry.content.includes('/tmp/gemo-x42')),
    false,
    'a session-scoped entry is not recalled from another session'
  )
  memory.clearAllMemory()
})

/* -------------------------------------------------------------------------- */
/* Copy, stylesheet                                                            */
/* -------------------------------------------------------------------------- */

test('v3.9 memory bank: every copy key the studio uses exists once, and its placeholders match the call', () => {
  // A bare `t('key', { … })` call: the lookbehind keeps `createElement('a')` out.
  const calls = [...studioRaw.matchAll(/(?<![A-Za-z0-9_$.])t\('([A-Za-z0-9]+)'(?:,\s*\{([^}]*)\})?\)/g)]
  const used = new Set(calls.map((match) => match[1]))
  for (const key of used) {
    const definitions = (en.match(new RegExp(`^\\s*${key}:`, 'gm')) ?? []).length
    assert.equal(definitions, 1, `${key} is defined exactly once in en.ts`)
    assert.equal(typeof i18n.en[key], 'string', `${key} resolves to English copy`)
  }
  for (const [, key, params] of calls) {
    const template = i18n.en[key]
    for (const [, name] of (params ?? '').matchAll(/(\w+):/g)) {
      assert.ok(template.includes(`{${name}}`), `${key} fills {${name}}`)
    }
    for (const [, name] of template.matchAll(/\{(\w+)\}/g)) {
      assert.ok(params?.includes(`${name}:`), `${key}: the studio passes ${name}`)
    }
  }
  const bankKeys = [...used].filter((key) => key.startsWith('memoryBank'))
  assert.ok(bankKeys.length >= 20, 'the bank block carries its own copy')
  assert.ok(bankKeys.every((key) => key.startsWith('memoryBank')), 'new keys are memoryBank-prefixed')
})

test('v3.9 memory bank: every styles.bank* class the studio uses is defined', () => {
  const used = [...new Set([...studioRaw.matchAll(/styles\.([A-Za-z0-9]+)/g)].map((match) => match[1]))]
  for (const className of used) {
    // Defined on its own line or as part of a descendant selector (`.bankFoot .bankClearButton`).
    assert.ok(
      new RegExp(`(?:^|[^A-Za-z0-9_-])\\.${className}(?![A-Za-z0-9_-])`).test(cssRaw),
      `styles.${className} exists in the stylesheet`
    )
  }
  assert.ok(used.filter((className) => className.startsWith('bank')).length >= 25, 'the bank block has its own classes')
})

test('v3.9 memory bank: the stylesheet follows the motion, theme and RTL contracts', () => {
  assert.equal(/filter:\s*blur/.test(css), false, 'no blur entry animation')
  assert.equal(cssRaw.includes('prefers-reduced-motion'), false, 'the only reduced-motion switch is body.motion-off')
  assert.ok(css.includes('body.motion-off'), 'motion-off is honored explicitly')
  assert.equal(/(?:^|[\s;])(?:left|right|margin-left|margin-right|padding-left|padding-right)\s*:/m.test(css), false, 'no physical left/right properties')
  assert.equal(/@media[^{]*prefers-reduced-motion/.test(css), false, 'no OS reduce-motion media query')

  const start = cssRaw.indexOf('v3.9 — Memory bank browser')
  const end = cssRaw.indexOf('المفتاح الرئيسي + سجل نشاط وكيل الذاكرة')
  assert.ok(start !== -1 && end > start, 'the bank block is delimited')
  const block = strip(cssRaw.slice(start, end))
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false, 'the bank block uses tokens, no hard-coded colours')
  assert.equal(/rgba?\(/.test(block), false, 'the bank block uses tokens, no literal rgb()')
  assert.ok(block.includes('padding-inline:'), 'the search field uses a logical property')
})
