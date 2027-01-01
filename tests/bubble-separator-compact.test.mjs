#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const loadCompactHelper = async () => {
  const src = read('src/services/chat/autoCompact.ts')
  // Extract just the pure cadence constant + function for isolated unit testing.
  const match = src.match(/export const AUTO_COMPACT_EVERY_ROUNDS[\s\S]*?lastCompactedRounds\) >= AUTO_COMPACT_EVERY_ROUNDS/)
  assert.ok(match, 'AUTO_COMPACT_EVERY_ROUNDS and shouldAutoCompactAtRound exported')
  const { code } = transformSync(match[0], { loader: 'ts', format: 'esm', target: 'node20' })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

test('shouldAutoCompactAtRound triggers cleanly every 10 completed exchanges', async () => {
  const { AUTO_COMPACT_EVERY_ROUNDS, shouldAutoCompactAtRound } = await loadCompactHelper()
  assert.equal(AUTO_COMPACT_EVERY_ROUNDS, 10)
  assert.equal(shouldAutoCompactAtRound(0, 0), false)
  assert.equal(shouldAutoCompactAtRound(9, 0), false)
  assert.equal(shouldAutoCompactAtRound(10, 0), true)
  assert.equal(shouldAutoCompactAtRound(11, 10), false)
  assert.equal(shouldAutoCompactAtRound(19, 10), false)
  assert.equal(shouldAutoCompactAtRound(20, 10), true)
  assert.equal(shouldAutoCompactAtRound(30, 20), true)
})

test('DecorativeSeparator supports dashed, wavy, and zigzag SVG-masked styles with motion-off', () => {
  const comp = read('src/components/base/DecorativeSeparator.tsx')
  assert.ok(comp.includes("'dashed' | 'wavy' | 'zigzag'"), 'exports all 3 requested variants')
  assert.ok(comp.includes('role="separator"'), 'accessible separator role')

  const css = read('src/components/base/DecorativeSeparator.module.css')
  assert.ok(css.includes('.lineDashed') && css.includes('.lineWavy') && css.includes('.lineZigzag'), 'all 3 line styles implemented')
  assert.ok(css.includes('mask-image') && css.includes('-webkit-mask-image'), 'theme-adaptive SVG mask lines')
  assert.ok(css.includes('body.motion-off'), 'respects Settings Reduce Motion switch')
})

test('UserMessage bubble uses modern directional corners and responsive sizing', () => {
  const css = read('src/components/messages/UserMessage.module.css')
  assert.ok(css.includes('border-end-end-radius: 6px'), 'RTL/LTR logical speech corner')
  assert.ok(css.includes('var(--dsw-specific-bubble)'), 'preserves theme bubble token')
  assert.ok(css.includes('max-width: min(78%, 620px)'), 'modern ChatGPT/DeepSeek/Gemini width rhythm')
})

test('MessageList and stream wire wavy compaction (10 exchanges) and dashed memory-saved separators', () => {
  const list = read('src/components/messages/MessageList.tsx')
  assert.ok(list.includes('SessionCompactedSeparator') && list.includes('MemorySavedSeparator'), 'renders both event separators in chat')

  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('shouldAutoCompactAtRound('), 'auto-compact fires after 10 exchanges')
  assert.ok(stream.includes('void extractAndStoreMemories('), 'memory extraction remains fire-and-forget')
  assert.ok(stream.includes('memorySaved:'), 'tags assistant reply when memory is saved')
  assert.ok(stream.includes('compacted:'), 'tags assistant reply when session compacts')
})
