#!/usr/bin/env node
/**
 * v2.13 — unified search system tests («نظام بحث مثل كلاود»).
 *
 * Covers the whole unified pipeline end to end at the unit level:
 *  1. Natural-language search intent (Arabic + English) in one parser,
 *     with concept questions staying ordinary chat.
 *  2. Query extraction for the quick-search path.
 *  3. Tool scope: the Settings → General → Web search toggle declares the
 *     web toolset only; @tools still declares everything.
 *  4. The Worker search proxy parsers (DuckDuckGo HTML + lite).
 *  5. Canonical tool names (web_search / web_open) with legacy deepseek_*
 *     names still accepted for old stored replies.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { mentions, webSearch, coreRegistry, corePrompt } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const { parseDdgHtml, parseDdgLite, parseMojeek } = await (
  await import('./unit-build.mjs')
).loadUnit('worker/src/routes/search')

/* -------------------------------------------------------------------------- */
/* 1 — Natural-language search intent (v2.13)                                  */
/* -------------------------------------------------------------------------- */

test('search intent: explicit Arabic quick requests trigger a quick search', () => {
  for (const text of [
    'ابحث عن اسعار البيتكوين اليوم',
    'ابحثلي عن افضل مطاعم بغداد',
    'بحث لي عن الذكاء الاصطناعي',
    'دور على سعر الايفون الجديد',
    'دور لي عن اسعار السيارات',
    'سيرش عن اخبار الانتخابات',
  ]) {
    assert.equal(mentions.detectSearchIntent(text), 'quick', `expected quick for: ${text}`)
  }
})

test('search intent: explicit English quick requests trigger a quick search', () => {
  for (const text of [
    'search for latest AI news 2026',
    'can you search the web for weather in tunis',
    'google it for me',
    'look up the definition of entropy',
    'do a web search on solid state batteries',
  ]) {
    assert.equal(mentions.detectSearchIntent(text), 'quick', `expected quick for: ${text}`)
  }
})

test('search intent: explicit deep-research requests trigger the deep pipeline', () => {
  for (const text of [
    'اعمل لي بحث عميق عن اقتصاد الصين',
    'بحث عميق عن تاثير التغير المناخي',
    'do a deep research on solid state batteries',
    'deep research quantum error correction',
  ]) {
    assert.equal(mentions.detectSearchIntent(text), 'deep', `expected deep for: ${text}`)
  }
})

test('search intent: concept questions and ordinary chat never trigger a search', () => {
  for (const text of [
    'ما هو البحث العميق؟',
    'ما هي افضل محركات البحث؟',
    'شو رايك بالبحث العلمي الحديث؟',
    'اريد ان افهم البحث عن الحقيقة في الفلسفة',
    'hello how are you',
    'what is deep research in academia',
    'how do search engines work',
    'كيف اعمل قهوة لذيذة؟',
    'help me write an essay about search engines',
  ]) {
    assert.equal(mentions.detectSearchIntent(text), null, `expected null for: ${text}`)
  }
})

test('mentions: natural-language search request sets the turn mode without touching the text', () => {
  const parsed = mentions.parseTurnMentions('ابحث عن اسعار الذهب اليوم')
  assert.equal(parsed.searchMode, 'quick')
  assert.equal(parsed.messageText, 'ابحث عن اسعار الذهب اليوم', 'NL phrases are never stripped')
  assert.equal(parsed.toolsRequested, false)
})

test('mentions: @tokens keep priority over natural language', () => {
  const parsed = mentions.parseTurnMentions('ابحثلي عن شي @deepresearch')
  assert.equal(parsed.searchMode, 'deep', 'the explicit @deepresearch token wins')
  assert.ok(!parsed.messageText.includes('@deepresearch'), 'tokens are still stripped')
})

test('mentions: plain chat still resolves to no search', () => {
  const parsed = mentions.parseTurnMentions('شو اخبارك اليوم؟')
  assert.equal(parsed.searchMode, null)
  assert.equal(parsed.toolsRequested, false)
})

/* -------------------------------------------------------------------------- */
/* 2 — Query extraction for the quick path                                     */
/* -------------------------------------------------------------------------- */

test('extractSearchQuery: strips the command and keeps the query (ar + en)', () => {
  assert.equal(webSearch.extractSearchQuery('search for latest AI news'), 'latest AI news')
  assert.equal(webSearch.extractSearchQuery('ابحث عن اسعار البيتكوين'), 'اسعار البيتكوين')
  assert.equal(webSearch.extractSearchQuery('ابحثلي عن افضل مطاعم'), 'افضل مطاعم')
  assert.equal(webSearch.extractSearchQuery('دور على سعر الايفون'), 'سعر الايفون')
  assert.equal(webSearch.extractSearchQuery('بحث لي عن الذكاء الاصطناعي'), 'الذكاء الاصطناعي')
  assert.equal(webSearch.extractSearchQuery('google it for me about tunisia'), 'tunisia')
})

test('extractSearchQuery: caps at the word boundary near 120 chars', () => {
  const long = 'search for ' + 'quantum computing breakthroughs '.repeat(12)
  const query = webSearch.extractSearchQuery(long)
  assert.ok(query.length <= 120, `query length ${query.length} exceeds the cap`)
  assert.ok(!/\s$/.test(query), 'no trailing space after truncation')
})

/* -------------------------------------------------------------------------- */
/* 3 — Tool scope (Settings → General → Web search vs @tools)                  */
/* -------------------------------------------------------------------------- */

test('registry: web scope declares exactly the web-category tools', () => {
  const scoped = coreRegistry.buildToolDeclarations({}, 'web')
  const names = scoped.map((spec) => spec.function.name)
  assert.ok(names.includes('web_search'), 'web_search must be declared')
  assert.ok(names.includes('web_open'), 'web_open must be declared')
  for (const name of names) {
    const tool = coreRegistry.listTools().find((entry) => entry.name === name)
    assert.equal(tool?.category, 'web', `${name} is not a web tool`)
  }
  assert.ok(!names.includes('memory_save'), 'non-web tools stay out of the web scope')
  assert.ok(!names.includes('compact_context'), 'compaction stays out of the web scope')
})

test('registry: all scope still declares the full registry', () => {
  const all = coreRegistry.buildToolDeclarations({}, 'all')
  const names = new Set(all.map((spec) => spec.function.name))
  assert.ok(names.has('web_search'))
  assert.ok(names.has('memory_save'))
  assert.ok(names.has('compact_context'))
})

test('registry: default scope is all (backward compatible signature)', () => {
  const byDefault = coreRegistry.buildToolDeclarations({})
  assert.ok(byDefault.length > 0)
})

test('prompt: web scope renders the search directive, not the generic tool block', () => {
  const directive = corePrompt.buildToolUseDirective({}, 'web')
  assert.ok(directive.startsWith('WEB SEARCH'), 'web scope gets the Claude-style search directive')
  assert.ok(directive.includes('web_search'))
  // v2.14 — unified citation numbering: the model writes real [citation:N]
  // tokens; the app renders them as clickable markers.
  assert.ok(directive.includes('Cite a source inline by writing the token [citation:N]'), 'marker citation contract present')
  assert.ok(directive.includes('plain [N] or (N) do NOT link'), 'plain numbering explicitly rejected')
  assert.ok(!directive.includes('CALLING RULES'), 'generic tool rules stay out')
  const generic = corePrompt.buildToolUseDirective({}, 'all')
  assert.ok(generic.startsWith('TOOL USE'), 'all scope keeps the generic directive')
})

/* -------------------------------------------------------------------------- */
/* 4 — Worker search proxy parsers                                            */
/* -------------------------------------------------------------------------- */

const DDG_HTML_FIXTURE = `
<div class="results">
  <div class="result results_links">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fquantum&amp;rut=abc">Quantum <b>computing</b> explained</a>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fquantum&amp;rut=abc">Everything about qubits &amp; superposition in 2026</a>
  </div>
  <div class="result results_links">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fother.org%2Fphysics&amp;rut=def">Physics papers 2026</a>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fother.org%2Fphysics&amp;rut=def">Recent breakthroughs</a>
  </div>
</div>`

test('worker search: DDG HTML parser unwraps uddg redirects and zips snippets', () => {
  const hits = parseDdgHtml(DDG_HTML_FIXTURE)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].url, 'https://example.com/quantum')
  assert.equal(hits[0].title, 'Quantum computing explained')
  assert.equal(hits[0].snippet, 'Everything about qubits & superposition in 2026')
  assert.equal(hits[0].siteName, 'example.com')
  assert.equal(hits[1].url, 'https://other.org/physics')
})

test('worker search: DDG HTML parser caps at 12 hits and skips non-http hrefs', () => {
  const many = Array.from(
    { length: 20 },
    (_, index) =>
      `<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fsite${index}.com%2Fa">Result ${index}</a>`,
  ).join('')
  const hits = parseDdgHtml(many)
  assert.equal(hits.length, 12, 'hard cap of 12 results')
  const junk = parseDdgHtml('<a class="result__a" href="javascript:alert(1)">bad</a><a class="result__a" href="/relative/path">rel</a>')
  assert.equal(junk.length, 0, 'javascript:/relative hrefs are rejected')
})

const DDG_LITE_FIXTURE = `
<table>
  <tr><td><a rel="nofollow" href="https://en.wikipedia.org/wiki/Quantum_computing" class="result-link">Quantum computing - Wikipedia</a></td></tr>
  <tr><td class="result-snippet">Quantum computers perform calculations...</td></tr>
</table>`

test('worker search: DDG lite parser reads direct links and falls back to markdown', () => {
  const hits = parseDdgLite(DDG_LITE_FIXTURE)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].url, 'https://en.wikipedia.org/wiki/Quantum_computing')
  const markdown = parseDdgLite('Some intro text\n[Quantum computing](https://example.com/qc)\nMore text')
  assert.equal(markdown.length, 1)
  assert.equal(markdown[0].url, 'https://example.com/qc')
})

const MOJEEK_FIXTURE = `
<ul class="results-standard">
  <li>
    <h2><a class="title" href="https://www.mojeek.co.uk/about">Mojeek about page</a></h2>
    <p class="s">Independent search from the UK</p>
  </li>
  <li>
    <h2><a class="title" href="https://example.org/quantum">Quantum research portal</a></h2>
    <p class="s">Qubits explained</p>
  </li>
</ul>`

test('worker search: Mojeek parser reads the title anchors of the fallback chain', () => {
  const hits = parseMojeek(MOJEEK_FIXTURE)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].url, 'https://www.mojeek.co.uk/about')
  assert.equal(hits[0].title, 'Mojeek about page')
  assert.equal(hits[1].url, 'https://example.org/quantum')
})

test('worker search: fallback chain order is DuckDuckGo → Mojeek → Wikipedia', () => {
  const route = read('worker/src/routes/search.ts')
  const chainStart = route.indexOf('const upstreams: Array')
  const chain = route.slice(chainStart, route.indexOf('];', chainStart))
  const ddgAt = chain.indexOf('duckduckgo-html')
  const liteAt = chain.indexOf('duckduckgo-lite')
  const mojeekAt = chain.indexOf("name: 'mojeek'")
  const wikiAt = chain.indexOf("name: 'wikipedia'")
  assert.ok(ddgAt !== -1 && liteAt !== -1 && mojeekAt !== -1 && wikiAt !== -1)
  assert.ok(ddgAt < liteAt && liteAt < mojeekAt && mojeekAt < wikiAt, 'fallback order preserved')
})

/* -------------------------------------------------------------------------- */
/* 5 — Canonical names + wiring (source-of-truth assertions)                   */
/* -------------------------------------------------------------------------- */

test('unification: new search blocks write the canonical web_search name', () => {
  const research = read('src/services/chat/store/stream/research.ts')
  assert.ok(research.includes("name: 'web_search'"), 'canonical tool name emitted')
  assert.equal(research.includes('deepseek_web_search'), false, 'no legacy name in new writes')
  const toLocal = read('src/services/chat/history/toLocal.ts')
  assert.ok(toLocal.includes("'web_open'"), 'exports use the canonical web_open')
  assert.ok(toLocal.includes("'web_search'"), 'exports use the canonical web_search')
})

test('unification: legacy deepseek_* names stay readable for old stored replies', () => {
  const types = read('src/services/api/types.ts')
  assert.ok(types.includes("'deepseek_web_search' | 'deepseek_read_url'"), 'type union keeps legacy names')
  const timeline = read('src/components/messages/timeline/shared.tsx')
  assert.ok(timeline.includes("deepseek_web_search: 'toolNameWebSearch'"), 'timeline maps the legacy name')
  assert.ok(timeline.includes("deepseek_read_url: 'toolNameReadLink'"), 'timeline maps the legacy name')
  const typesDead = types.includes('CreateMessageRequest')
  assert.equal(typesDead, false, 'dead DeepSeek request types are removed from the roots')
})

test('unification: research notices point to the real General toggle', () => {
  const research = read('src/services/chat/store/stream/research.ts')
  assert.equal(research.includes('Settings → Tools'), false, 'ghost Tools section is gone')
  assert.ok(research.includes('Settings → General → Web search'), 'notices reference the visible switch')
})

test('settings: the Web search toggle exists in General and defaults off', () => {
  const settings = read('src/services/settings.ts')
  assert.ok(settings.includes("webSearchEnabled: read(KEYS.webSearchEnabled) === 'true'"), 'default is off until the user activates it')
  assert.ok(settings.includes('export const setWebSearchEnabled'), 'setter exported')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('<WebSearchRow />'), 'the row is rendered in General')
  assert.ok(dialog.includes('setWebSearchEnabled'), 'the row writes through the setter')
  const i18n = read('src/i18n/en.ts')
  assert.ok(i18n.includes('settingsWebSearchLabel'), 'label key exists')
  assert.ok(!i18n.includes('researchApprovalBody'), 'dead approval copy removed')
})

test('wiring: the toggle turns on the web-scoped tool runtime every turn', () => {
  const context = read('src/services/chat/store/stream/context.ts')
  assert.ok(context.includes('useSettings.getState().webSearchEnabled'), 'toggle read in turn state')
  assert.ok(context.includes('request.tools === true || webSearchAuto'), 'toggle enables the tool runtime')
  assert.ok(context.includes("toolScope: 'all' | 'web'"), 'scope derived per turn')
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('buildToolDeclarations(ctx.toolAvailability, ctx.toolScope)'), 'declarations respect the scope')
  assert.ok(stream.includes('buildToolUseDirective(ctx.toolAvailability, ctx.toolScope)'), 'directive respects the scope')
  const tools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(tools.includes("ctx.toolScope === 'web'"), 'execution is scope-guarded')
})

test('wiring: Worker exposes the unified search proxy routes', () => {
  const index = read('worker/src/index.ts')
  assert.ok(index.includes("path === '/v1/web-search'"), 'search route registered')
  assert.ok(index.includes("path === '/v1/web-open'"), 'page reader route registered')
  const route = read('worker/src/routes/search.ts')
  assert.ok(route.includes('UPSTREAM_TIMEOUT_MS'), 'upstream timeout is bounded')
  assert.ok(route.includes('parsePublicUrl'), 'page reader uses the shared lexical SSRF guard (private networks refused)')
  assert.ok(route.includes('fetchPublicUrl'), 'page reader validates DNS and every redirect hop')
})

test('wiring: the client engine pool puts the Worker SERP first and drops dead engines', () => {
  const source = read('src/services/search/webSearch.ts')
  assert.ok(source.includes('searchViaWorker(searchQuery, signal)'), 'worker engine joins the pool')
  const poolStart = source.indexOf('const engines: Array')
  const poolText = source.slice(poolStart, source.indexOf('      ]', poolStart))
  const workerAt = poolText.indexOf('searchViaWorker')
  const wikiAt = poolText.indexOf('searchWikipedia')
  assert.ok(workerAt !== -1 && wikiAt !== -1 && workerAt < wikiAt, 'the Worker SERP engine is listed first')
  assert.equal(source.includes('searchReddit'), false, 'the CORS-dead Reddit engine is removed from the roots')
  assert.ok(source.includes("searchWikipediaIn(query, 'ar'"), 'Arabic queries search both Wikipedia languages')
  const web = read('src/services/tools/catalog/web.ts')
  assert.ok(web.includes('/v1/web-open?url='), 'readPage gains the Worker reader fallback')
})

test('quality: buildSearchContext keeps grounding + injection defense', () => {
  const context = webSearch.buildSearchContext('test query', [
    { title: 'Result one', url: 'https://example.com/one', snippet: 'first finding', siteName: 'example.com' },
  ])
  assert.ok(context.includes('Web search results for "test query"'))
  assert.ok(context.includes('GROUNDING RULES'), 'anti-fabrication contract present')
  assert.ok(context.includes('SECURITY NOTE'), 'prompt-injection defense present')
  const empty = webSearch.buildSearchContext('q', [])
  assert.equal(empty, '', 'no hits → no injected context')
})
