#!/usr/bin/env node
/**
 * v2.24 — question-card precision on every device, +100% output speed,
 * output quality pass and cache-system upgrades.
 *
 *  1. Card sizing root cause: `.card` was content-box, so width 100% + 24px
 *     padding + 2px border overflowed the dock by 26px on every screen (the
 *     right-edge bulge in the screenshot). Now border-box, logical padding,
 *     and a mobile/iOS pass (16px input = no Safari focus zoom).
 *  2. Speed: paced reveal tick 24ms → 12ms (2× catch-up), browser speech
 *     rate 1 → 2 (+100%).
 *  3. Output quality: prose normalization (CRLF, NBSP, invisible chars,
 *     excess blank lines) that never touches code fences, plus
 *     `text-wrap: pretty` on paragraphs and list items.
 *  4. Cache system: bounded LRU caches with real refresh-on-hit across
 *     images, highlight, cards, search, auto-compact, sessions and the PWA
 *     runtime cache.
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
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { pacedText: pt, policy } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

test('v2.24 card precision: border-box kills the 26px right overflow; logical padding; mobile/iOS pass', () => {
  const css = read('src/components/messages/InteractiveCards.module.css')
  const cardBlock = css.slice(css.indexOf('.card {'), css.indexOf('.cardDocked {'))
  assert.ok(cardBlock.includes('box-sizing: border-box'), 'the card includes its padding in 100% — no 26px overflow')
  assert.ok(cardBlock.includes('min-width: 0'), 'the card can never force the dock wider')
  assert.ok(css.includes('padding-inline: 10px 4px'), 'header padding follows the interface direction (RTL safe)')
  assert.ok(css.includes('margin-inline-end: -4px'), 'close X pulls toward the inline end (RTL safe)')
  assert.ok(css.includes('@media not all and (min-width: 768px)'), 'mobile media query exists')
  assert.ok(css.includes('min-height: 42px'), 'mobile rows stay a comfortable touch target')
  const mobile = css.slice(css.indexOf('@media not all and (min-width: 768px)'))
  assert.ok(mobile.includes('font-size: 16px'), 'mobile free-text input is 16px so iOS Safari never zooms on focus')
  const dock = read('src/components/messages/QuestionDock.module.css')
  assert.ok(dock.includes('min-width: 0'), 'the dock child cannot expand the row horizontally')
  const inputCss = read('src/components/chatInput/ChatInput.module.css')
  const narrow = inputCss.slice(inputCss.indexOf('@media not all and (min-width: 381px)'))
  assert.ok(narrow.includes('font-size: 16px'), 'narrow-phone composer text stays 16px (no iOS auto zoom)')
})

test('v2.24 speed: reveal tick halved to 12ms and speech rate doubled to 2', () => {
  assert.equal(pt.TEXT_RENDER_PACE_MS, 6, 'paced reveal interval 12ms → 6ms (update-r6: 2x faster again)')
  assert.equal(pt.TEXT_RENDER_IMMEDIATE, 512, 'small deltas stay instant')
  const speech = read('src/services/speech/browserSpeech.ts')
  assert.ok(speech.includes('utterance.rate = 2'), 'speech output speed is doubled (rate 1 → 2)')
})

test('v2.24 output quality: reply prose is normalized, code fences are untouched', () => {
  const raw = 'سطر أول\u00A0\u00A0مع مسافة غير كاسرة\r\n\u200Bسطر ثانٍ\uFEFF\r\n\r\n\r\n\r\nفقرة\r\n\r\n```js\r\nconst x = 1\r\n\r\n\r\n\r\nconst y = 2\r\n```\r\n'
  const out = policy.normalizeReplyText(raw)
  assert.equal(out.includes('\r'), false, 'CRLF is normalized to LF')
  assert.equal(out.includes('\u00A0'), false, 'non-breaking spaces become normal spaces')
  assert.equal(out.includes('\u200B') || out.includes('\uFEFF'), false, 'invisible characters are removed')
  assert.ok(out.includes('سطر أول  مع مسافة غير كاسرة'), 'normalized spacing is still readable')
  assert.ok(!/\n{3,}/.test(out), 'runs of 3+ blank lines collapse to one blank line')
  const screened = policy.screenReplyText('Based on my stored information, you like dark mode.\r\n\r\n\r\n\r\nDone.')
  assert.equal(screened.text, 'you like dark mode.\n\nDone.', 'normalization runs inside the reply screen without hiding leak removal')
  const fenced = policy.screenReplyText('```txt\nBased on my stored information\n```')
  assert.ok(fenced.text.includes('Based on my stored information'), 'code fences pass through the screen untouched')

  const markdown = read('src/components/markdown/markdown.css')
  assert.ok(markdown.includes('text-wrap: pretty'), 'paragraphs and list items avoid orphan last lines')
})

test('v2.24 cache system: bounded LRU refresh-on-hit across all in-app caches', () => {
  const images = read('src/services/chat/openaiRequest.ts')
  assert.ok(images.includes('const DATA_URL_CACHE_MAX = 32'), 'image data-URL cache cap raised 16 → 32')
  assert.ok(images.includes('while (dataUrlCache.size > DATA_URL_CACHE_MAX)'), 'eviction drains the cache down to the cap')

  const highlight = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(highlight.includes('const HIGHLIGHT_CACHE_MAX = 64'), 'Prism highlight results are cached with a 64-entry cap')
  assert.ok(highlight.includes('highlightCache.delete(key)') && highlight.includes('highlightCache.set(key, cached)'), 'highlight hits refresh LRU order')
  assert.ok(highlight.includes('cachedHighlight(displayCode, highlightLanguage'), 'the code block uses the shared highlight cache')

  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(renderer.includes('const INTERACTIVE_SPEC_CACHE_MAX = 128'), 'card spec cache is capped at 128')
  assert.ok(renderer.includes('interactiveSpecCache.delete(raw)'), 'card spec hits refresh LRU order')

  const search = read('src/services/search/webSearch.ts')
  assert.ok(search.includes('const SEARCH_CACHE_TTL_MS = 180_000'), 'search cache TTL raised 90s → 180s')
  assert.ok(search.includes('const SEARCH_CACHE_MAX_ENTRIES = 80'), 'search cache cap raised 40 → 80')
  assert.ok(search.includes('searchCache.delete(key)'), 'search hits refresh LRU order')

  const compact = read('src/services/chat/autoCompact.ts')
  assert.ok(compact.includes('while (inMemorySummaries.size > 100)'), 'summary cache capped at 100 with loop eviction')
  assert.ok(compact.includes('inMemorySummaries.delete(key)'), 'summary hits refresh LRU order')

  const core = read('src/services/chat/store/core.ts')
  assert.ok(core.includes('const SESSION_CACHE_LIMIT = 12'), 'in-memory session cache limit raised 8 → 12 (update-r6)')

  const sw = read('src/sw.ts')
  assert.ok(sw.includes('const RUNTIME_CACHE_MAX_ENTRIES = 200'), 'PWA runtime cache cap raised 120 → 200')
  assert.ok(sw.includes('Promise.all(keys.slice(0, overflow).map((request) => cache.delete(request)))'), 'runtime cache trim deletes in parallel')
})
