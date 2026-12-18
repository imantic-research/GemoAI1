#!/usr/bin/env node
/**
 * v2.14 — Citations 2026 (beUI) + root removal of the old search UI.
 *
 * Covers the whole redesign contract end to end at the unit level:
 *  1. The old side-panel system is deleted FROM THE ROOTS (files, store,
 *     mounts, stream pushes) — nothing may resurrect it.
 *  2. The new beUI 2026 «Citations» system: inline numbered markers,
 *     stacked favicons, numbered rows with per-site favicons, the
 *     collapsible «Sources» disclosure owned by the response, focus flow
 *     (marker → row), progressive reveal, and the single motion switch.
 *  3. The @-mention tools palette is gone from the chat box: Deep Research
 *     activates via Settings → General → Web search (already covered by
 *     search-system tests) and explicit text; the «+» attach menu survives.
 *  4. The 2026 research timeline: five-phase rail, live query ticker,
 *     verified/conflicts/gaps chips — all inside the reply row.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// Same shim as search-system.test.mjs: the client bundle reads the origin
// global at module scope.
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

/* -------------------------------------------------------------------------- */
/* 1 — The old system is deleted from the roots                               */
/* -------------------------------------------------------------------------- */

test('v2.14 roots: the old side-panel sources system no longer exists anywhere', () => {
  for (const rel of [
    'src/components/search/SearchPanel.tsx',
    'src/components/search/SearchPanel.module.css',
    'src/components/search/searchPanelState.ts',
    'src/components/search/Source.tsx',
    'src/components/search/Source.module.css',
    'src/components/search/SourceCard.tsx',
    'src/components/search/SourceCard.module.css',
    'src/components/search/SiteLogo.tsx',
    'src/components/search/SiteLogo.module.css',
    'src/components/search/CitationLink.tsx',
    'src/components/ui/hover-card.tsx',
  ]) {
    assert.equal(exists(rel), false, `${rel} must be deleted from the roots`)
  }
  // No live file may reference the retired store or component.
  for (const rel of [
    'src/app/App.tsx',
    'src/components/messages/MessageList.tsx',
    'src/components/messages/AssistantMessage.tsx',
    'src/components/messages/timeline/ActivityTimeline.tsx',
    'src/services/chat/store/stream/research.ts',
  ]) {
    const source = read(rel)
    assert.ok(!source.includes('SearchPanel'), `no SearchPanel in ${rel}`)
    assert.ok(!source.includes('searchPanelState'), `no searchPanelState in ${rel}`)
    assert.ok(!source.includes('toggleSearchPanel'), `no toggleSearchPanel in ${rel}`)
  }
  const research = read('src/services/chat/store/stream/research.ts')
  assert.ok(!research.includes('openSearchPanel'), 'the research stream never opens a side panel')
  assert.ok(!research.includes('updateSearchPanelSources'), 'the research stream never pushes to a panel')
  assert.ok(research.includes('server_tool_use'), 'deep research still records searches as reply blocks')
})

/* -------------------------------------------------------------------------- */
/* 2 — The beUI 2026 Citations system                                          */
/* -------------------------------------------------------------------------- */

test('v2.14 citations: marker + stack + list + collapsible disclosure (beUI layout)', () => {
  const citations = read('src/components/search/Citations.tsx')
  assert.ok(citations.includes('export type CitationItem'), 'CitationItem contract')
  assert.ok(citations.includes('export const Citation = ({'), 'inline marker component')
  assert.ok(citations.includes('export const CitationStack'), 'stacked favicons component')
  assert.ok(citations.includes('export const CitationList'), 'numbered rows component')
  assert.ok(citations.includes('export const Citations'), 'collapsible disclosure component')
  assert.ok(citations.includes('toCitationItems'), 'view Source → CitationItem adapter')
  // Every site shows its own icon: favicons derive from the source URL, and a
  // globe icon shows when the favicon is missing or broken (beUI contract).
  assert.ok(citations.includes('faviconUrl'), 'favicon derived from each URL')
  assert.ok(citations.includes('<Globe'), 'globe fallback for missing favicons')
  assert.ok(citations.includes('rel="noopener noreferrer"'), 'rows open in a safe new tab')
  // Marker → row focus flow: the marker opens the disclosure of the same
  // response and lights the row it leads to.
  assert.ok(citations.includes('focusCitation(entry, citationId)'), 'marker focuses its row')
  assert.ok(citations.includes('scrollIntoView'), 'focused row scrolls into view')
  assert.ok(citations.includes('aria-expanded'), 'disclosure is an accessible disclosure')
  assert.ok(citations.includes("t('citationsViewCitation'"), 'accessible marker name «View citation N»')
})

test('v2.14 citations CSS: progressive reveal + highlight + single motion switch', () => {
  const css = read('src/components/search/Citations.module.css')
  assert.ok(css.includes('row-in'), 'rows reveal progressively as sources stream')
  assert.ok(css.includes('row-lit'), 'the row a marker leads to is lit')
  assert.ok(css.includes('grid-template-rows: 0fr'), 'Notion-style collapse open')
  assert.ok(css.includes('grid-template-rows: 1fr'), 'Notion-style collapse closed')
  assert.ok(css.includes('@media (max-width: 720px)'), 'mobile precision block exists')
  assert.ok(css.includes('body.motion-off'), 'single motion switch honored')
  assert.ok(!css.includes('motion-reduced'), 'dead motion contract never re-added')
  assert.ok(!css.includes('blur('), 'no blur from the roots')
})

test('v2.14 citations state: one store, per-message ownership', () => {
  const state = read('src/components/search/citationsState.ts')
  for (const fn of ['openCitations', 'toggleCitations', 'closeCitations', 'focusCitation', 'clearCitationsFocus']) {
    assert.ok(state.includes(`export const ${fn}`), `${fn} exported`)
  }
  assert.ok(state.includes('useCitationsOpen'), 'open selector')
  assert.ok(state.includes('useCitationsFocus'), 'focus selector')
})

test('v2.14 answer: the response owns its sources collection; markers share its entry', () => {
  const answer = read('src/components/messages/AssistantMessage.tsx')
  assert.ok(answer.includes('<Citations entry={citationsEntry} citations={toCitationItems(view.sources)}'), 'Citations under the answer')
  assert.ok(answer.includes('const citationsEntry = message.id'), 'entry is the message id (marker→row ownership)')
  // idPrefix defaults to the cache key inside Markdown, and the answer
  // passes cacheKey={message.id} — the same id as the Citations entry.
  assert.ok(answer.includes('cacheKey={message.id}'), 'the answer markdown is keyed by the message id')
  const markdown = read('src/components/markdown/Markdown.tsx')
  assert.ok(markdown.includes('CitationsIdContext.Provider'), 'renderer wrapped with the citations id context')
  assert.ok(markdown.includes('citationIdPrefix ?? cacheKey'), 'idPrefix defaults to the cache key (message id)')
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(renderer.includes('<Citation'), 'citation nodes render as beUI markers')
  assert.ok(!renderer.includes('CitationLink'), 'old prompt-kit citation pill gone')
})

/* -------------------------------------------------------------------------- */
/* 3 — The @-palette is gone from the chat box                                 */
/* -------------------------------------------------------------------------- */

test('v2.14 composer: the @-mention tools palette is retired from the roots', () => {
  const mentionsUi = read('src/components/chatInput/Mentions.tsx')
  assert.ok(!mentionsUi.includes('ToolsPalette'), 'no tools palette export')
  assert.ok(!mentionsUi.includes('readMentionState'), 'no mention state reader')
  assert.ok(!mentionsUi.includes('filterTools'), 'no tool filtering')
  assert.ok(!mentionsUi.includes('COMPOSER_TOOLS'), 'no composer tool registry')
  assert.ok(!mentionsUi.includes('deepresearch'), 'no Deep Research entry in the box')
  assert.ok(mentionsUi.includes('PlusToolsPopover'), 'the «+» attach menu survives untouched')

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!chatInput.includes('ToolsPalette'), 'no palette rendered in the composer')
  assert.ok(!chatInput.includes('ActiveToolChip'), 'no deep-research chip row')
  assert.ok(!chatInput.includes('setDraftTool'), 'no tool drafts any more')
  assert.ok(!chatInput.includes("readMentionState(text, caret)"), 'no live @-mention tracking')
  assert.ok(chatInput.includes('SkillSlashPalette'), 'the /-skills palette is untouched')

  const drafts = read('src/services/chat/drafts.ts')
  assert.ok(!drafts.includes('tool:'), 'no tool field in the draft model')
  assert.ok(!drafts.includes('setDraftTool'), 'no tool setter')

  const parser = read('src/services/chat/mentions.ts')
  assert.ok(!parser.includes('toolChip'), 'the parser takes text only (chip parameter retired)')
  assert.ok(parser.includes('detectSearchIntent'), 'natural-language search intent still parsed')
})

test('v2.14 composer: the sent Deep Research mark lives on the user message (Claude style)', () => {
  const marks = read('src/components/messages/sentToolMarks.tsx')
  assert.ok(marks.includes('sentToolDef'), 'definition lookup')
  assert.ok(marks.includes('Telescope'), 'research glyph')
  const user = read('src/components/messages/UserMessage.tsx')
  assert.ok(user.includes('sentToolDef'), 'the bubble renders sent marks from the new module')
  assert.ok(!user.includes("from '../chatInput/Mentions.js'"), 'no palette imports in the bubble')
})

/* -------------------------------------------------------------------------- */
/* 4 — The 2026 research timeline                                              */
/* -------------------------------------------------------------------------- */

test('v2.14 timeline: five-phase research rail with live progress', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes("['planning', 'searching', 'reading', 'analyzing', 'writing']"), 'the five phases')
  assert.ok(timeline.includes('researchRail'), 'the rail is rendered')
  assert.ok(timeline.includes('phaseStateOf'), 'per-phase done/active/pending state')
  assert.ok(timeline.includes('useQueryTicker'), 'live query ticker kept for searching phases')
  assert.ok(timeline.includes('researchPhaseVerifying'), 'cross-verification phase shown')
  assert.ok(timeline.includes('CitationStack'), 'rows preview sources as stacked favicons')
  assert.ok(timeline.includes('focusCitation(messageId, null)'), 'rows open the citations of the SAME message')
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.ok(css.includes('.researchRail'), 'rail styles')
  assert.ok(css.includes('@media (max-width: 720px)'), 'mobile precision for the rail')
})

test('v2.14 i18n: the citations strings exist and the old panel strings are gone', () => {
  const en = read('src/i18n/en.ts')
  assert.ok(en.includes("citationsTitle: 'Sources'"), 'disclosure title')
  assert.ok(en.includes('citationsCount:'), 'count line')
  assert.ok(en.includes('citationsViewCitation:'), 'accessible marker name')
  assert.ok(!en.includes('messageSearchSummary'), 'old summary row strings retired')
  assert.ok(!en.includes('searchSliderPrev'), 'old panel slider strings retired')
  assert.ok(!en.includes('sourceCardOpen'), 'old card strings retired')
})

/* -------------------------------------------------------------------------- */
/* 5 — Unified citation numbering (quick search / deep pack / web tools)      */
/* -------------------------------------------------------------------------- */

test('v2.14 numbering: the view registry numbers sources chronologically', async () => {
  const { view } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
  const source = (url) => ({ url, title: url, snippet: 's', siteName: 'x' })
  const searchResults = (urls) => ({
    type: 'web_search_tool_result',
    tool_use_id: 'srv',
    kind: 'search',
    content: urls.map((url) => ({
      type: 'web_search_result',
      title: url,
      url,
      snippet: 's',
      site_icon: null,
      site_name: 'x',
      encrypted_content: '',
      page_age: null,
    })),
  })
  const built = view.buildReplyView(
    {
      id: 'n1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      thinking: false,
      status: 'done',
      blocks: [
        // server results first (research phase), then a model tool result —
        // chronological order must win over the old tool-first pass.
        { type: 'server_tool_use', id: 'srv', name: 'web_search', input: { action: 'search', queries: ['q'] }, caller: { type: 'direct' }, kind: 'search' },
        searchResults(['https://a.dev/1', 'https://b.dev/2']),
        { type: 'text', text: 'answer', citations: [] },
        {
          type: 'tool_step',
          id: 't1',
          tool: 'web_search',
          input: { query: 'q' },
          label: 'q',
          status: 'done',
          startedAt: 1,
          endedAt: 2,
          result: { summary: 'Found 1', sources: [source('https://c.dev/3')] },
        },
        { type: 'text', text: 'done', citations: [] },
      ],
    },
    false
  )
  assert.deepEqual(
    built.sources.map((entry) => entry.index),
    [1, 2, 3],
    'first-seen chronological indexes across server and tool sources'
  )
  assert.deepEqual(
    built.sources.map((entry) => entry.url),
    ['https://a.dev/1', 'https://b.dev/2', 'https://c.dev/3'],
    'block order (not tool-first) drives the registry'
  )
})

test('v2.14 numbering: every pack and tool emits resolvable [citation:N] tokens', () => {
  const webSearch = read('src/services/search/webSearch.ts')
  assert.ok(webSearch.includes('baseIndex = 0'), 'quick pack numbers from a turn base')
  assert.ok(webSearch.includes('Cite a source inline by writing the token [citation:N]'), 'quick pack marker instruction')
  const research = read('src/services/tools/research.ts')
  assert.ok(research.includes('const packRecords = [...hitRecords.values()]'), 'deep pack keeps first-seen (registry) order')
  assert.ok(research.includes('sourceRecords = packRecords.slice'), 'pack numbering follows registry order')
  assert.ok(research.includes('Do NOT write your own'), 'the app owns the Sources collection, not the model')
  const webTool = read('src/services/tools/catalog/web.ts')
  assert.ok(webTool.includes('context.citationBase ?? 0'), 'web_search numbers from the turn base')
  assert.ok(webTool.includes('registered as source [citation:'), 'web_open registers its page number')
  const streamTools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(streamTools.includes('citationBase: citationBaseOf(ctx)'), 'tool context carries the base')
  assert.ok(streamTools.includes('noteTurnSourceUrls(ctx, result.sources.map'), 'tool sources registered in block order')
  const streamResearch = read('src/services/chat/store/stream/research.ts')
  assert.ok(streamResearch.includes('noteTurnSourceUrls(ctx, hits.map((hit) => hit.url))'), 'research pushes register urls')
  assert.ok(streamResearch.includes('const quickSearchBase = citationBaseOf(ctx)'), 'quick pack captures the base before registering')
  const prompts = read('src/services/policy/prompt/compose.ts') + read('src/services/policy/prompt/modules.ts')
  assert.ok(!prompts.includes('type @deepresearch'), 'system prompts never point to the retired @ token')
  assert.ok(prompts.includes('Settings -> General'), 'prompts point to the live toggle')
})

test('v2.14 deep-research pipeline: quick/deep still wired after the UI swap', async () => {
  const { mentions } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
  const deep = mentions.parseTurnMentions('do a deep research on browser engines')
  assert.equal(deep.searchMode, 'deep', 'explicit deep phrase still resolves')
  const quick = mentions.parseTurnMentions('ابحث عن اسعار البيتكوين اليوم')
  assert.equal(quick.searchMode, 'quick', 'explicit Arabic quick request still resolves')
  const token = mentions.parseTurnMentions('@deepresearch quantum computing')
  assert.equal(token.searchMode, 'deep', 'typed @deepresearch text token still resolves')
  assert.equal(token.messageText, 'quantum computing', 'the token is stripped from the visible message')
})
