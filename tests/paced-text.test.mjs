#!/usr/bin/env node
/**
 * Gemo v2.2 — اختبارات آلة الكشف المُوقَّت (paced-text-machine) المنقولة
 * من OpenCode (packages/session-ui/src/message/paced-text-machine.ts).
 *
 * تُختبر الآلة كدوال صرفة عبر منصة unit-build، ثم تُفحص الأسلاك داخل طبقة
 * العرض: مسار كشف واحد للنص المتدفق، ولا أغلفة كلمات، وشيمر OpenCode.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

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

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

const { pacedText: pt, activity: act } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
const {
  createPacedTextState,
  transitionPacedText,
  keepsPaceTimer,
  TEXT_RENDER_IMMEDIATE,
  TEXT_RENDER_PACE_MS,
} = pt

test('v2.2 machine: small deltas show instantly — no typewriter, no artificial delay', () => {
  let state = createPacedTextState('')
  state = transitionPacedText(state, { type: 'sync', text: 'Hello', live: true })
  assert.equal(state.status, 'synced', 'a ≤512-char delta must render in the same frame')
  assert.equal(state.shown, 'Hello')
  state = transitionPacedText(state, { type: 'sync', text: 'Hello, world!', live: true })
  assert.equal(state.status, 'synced')
  assert.equal(state.shown, 'Hello, world!')
})

test('v2.2 machine: no-change events return the same state object (no re-render loops)', () => {
  let state = createPacedTextState('stable')
  const next = transitionPacedText(state, { type: 'sync', text: 'stable', live: true })
  assert.equal(next, state, 'identical synced text returns the same object')
  const staleTick = transitionPacedText(state, { type: 'tick', attempt: 7 })
  assert.equal(staleTick, state, 'a tick for an unknown attempt is ignored')
})

test('v2.2 machine: a large backlog reveals in paced slices, never postponed by steady deltas', () => {
  let state = createPacedTextState('')
  const big = 'word '.repeat(500).trimEnd() + '.'
  state = transitionPacedText(state, { type: 'sync', text: big, live: true })
  assert.equal(state.status, 'pacing', 'backlog > 512 starts paced catch-up')
  // سلوك OpenCode حرفياً: الخطوة تبدأ بما هو معروض، وأول شريحة تظهر مع
  // أول نبضة (12ms — إيقاع الكشف الأدنى v2.24، لا تأخير تمهيدي).
  state = transitionPacedText(state, { type: 'tick', attempt: state.attempt })
  assert.ok(state.shown.length > 0 && state.shown.length < big.length, 'a first slice is revealed on the first tick')
  // دفعة أثناء الخطوة لا تؤجّل الشريحة التالية (نفس attempt).
  const attempt = state.attempt
  state = transitionPacedText(state, { type: 'sync', text: `${big} more`, live: true })
  assert.equal(state.attempt, attempt, 'a delta during a step keeps its attempt')
  assert.equal(state.status, 'pacing')
  // الشرائح لا تقطع الكلمات: تنتهي عند حد كلمة/ترقيم.
  assert.ok(/[\s.,!?;:)\]]$/.test(state.shown), 'slices snap at word/punctuation boundaries')
  // التقدّم عبر النبضات حتى الاكتمال.
  let guard = 0
  while (state.status === 'pacing' && guard < 500) {
    state = transitionPacedText(state, { type: 'tick', attempt: state.attempt })
    guard += 1
  }
  assert.equal(state.status, 'synced', 'ticks catch up to the target')
  assert.equal(state.shown, `${big} more`)
})

test('v2.2 machine: a non-prefix rewrite syncs immediately (no bogus pacing)', () => {
  let state = createPacedTextState('')
  state = transitionPacedText(state, { type: 'sync', text: 'a'.repeat(900), live: true })
  assert.equal(state.status, 'pacing')
  state = transitionPacedText(state, { type: 'sync', text: 'completely different text', live: true })
  assert.equal(state.status, 'synced', 'a non-prefix change is shown at once')
  assert.equal(state.shown, 'completely different text')
})

test('v2.2 machine: settling (live=false) shows the full text at once', () => {
  let state = createPacedTextState('')
  const big = 'x'.repeat(1500)
  state = transitionPacedText(state, { type: 'sync', text: big, live: true })
  assert.equal(state.status, 'pacing')
  state = transitionPacedText(state, { type: 'sync', text: big, live: false })
  assert.equal(state.status, 'synced')
  assert.equal(state.shown, big)
})

test('v2.2 machine: constants match the OpenCode port (v2.24: 2x reveal speed)', () => {
  assert.equal(TEXT_RENDER_IMMEDIATE, 512)
  assert.equal(TEXT_RENDER_PACE_MS, 6, 'update-r6 — reveal interval halved again from 12ms to 6ms (+100% speed)')
})

test('v2.3 machine: a delta during a pace step keeps the scheduled tick (never postponed)', () => {
  let state = createPacedTextState('')
  const big = 'word '.repeat(500).trimEnd() + '.'
  state = transitionPacedText(state, { type: 'sync', text: big, live: true })
  assert.equal(state.status, 'pacing')
  const next = transitionPacedText(state, { type: 'sync', text: `${big} more`, live: true })
  assert.ok(keepsPaceTimer(state, next), 'same attempt → the pending 12ms tick stays valid')
  const ticked = transitionPacedText(next, { type: 'tick', attempt: next.attempt })
  assert.ok(!keepsPaceTimer(next, ticked), 'a new attempt needs its own tick')
  const settled = transitionPacedText(next, { type: 'sync', text: 'short', live: true })
  assert.ok(!keepsPaceTimer(next, settled), 'leaving pacing clears the timer')
  const hook = read('src/components/markdown/usePacedText.ts')
  assert.ok(hook.includes('keepsPaceTimer(previous, next)'), 'the hook keeps the pending tick for the same attempt')
})

test('v2.2 wiring: single reveal path (Markdown) + no per-word spans + OpenCode shimmer', () => {
  const markdown = read('src/components/markdown/Markdown.tsx')
  assert.ok(markdown.includes('usePacedText'), 'markdown re-parses are paced by the machine')
  assert.ok(!markdown.includes('useThrottleMarkdownRender'), 'old time-based throttle deleted')
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(
    !renderer.includes('generateWordClass') && !renderer.includes(".split(' ')"),
    'no per-word span wrapping anywhere in streaming text'
  )
  const shimmer = read('src/components/ui/TextShimmer.tsx')
  assert.ok(shimmer.includes('220'), 'settle cross-fade 220ms (OpenCode machine)')
  assert.ok(shimmer.includes('active'), 'active prop drives run→fading→settled')
  assert.ok(shimmer.includes('RTL_TEXT_RE'), 'Arabic labels keep letter joining')
})

test('v2.2 wiring: composer live status removed — single source in the reply area', () => {
  const input = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(!input.includes('liveRow') && !input.includes('liveStatusTitle'), 'no duplicated status in the composer')
  const replyArea = read('src/components/messages/ReplyArea.tsx')
  assert.ok(replyArea.includes('liveStatus'), 'reply area keeps the live status')
})

test('v2.2 header: a cancelled reply never shows false completion', () => {
  // رد قُطع قبل أول طابع زمني (لا خطوات ذات spans) — الرأس يعرض النتيجة
  // الفعلية (cancelled/failed) لا «completed» (شرط القبول: لا اكتمال لمنقطع).
  const cancelled = act.deriveActivityHeader([], { streaming: false, outcome: 'cancelled' })
  assert.equal(cancelled.phase, 'cancelled', 'empty cancelled reply shows Cancelled')
  const failed = act.deriveActivityHeader([], { streaming: false, outcome: 'failed' })
  assert.equal(failed.phase, 'failed', 'empty failed reply shows Failed')
  const streamingEmpty = act.deriveActivityHeader([], { streaming: true })
  assert.equal(streamingEmpty.phase, 'working', 'live reply with no spans yet stays Working')
  const plainEmpty = act.deriveActivityHeader([], { streaming: false })
  assert.equal(plainEmpty.phase, 'completed', 'genuinely empty done reply stays Completed')
})
