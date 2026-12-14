#!/usr/bin/env node
/**
 * v3.2 — اختبارات الاستهلاك والبث (من الجذور).
 *
 * يغطي:
 * 1) محاسبة الرموز: cacheRead + cacheWrite + output + input، والتفكير جزء من
 *    output فلا يُجمع مرتين. الطلب المكرر برقم واحد لا يُحتسب مرتين.
 * 2) البث الحقيقي: كل دفعة تُخرج حدثاً فوراً (تفكير ونص في كتل منفصلة).
 * 3) Thinking OFF: لا كتلة تفكير إطلاقاً، والنص يصل كما هو.
 * 4) تطبيع usage من المزوّد (cached_tokens + reasoning_tokens).
 * 5) القياس: TTFT للنص المرئي منفصل عن TTFT للتفكير + Tokens/sec.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'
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

const { usageTracker, streamingMetrics, openai } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

/* ------------------------------------------------------------------------- */
/* 1) محاسبة الرموز                                                         */
/* ------------------------------------------------------------------------- */

const base = {
  userId: 'u1',
  provider: 'p',
  model: 'm',
  source: 'provider',
}

test('accounting: total = input + cacheRead + cacheWrite + output', () => {
  const tracker = new usageTracker.TokenUsageTracker()
  const { record } = tracker.record({
    ...base,
    requestId: 'req-1',
    inputTokens: 40,
    cacheReadTokens: 60,
    cacheWriteTokens: 10,
    outputTokens: 20,
    reasoningTokens: 8,
  })
  assert.equal(record.cacheReadTokens, 60)
  assert.equal(record.cacheWriteTokens, 10)
  assert.equal(record.outputTokens, 20)
  assert.equal(record.totalTokens, 40 + 60 + 10 + 20)
})

test('accounting: reasoning is a subset of output, never added again', () => {
  const tracker = new usageTracker.TokenUsageTracker()
  tracker.record({ ...base, requestId: 'req-1', inputTokens: 100, outputTokens: 20, reasoningTokens: 8 })
  const totals = tracker.totals()
  assert.equal(totals.outputTokens, 20)
  assert.equal(totals.reasoningTokens, 8)
  assert.equal(totals.totalTokens, 120, 'reasoning must not be counted twice')
})

test('accounting: reasoning larger than output is clamped to output', () => {
  const tracker = new usageTracker.TokenUsageTracker()
  const { record } = tracker.record({
    ...base,
    requestId: 'req-1',
    inputTokens: 1,
    outputTokens: 5,
    reasoningTokens: 9,
  })
  assert.equal(record.reasoningTokens, 5)
})

test('accounting: repeated requestId counts once; provider figure replaces estimate', () => {
  const tracker = new usageTracker.TokenUsageTracker()
  tracker.record({ ...base, requestId: 'req-1', inputTokens: 10, outputTokens: 1, source: 'estimated' })
  const second = tracker.record({ ...base, requestId: 'req-1', inputTokens: 100, outputTokens: 20 })
  assert.equal(second.recorded, true)
  const third = tracker.record({ ...base, requestId: 'req-1', inputTokens: 999, outputTokens: 99 })
  assert.equal(third.recorded, false, 'same request is never recorded twice')
  const totals = tracker.totals()
  assert.equal(totals.requests, 1)
  assert.equal(totals.inputTokens, 100)
  assert.equal(totals.totalTokens, 120)
})

test('accounting: totals separate users', () => {
  const tracker = new usageTracker.TokenUsageTracker()
  tracker.record({ ...base, userId: 'a', requestId: 'r1', inputTokens: 10, outputTokens: 5 })
  tracker.record({ ...base, userId: 'b', requestId: 'r2', inputTokens: 20, outputTokens: 5 })
  assert.equal(tracker.totals({ userId: 'a' }).totalTokens, 15)
  assert.equal(tracker.totals().requests, 2)
})

/* ------------------------------------------------------------------------- */
/* 2–4) البث الحقيقي عبر streamOpenAIMessage (fetch مزيّف)                  */
/* ------------------------------------------------------------------------- */

const sseFrame = (payload) => `data: ${JSON.stringify(payload)}\n\n`

const mockFetch = (frames, onRequest) => {
  globalThis.fetch = async (_url, init) => {
    onRequest?.(init)
    return new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          for (const frame of frames) {
            controller.enqueue(encoder.encode(frame))
          }
          controller.close()
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    )
  }
}

const context = { id: 'p', baseUrl: 'https://provider.example/v1', apiKey: 'k' }
const body = { model: 'm', messages: [{ role: 'user', content: 'hi' }] }

const collect = async (generator) => {
  const events = []
  for await (const event of generator) {
    events.push(event)
  }
  return events
}

const REASONING_AND_TEXT = [
  sseFrame({ id: 'c1', model: 'm', choices: [{ delta: { reasoning_content: 'thinking…' } }] }),
  sseFrame({ id: 'c1', model: 'm', choices: [{ delta: { content: 'Hi' } }] }),
  sseFrame({ id: 'c1', model: 'm', choices: [{ delta: { content: ' there' } }] }),
  sseFrame({
    id: 'c1',
    model: 'm',
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 60 },
      completion_tokens_details: { reasoning_tokens: 8 },
    },
  }),
  'data: [DONE]\n\n',
]

test('stream: request is sent with stream:true and each delta becomes one event', async () => {
  let sent = null
  mockFetch(REASONING_AND_TEXT, (init) => {
    sent = JSON.parse(init.body)
  })
  const events = await collect(
    openai.streamOpenAIMessage(context, body, new AbortController().signal, { thinking: 'keep' })
  )
  assert.equal(sent.stream, true, 'provider must receive an explicit stream:true')
  const textDeltas = events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
    .map((e) => e.delta.text)
  assert.deepEqual(textDeltas, ['Hi', ' there'], 'each provider delta is forwarded on its own')
  const thinkingDeltas = events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'thinking_delta')
    .map((e) => e.delta.thinking)
  assert.deepEqual(thinkingDeltas, ['thinking…'], 'reasoning is its own stream, not mixed with text')
  const starts = events.filter((e) => e.type === 'content_block_start').map((e) => e.content_block.type)
  assert.deepEqual(starts, ['thinking', 'text'], 'reasoning block and text block are separate')
})

test('stream: thinking OFF drops reasoning but still streams visible text', async () => {
  let reasoningHeader = null
  mockFetch(REASONING_AND_TEXT, (init) => {
    reasoningHeader = init.headers['x-gemo-reasoning']
  })
  const events = await collect(
    openai.streamOpenAIMessage(context, body, new AbortController().signal, { thinking: 'block' })
  )
  assert.equal(reasoningHeader, 'off', 'proxy is asked to drop reasoning frames at the edge')
  const kinds = events.filter((e) => e.type === 'content_block_start').map((e) => e.content_block.type)
  assert.deepEqual(kinds, ['text'], 'no thinking block at all')
  const text = events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
    .map((e) => e.delta.text)
    .join('')
  assert.equal(text, 'Hi there')
})

test('stream: provider usage maps cacheRead/output/reasoning without double counting', async () => {
  mockFetch(REASONING_AND_TEXT)
  const events = await collect(
    openai.streamOpenAIMessage(context, body, new AbortController().signal, { thinking: 'keep' })
  )
  const usage = events.find((e) => e.type === 'message_delta').usage
  assert.equal(usage.input_tokens, 40, 'fresh prompt tokens exclude the cache read')
  assert.equal(usage.cache_read_input_tokens, 60)
  assert.equal(usage.cache_creation_input_tokens, 0)
  assert.equal(usage.output_tokens, 20)
  assert.equal(usage.reasoning_tokens, 8)
})

/* ------------------------------------------------------------------------- */
/* 5) القياس: TTFT مرئي / TTFT تفكير / Tokens/sec                            */
/* ------------------------------------------------------------------------- */

test('metrics: visible TTFT is measured separately from reasoning TTFT', () => {
  const tracker = new streamingMetrics.StreamingTracker({
    requestId: 'r1',
    sessionId: 's1',
    providerId: 'p',
    modelId: 'm',
  })
  tracker.start(1_000)
  tracker.noteReasoningToken(1_400)
  tracker.noteVisibleToken(1_900)
  const metrics = tracker.finish('done', {
    at: 3_400,
    finalUsage: { inputTokens: 10, outputTokens: 20, reasoningTokens: 8 },
  })
  assert.equal(metrics.ttftReasoningMs, 400)
  assert.equal(metrics.ttftVisibleMs, 900)
  assert.equal(metrics.ttftMs, 400, 'generic TTFT still points at the first content event')
  assert.equal(metrics.generationMs, 2_000)
  assert.equal(metrics.tokensPerSecond, 10, '20 tokens over 2.0s')
  assert.equal(metrics.outputTokens, 20)
})

test('metrics: health report exposes visible TTFT and tokens/sec', () => {
  streamingMetrics.resetStreamingMetricsWindow()
  const tracker = new streamingMetrics.StreamingTracker({
    requestId: 'r2',
    sessionId: 's2',
    providerId: 'p',
    modelId: 'm',
  })
  tracker.start(0)
  tracker.noteVisibleToken(500)
  const metrics = tracker.finish('done', {
    at: 1_500,
    finalUsage: { inputTokens: 1, outputTokens: 10 },
  })
  streamingMetrics.recordStreamMetrics(metrics)
  const health = streamingMetrics.streamHealth()
  assert.equal(health.samples, 1)
  assert.equal(health.avgVisibleTtftMs, 500)
  assert.equal(health.avgTokensPerSec, 10)
})
