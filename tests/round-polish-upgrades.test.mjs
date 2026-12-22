import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { build } from 'esbuild'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const stubApiClient = {
  name: 'stub-api-client',
  setup(buildApi) {
    buildApi.onResolve({ filter: /api\/client\.js$/ }, () => ({
      path: 'stub-api-client',
      namespace: 'stub',
    }))
    buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const API_ORIGIN = ""; export const apiFetch = async () => null;',
      loader: 'js',
    }))
  },
}

const loadModule = async (entry) => {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react-dom', 'zustand', 'lucide-react'],
    plugins: [stubApiClient],
  })
  const code = result.outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

const [searchMod, mdMod] = await Promise.all([
  loadModule('src/services/search/webSearch.ts'),
  loadModule('src/components/markdown/markdownHelpers.ts'),
])

test('webSearch: normalizeCanonicalUrl strips tracking params, hash, trailing slash, and www/m prefixes', () => {
  assert.equal(
    searchMod.normalizeCanonicalUrl('https://www.example.com/news/post/?utm_source=x&fbclid=123&id=7#section'),
    'https://example.com/news/post?id=7'
  )
  assert.equal(
    searchMod.normalizeCanonicalUrl('https://m.example.com/news/post?id=7&gclid=abc'),
    'https://example.com/news/post?id=7'
  )
  assert.equal(
    searchMod.normalizeCanonicalUrl('https://example.com/'),
    'https://example.com/'
  )
})

test('webSearch: isRecencySensitiveQuery recognizes English and Arabic freshness queries', () => {
  assert.equal(searchMod.isRecencySensitiveQuery('latest AI benchmarks 2026'), true)
  assert.equal(searchMod.isRecencySensitiveQuery('أحدث أخبار الذكاء الاصطناعي اليوم'), true)
  assert.equal(searchMod.isRecencySensitiveQuery('history of ancient Mesopotamia'), false)
})

test('webSearch: inferYearFromText extracts plausible recent publication years', () => {
  assert.equal(searchMod.inferYearFromText('OpenAlex — Nature (2025) · cited 120×'), '2025-01-01')
  assert.equal(searchMod.inferYearFromText('Crossref (2024) revised (2026)'), '2026-01-01')
  assert.equal(searchMod.inferYearFromText('No year here'), undefined)
})

test('webSearch: registers Europe PMC and arXiv research engines alongside canonical dedup', () => {
  const src = read('src/services/search/webSearch.ts')
  assert.ok(src.includes('searchEuropePmc'), 'Europe PMC engine wired')
  assert.ok(src.includes('searchArxiv'), 'arXiv engine wired')
  assert.ok(src.includes('normalizeCanonicalUrl'), 'canonical URL dedup wired')
  assert.ok(src.includes('MAX_HITS = 24'), 'expanded hit budget')
  assert.ok(src.includes('Cite a source inline by writing the token [citation:N]'), 'citation contract preserved')
})

test('markdownHelpers: extracts table matrix and serializes clean Markdown & RFC-4180 CSV', () => {
  const table = {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', children: [{ type: 'text', value: 'Model' }] },
          { type: 'tableCell', children: [{ type: 'text', value: 'Notes, "v2"' }] },
        ],
      },
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', children: [{ type: 'strong', children: [{ type: 'text', value: 'Alpha | 1' }] }] },
        ],
      },
    ],
  }
  const matrix = mdMod.extractTableMatrix(table)
  assert.deepEqual(matrix, [
    ['Model', 'Notes, "v2"'],
    ['Alpha | 1', ''],
  ])
  assert.equal(
    mdMod.tableToMarkdown(matrix),
    '| Model | Notes, "v2" |\n| --- | --- |\n| Alpha \\| 1 |  |'
  )
  assert.equal(
    mdMod.tableToCsv(matrix),
    'Model,"Notes, ""v2"""\nAlpha | 1,'
  )
})

test('markdownHelpers: parses GitHub callouts and leaves ordinary blockquotes untouched', () => {
  const plain = {
    type: 'blockquote',
    children: [{ type: 'paragraph', children: [{ type: 'text', value: 'Simple quote.' }] }],
  }
  assert.equal(mdMod.parseCalloutBlockquote(plain), null)

  const tip = {
    type: 'blockquote',
    children: [
      {
        type: 'paragraph',
        children: [{ type: 'text', value: '[!TIP]\nUse logical CSS properties for RTL.' }],
      },
    ],
  }
  const parsed = mdMod.parseCalloutBlockquote(tip)
  assert.equal(parsed.kind, 'tip')
  assert.equal(parsed.title, 'Tip')
  assert.equal(parsed.bodyNodes[0].children[0].value, 'Use logical CSS properties for RTL.')
})

test('queued tray, timeline motion, and markdown RTL wiring are intact', () => {
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  const chatCss = read('src/components/chatInput/ChatInput.module.css')
  const sendQueue = read('src/services/chat/store/sendQueue.ts')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const mdCss = read('src/components/markdown/markdown.css')

  const trayIdx = chatInput.indexOf('styles.queuedTray')
  const wrapperIdx = chatInput.indexOf('styles.wrapper')
  assert.ok(trayIdx > -1 && trayIdx < wrapperIdx, 'queued tray sits above composer wrapper')
  assert.ok(sendQueue.includes('restoreDraftSnapshot'), 'Edit/Cancel restore queued snapshot')
  assert.ok(chatCss.includes('padding-inline: 12px 10px'), 'queued tray uses logical padding')
  assert.ok(timeline.includes('autoCollapseTimerRef'), 'timeline uses gentle settle timer before folding')
  assert.ok(mdCss.includes('border-inline-start: 2px solid'), 'blockquote uses logical border property')
  assert.ok(mdCss.includes('padding-inline-start: 18px'), 'lists use logical inline padding')
  assert.ok(mdCss.includes('.ds-markdown-callout'), 'callout styles exist')
  assert.ok(mdCss.includes('.markdown-table-actions'), 'table action bar styles exist')
})
