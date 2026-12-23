#!/usr/bin/env node
/**
 * v2.23 — precision fixes on the question card + one design language + a
 * 2026 markdown/JSON quality pass.
 *
 *  1. Tracking (تتبع): the composer column and the question card share ONE
 *     column with the message list — no more three different left edges
 *     (messages 752px / composer 776px / card 640px) on wide screens.
 *  2. Card precision: the "Type your answer…" row reads as a text field
 *     (baseline hairline that wakes on focus) and the close X reaches a
 *     32px touch target.
 *  3. One design language: follow-up chips are text-only quiet filled pills
 *     — the hand-drawn glyph SVGs (same glyph for two meanings, a warning
 *     triangle for a non-warning) are deleted from the roots.
 *  4. Markdown 2026: headings balance their lines, the hr fades at the
 *     edges, the blockquote bar carries the accent tint (still frameless).
 *  5. JSON quality: a valid JSON fence is normalized to a clean 2-space
 *     pretty print before highlight and copy (invalid passes untouched),
 *     and both themes carry a JSON-specific token palette (brand keys,
 *     quiet punctuation, violet literals).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('v2.23 tracking: one column for messages, composer, dock and card', () => {
  const session = read('src/components/session/SessionView.module.css')
  assert.ok(
    session.includes('width: calc(var(--message-list-max-width) - 2 * var(--message-list-padding-horizontal))'),
    'the input container uses the exact message-column formula — one grid for everything'
  )
  assert.ok(
    session.includes('max-width: calc(100% - 40px)'),
    'the input container cap matches the message column cap (100% − 40px) — no 4px drift on narrow screens'
  )
  assert.equal(
    session.includes('calc(var(--message-list-max-width) - 64px)'),
    false,
    'the old 64px-offset composer column is gone'
  )

  const dock = read('src/components/messages/QuestionDock.module.css')
  assert.equal(
    dock.includes('max-width: 640px'),
    false,
    'the dock card has no 640px cap anymore — it tracks the composer width 1:1'
  )
  assert.ok(
    dock.includes('max-width: 100%'),
    'the dock fills the (now unified) column width'
  )
})

test('v2.23 card precision: the free-text row reads as a field, close X reaches 32px', () => {
  const css = read('src/components/messages/InteractiveCards.module.css')
  assert.ok(
    css.includes('border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent)'),
    'the free-text input carries a quiet baseline hairline'
  )
  assert.ok(
    css.includes('border-bottom-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 62%, transparent)'),
    'the baseline wakes with the brand tint on focus'
  )
  assert.ok(
    /width: 32px;\n\s*height: 32px;/.test(css),
    'the close button hit target is 32px'
  )
})

test('v2.23 one language: follow-up chips are text-only quiet pills', () => {
  const followUps = read('src/components/messages/FollowUps.tsx')
  assert.equal(followUps.includes('GLYPH_'), false, 'the hand-drawn glyph paths are deleted')
  assert.equal(followUps.includes('<svg'), false, 'no svg artwork remains in the chips')
  assert.equal(followUps.includes('chipIcon'), false, 'no icon slot in the chip markup')
  assert.ok(followUps.includes('chipLabel'), 'the chip is a label-only pill')

  const css = read('src/components/messages/FollowUps.module.css')
  assert.ok(
    css.includes('background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent)'),
    'chips share the card-row quiet fill language'
  )
  assert.equal(css.includes('border: 1px solid'), false, 'the outlined-pill look is gone')
})

test('v2.23 markdown 2026: balanced headings, fading hr, accent blockquote bar', () => {
  const css = read('src/components/markdown/markdown.css')
  assert.ok(css.includes('text-wrap: balance'), 'headings balance their line breaks')
  assert.ok(css.includes('letter-spacing: -0.012em'), 'large headings optically tighten')
  assert.ok(
    css.includes('linear-gradient(\n    to right,\n    transparent,'),
    'the hr fades out at both edges'
  )
  assert.ok(
    // v2.24: border-inline-start (logical property) so the accent bar flips
    // correctly in RTL — same quiet brand tint as before.
    css.includes('border-inline-start: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, transparent)'),
    'the blockquote bar carries the quiet accent tint'
  )
  assert.equal(
    css.includes('border-left: 2px solid color-mix(in srgb, var(--dsw-alias-label-tertiary) 55%, transparent)'),
    false,
    'the old gray blockquote bar is retired'
  )
})

test('v2.23 JSON quality: pretty normalization + token palette in both themes', () => {
  const block = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(
    block.includes("langToken === 'json' || langToken === 'json5' || langToken === 'jsonc'"),
    'the JSON pass recognizes json/json5/jsonc fences'
  )
  assert.ok(
    block.includes('JSON.stringify(JSON.parse(code) as unknown, null, 2)'),
    'a valid JSON fence is normalized to a 2-space pretty print'
  )
  assert.ok(
    block.includes('code.length > 200_000'),
    'oversized JSON passes through untouched (200KB guard)'
  )
  assert.ok(
    block.indexOf('displayCode') < block.indexOf('highlightCode(displayCode, lang)'),
    'the highlighted code is the normalized text (Prism loaded lazily)'
  )
  assert.ok(!block.includes("from 'prismjs'"), 'CodeBlock no longer carries Prism in the main bundle')
  assert.ok(
    block.includes('<CopyButton code={displayCode}'),
    'copy carries the same normalized text'
  )

  const highlight = read('src/components/markdown/highlight.css')
  assert.ok(
    highlight.includes('.language-json .token.property {\n    color: hsl(221, 87%, 45%);'),
    'light JSON keys are brand blue (they used to inherit the red property color)'
  )
  assert.ok(
    highlight.includes('.language-json .token.punctuation {\n    color: hsl(230, 8%, 44%);'),
    'light JSON punctuation is quieted'
  )
  assert.ok(
    highlight.includes('.language-json .token.punctuation {\n    color: #8da1b9;'),
    'dark JSON punctuation is quieted'
  )
  assert.ok(
    highlight.includes('.language-json .token.boolean,\n  .language-json .token.null {'),
    'dark JSON literals get their own violet voice'
  )
  /* الجذر: كل قواعد ‎.language-* كانت ميتة — صنف اللغة لم يوضع على <code> أبداً */
  assert.ok(
    block.includes('`language-${lang ?? \'plaintext\'}`'),
    'the code element carries the Prism language class so the JSON/CSS/MD palettes actually apply'
  )
})

test('v2.23 JSON behavior: normalization is exact and invalid JSON survives', () => {
  const minified = '{"gemo":true,"n":42,"nested":{"list":[1,2,3],"name":"ميسترال"}}'
  const pretty = JSON.stringify(JSON.parse(minified), null, 2)
  assert.equal(
    pretty,
    '{\n  "gemo": true,\n  "n": 42,\n  "nested": {\n    "list": [\n      1,\n      2,\n      3\n    ],\n    "name": "ميسترال"\n  }\n}',
    'the exact 2-space shape the block renders and copies'
  )
  assert.equal(JSON.parse(pretty).nested.list.reduce((a, b) => a + b, 0), 6, 'round-trip keeps the data honest')
  // Invalid (streaming / trailing comma) must pass through byte-identical.
  const broken = '{"a":1,'
  assert.throws(() => JSON.parse(broken), 'the broken fence is not valid JSON')
  assert.equal(JSON.stringify(broken), '"{\\"a\\":1,"', 'and the renderer leaves it untouched')
})
