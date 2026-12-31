#!/usr/bin/env node
/**
 * Focused regression tests for live thinking streaming & transcript.rs tree-rail
 * timeline architecture.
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

const { activity } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

test('timeline-stream: merging multiple thinking events never mutates input step.blocks', () => {
  const blockA = { type: 'thinking', thinking: 'first', signature: '', startedAt: 1000, endedAt: 1200 }
  const blockB = { type: 'thinking', thinking: 'second', signature: '', startedAt: 1500, endedAt: 1800 }
  const stepA = { type: 'thinking', key: 'think-a', blocks: [blockA] }
  const stepB = { type: 'thinking', key: 'think-b', blocks: [blockB] }

  const model = activity.deriveActivityTimeline([stepA, stepB], { streaming: false, variant: 'full' })
  assert.equal(stepA.blocks.length, 1, 'original stepA.blocks must stay immutable')
  assert.equal(stepB.blocks.length, 1, 'original stepB.blocks must stay immutable')
  assert.equal(model.items.length, 1, 'merged into one thinking row')
  assert.equal(model.items[0].event?.step?.type, 'thinking')
  assert.equal(model.items[0].event.step.blocks.length, 2, 'derived step contains both blocks')
})

test('timeline-stream: deriveActivityGroupSummary builds transcript.rs summaries and ignores thinking', () => {
  const steps = [
    {
      type: 'thinking',
      key: 'th-1',
      blocks: [{ type: 'thinking', thinking: 'plan', signature: '', startedAt: 100, endedAt: 200 }],
    },
    {
      type: 'tool',
      key: 'cmd-1',
      block: {
        type: 'tool_step',
        id: 'cmd-1',
        tool: 'run_shell',
        input: { command: 'npm test' },
        label: 'npm test',
        status: 'done',
        startedAt: 210,
        endedAt: 400,
      },
    },
    {
      type: 'search',
      key: 's-1',
      kind: 'search',
      queries: ['ai studio theme'],
      results: [],
      status: 'done',
    },
    {
      type: 'open',
      key: 'o-1',
      pages: [{ id: 'p1', url: 'https://example.com', title: 'Example', status: 'done' }],
    },
  ]

  const model = activity.deriveActivityTimeline(steps, { streaming: false, variant: 'full' })
  const summary = activity.deriveActivityGroupSummary(model.items)
  assert.equal(summary, 'ran 1 command · searched 1 time · read 1 page')

  const thinkingOnly = activity.deriveActivityTimeline([steps[0]], { streaming: true, variant: 'full' })
  assert.equal(activity.deriveActivityGroupSummary(thinkingOnly.items), '', 'thinking-only returns empty for header fallback')
})

test('timeline-stream: Reasoning initializes open while streaming and uses 140ms capped viewport', () => {
  const reasoning = read('src/components/messages/timeline/Reasoning.tsx')
  const reasoningCss = read('src/components/messages/timeline/Reasoning.module.css')

  assert.ok(reasoning.includes('useState(streamingNow)'), 'initializes internalOpen from isStreaming on mount')
  assert.ok(reasoning.includes('useRef(streamingNow)'), 'initializes prevStreamingRef from isStreaming on mount')
  assert.ok(reasoning.includes('THOUGHT_MAX_H = 184'), 'caps thought viewport at 184px')
  assert.ok(reasoning.includes('THOUGHT_FADE = 18'), 'applies 18px gradient edge fade')
  assert.ok(reasoning.includes('maskImage: mask'), 'renders edge fade mask')
  assert.ok(reasoningCss.includes('140ms cubic-bezier(0.23, 1, 0.32, 1)'), 'uses crisp 140ms fold timing')
  assert.ok(reasoningCss.includes('body.motion-off'), 'obeys single motion switch')
})

test('timeline-stream: ActivityTimeline renders SVG RowRail for thinking-only turns with no content-visibility deferral', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')

  assert.equal(timeline.includes('isThinkingOnly ? null :'), false, 'RowRail must render on thinking-only turns too')
  assert.equal(timeline.includes('thinkingSingle'), false, 'plain CSS left-border thinking bar removed')
  assert.equal(css.includes('.thinkingSingle'), false, 'plain CSS left-border class removed')
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.equal(cssNoComments.includes('content-visibility: auto'), false, 'no content-visibility deferral on live rows')
  assert.ok(timeline.includes('ACTIVITY_TRUNK_X = 12.5'), 'exact transcript.rs trunk coordinate')
  assert.ok(timeline.includes('TOOL_GROUP_HEADER_HEIGHT = 26'), 'exact header height')
  assert.ok(timeline.includes('TOOL_TREE_ROW_HEIGHT = 32'), 'exact tree row height')
  assert.ok(timeline.includes('y1={first ? -10 : 0}'), 'first row trunk connects straight into header chevron')
  assert.ok(css.includes('--tl-rail-stroke: #d4d4d4'), 'solid light opaque rail stroke')
  assert.ok(css.includes('--tl-rail-stroke: #404040'), 'solid dark opaque rail stroke')
  assert.ok(css.includes(":global([dir='rtl']) .rowRail"), 'RTL mirror for tree rail')
  assert.ok(timeline.includes("t('actThoughtProcess')"), 'thought chip label comes from i18n')
  assert.ok(read('src/i18n/en.ts').includes("actThoughtProcess: 'Thought process'"), 'i18n keeps the transcript.rs label')
  assert.ok(timeline.includes('shownSecs.toFixed(1)'), 'live tabular mono timer on thought chip')
})

test('timeline-stream: stream flushes immediately on first non-empty thinking_delta and text_delta', () => {
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('let flushedFirstThinking = false'), 'tracks first thinking delta independently')
  assert.ok(stream.includes('let flushedFirstText = false'), 'tracks first text delta independently')
  assert.ok(stream.includes('event.delta.thinking.length > 0'), 'flushes on first non-empty thinking delta')
  assert.ok(stream.includes('event.delta.text.length > 0'), 'flushes on first non-empty text delta')
  assert.ok(stream.includes('}, 16)'), '16ms rAF fallback timer keeps live stream responsive')
})
