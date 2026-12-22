#!/usr/bin/env node
/**
 * Runtime behaviour tests for streaming, thinking + tools, cancellation and
 * timeout alignment.
 *
 * Every stream here travels over a real local HTTP server (Node fetch +
 * sockets) through the real OpenAI-compatible adapter, the real engine turn
 * loop, the real event mapper, the real reply reducer, the real view and the
 * real activity model. No adapter or fetch is replaced by a fake.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { performance } from 'node:perf_hooks'

import { loadEngine, loadMapper } from './engine-build.mjs'
import { loadUnit } from './unit-build.mjs'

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

const engine = await loadEngine()
const { createEngineEventMapper } = await loadMapper()
const { buildAndGet } = await import('../scripts/unit-build.mjs')
const { reply: replyModule, view, activity, pacedText, streamPhases } = await buildAndGet()
const limits = await loadUnit('worker/src/limits')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const startServer = async (handler) => {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/v1`,
    port,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => resolve(raw))
  })

const sse = (res) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  return {
    delta: (delta, finish = null, extra = {}) => {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
    },
    done: () => {
      res.write('data: [DONE]\n\n')
      res.end()
    },
  }
}

const newReply = () => ({
  id: 'reply-1',
  role: 'assistant',
  createdAt: 0,
  model: 'test-model',
  thinking: true,
  prefix: true,
  status: 'pending',
  blocks: [],
})

const fold = (mapped, status = 'done') => {
  let reply = newReply()
  const indexes = new Map()
  let now = 1
  for (const event of mapped) {
    now += 1
    reply = replyModule.applyEvent(reply, event, now, indexes)
  }
  return replyModule.settleReply(reply, status, now + 1)
}

const waitFor = async (predicate, timeoutMs, label) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await sleep(10)
  }
  throw new Error(`${label} did not happen within ${timeoutMs}ms`)
}

/* -------------------------------------------------------------------------- */
/* 1. Streaming runtime: progressive tokens, no accumulation, no loss/dupes    */
/* -------------------------------------------------------------------------- */

test('runtime stream: real HTTP SSE small tokens show progressively, no loss or duplication', async () => {
  const tokens = Array.from({ length: 36 }, (_, i) => `t${i} `)
  const expected = tokens.join('')
  const server = await startServer(async (req, res) => {
    await readBody(req)
    const out = sse(res)
    out.delta({ role: 'assistant' })
    for (const token of tokens) {
      out.delta({ content: token })
      await sleep(10)
    }
    out.delta({}, 'stop')
    out.done()
  })
  try {
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    const mapper = createEngineEventMapper({ model: 'test-model' })
    const started = performance.now()
    const arrivals = []
    const replyLengths = []
    let streamed = ''
    let reply = newReply()
    const indexes = new Map()

    for await (const event of engine.runChat({
      requestId: 'runtime-small',
      adapter,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      signal: new AbortController().signal,
    })) {
      for (const mapped of mapper.map(event)) {
        if (mapped.type === 'content_block_delta' && mapped.delta.type === 'text_delta') {
          streamed += mapped.delta.text
          arrivals.push({ length: streamed.length, at: performance.now() - started })
        }
        reply = replyModule.applyEvent(reply, mapped, Math.round(performance.now()), indexes)
        if (reply.status === 'streaming') {
          const text = reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
          if (text) replyLengths.push(text)
        }
      }
    }

    assert.equal(streamed, expected, 'every token arrived exactly once, in order')
    assert.equal(arrivals.length, tokens.length, 'one adapter delta per provider token')
    assert.ok(new Set(arrivals.map((entry) => entry.length)).size >= 30, 'text length grew progressively')
    assert.ok(arrivals[0].at < 500, `first token arrived early (${Math.round(arrivals[0].at)}ms)`)
    assert.ok(
      arrivals.at(-1).at - arrivals[0].at > 200,
      'tokens were spread over time instead of one final dump',
    )
    assert.ok(
      new Set(replyLengths).size >= 20,
      'the reply text was visible in many intermediate states while streaming',
    )
    assert.equal(
      replyLengths.at(-1),
      expected,
      'the reply never accumulated the whole text only at the end',
    )
    const settled = replyModule.settleReply(reply, 'done', Number.MAX_SAFE_INTEGER)
    assert.equal(replyModule.getReplyText(settled), expected, 'settled reply keeps the exact text')
    assert.equal(settled.status, 'done')
  } finally {
    await server.close()
  }
})

test('runtime stream: a large burst followed by fast continuous tokens keeps growing progressively', async () => {
  const burst = 'B'.repeat(2400)
  const fast = Array.from({ length: 80 }, (_, i) => `f${i} `)
  const tokens = ['start ', burst, ...fast]
  const expected = tokens.join('')
  const server = await startServer(async (req, res) => {
    await readBody(req)
    const out = sse(res)
    out.delta({ role: 'assistant' })
    out.delta({ content: tokens[0] })
    await sleep(15)
    out.delta({ content: burst })
    for (const token of fast) {
      out.delta({ content: token })
      await sleep(3)
    }
    out.delta({}, 'stop')
    out.done()
  })
  try {
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    let streamed = ''
    const arrivals = []
    const started = performance.now()
    for await (const event of adapter.stream({
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      signal: new AbortController().signal,
    })) {
      if (event.type === 'text.delta') {
        streamed += event.text
        arrivals.push({ length: streamed.length, at: performance.now() - started })
      }
    }
    assert.equal(streamed, expected, 'burst + fast tokens are lossless and duplicate-free')
    assert.ok(arrivals.length >= 80, 'each fast token reached the consumer')
    const afterBurst = arrivals.filter((entry) => entry.length > 2400)
    assert.ok(new Set(afterBurst.map((entry) => entry.length)).size >= 60, 'text kept growing after the burst')
    assert.ok(
      arrivals.at(-1).at - arrivals[1].at > 100,
      'the fast stream lasted over time and was not delivered as one dump',
    )
  } finally {
    await server.close()
  }
})

test('runtime paced reveal: continuous fast deltas keep the pace tick and reveal during the stream', () => {
  const {
    createPacedTextState,
    transitionPacedText,
    keepsPaceTimer,
    TEXT_RENDER_PACE_MS,
  } = pacedText
  let now = 0
  let state = createPacedTextState('')
  let timerAt = null
  let timerAttempt = null
  const revealLog = []

  const clearTimer = () => {
    timerAt = null
    timerAttempt = null
  }
  const sync = (text, live = true) => {
    const previous = state
    const next = transitionPacedText(previous, { type: 'sync', text, live })
    if (next === previous) return
    state = next
    if (next.status !== 'pacing') {
      if (!live) clearTimer()
      return
    }
    // Same rule as usePacedText: a pending tick for the same attempt stays.
    if (timerAt !== null && keepsPaceTimer(previous, next)) return
    clearTimer()
    timerAt = now + TEXT_RENDER_PACE_MS
    timerAttempt = next.attempt
  }
  const advanceTo = (target) => {
    while (timerAt !== null && timerAt <= target) {
      now = timerAt
      const attempt = timerAttempt
      timerAt = null
      timerAttempt = null
      const next = transitionPacedText(state, { type: 'tick', attempt })
      state = next
      revealLog.push({ at: now, shown: next.status === 'disposed' ? '' : next.shown.length })
      if (next.status === 'pacing') {
        timerAt = now + TEXT_RENDER_PACE_MS
        timerAttempt = next.attempt
      }
    }
    now = target
  }

  /* update-r6: 4800 حرفاً — عدد الشرائح مريح فوق العتبة عند أي إيقاع (6ms)
   * (2400 كانت على الحد تماماً مع الإيقاع الأسرع: 9.x شرائح). */
  const burst = 'B'.repeat(4800)
  let text = 'start ' + burst
  let streamEndAt = 0
  sync(text)
  // 80 tokens every 5ms — faster than the pace tick.
  for (let i = 0; i < 80; i += 1) {
    advanceTo(now + 5)
    text += `f${i} `
    sync(text)
  }
  streamEndAt = now
  const during = revealLog.filter((entry) => entry.at <= streamEndAt)
  const shownDuring = during.map((entry) => entry.shown)
  assert.ok(during.length >= 10, `paced slices advanced during the stream (${during.length} ticks)`)
  assert.ok(new Set(shownDuring).size >= 5, 'displayed text grew in multiple slices before the stream ended')
  assert.ok(shownDuring.every((len) => len < text.length), 'no slice consumed the whole backlog at once')
  // Settling shows the full text immediately, with every character preserved.
  sync(text, false)
  assert.equal(state.status, 'synced')
  assert.equal(state.shown, text)
})

/* -------------------------------------------------------------------------- */
/* 2. Thinking + tool execution full cycle                                    */
/* -------------------------------------------------------------------------- */

test('runtime thinking+tool cycle: thought → tool call → execution → result → final answer', async () => {
  const bodies = []
  const server = await startServer(async (req, res) => {
    const raw = await readBody(req)
    bodies.push(JSON.parse(raw))
    const out = sse(res)
    if (bodies.length === 1) {
      out.delta({ role: 'assistant' })
      out.delta({ reasoning_content: 'plan ' })
      await sleep(5)
      out.delta({ reasoning_content: 'tool' })
      out.delta({ content: 'Checking. ' })
      out.delta({
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } },
        ],
      })
      out.delta({}, 'tool_calls')
      out.done()
      return
    }
    out.delta({ reasoning_content: 'verify ' })
    out.delta({ content: 'Final answer.' })
    out.delta({}, 'stop')
    out.done()
  })

  try {
    const toolRuns = []
    const registry = new engine.ToolRegistry()
    registry.register({
      id: 'gemo:lookup',
      name: 'lookup',
      description: 'lookup',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      permissions: [],
      timeoutMs: 1_000,
      parallelSafe: false,
      execute: async (input) => {
        toolRuns.push(input)
        await sleep(15)
        return `result:${input.q}`
      },
    })
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    const mapper = createEngineEventMapper({ model: 'test-model' })
    const protocol = []
    const mapped = []
    let reply = newReply()
    const indexes = new Map()
    let now = 1
    let sawActiveThinking = false
    let sawClosedThinking = false
    let sawStreamingToolRound = false

    for await (const event of engine.runChat({
      requestId: 'runtime-tool-cycle',
      adapter,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }],
      registry,
      granted: new Set(),
      signal: new AbortController().signal,
    })) {
      protocol.push(event)
      if (event.type === 'tool.execution.started') sawStreamingToolRound = true
      for (const messageEvent of mapper.map(event)) {
        mapped.push(messageEvent)
        now += 1
        reply = replyModule.applyEvent(reply, messageEvent, now, indexes)
        const thinkingBlock = reply.blocks.find((block) => block.type === 'thinking')
        if (thinkingBlock && thinkingBlock.startedAt !== undefined && thinkingBlock.endedAt === undefined) {
          sawActiveThinking = true
        }
        if (thinkingBlock?.endedAt !== undefined) sawClosedThinking = true
      }
    }

    assert.deepEqual(engine.validateStream(protocol), { ok: true }, 'one valid protocol stream')
    const types = protocol.map((event) => event.type)
    const ordered = [
      'request.accepted',
      'stream.started',
      'message.started',
      'reasoning.delta',
      'text.delta',
      'tool_call.started',
      'tool_call.completed',
      'tool.execution.started',
      'tool.execution.completed',
      'message.completed',
      'stream.completed',
    ]
    let cursor = -1
    for (const type of ordered) {
      const found = types.indexOf(type, cursor + 1)
      assert.ok(found > cursor, `${type} appears after the previous phase (types: ${types.join(',')})`)
      cursor = found
    }
    assert.equal(types.filter((type) => type === 'message.started').length, 2, 'two model rounds')
    assert.equal(types.filter((type) => type === 'stream.completed').length, 1)
    assert.equal(types.at(-1), 'stream.completed', 'nothing follows the terminal event')
    assert.equal(types.filter((type) => type === 'reasoning.delta').length, 3, 'all reasoning deltas delivered')
    assert.deepEqual(toolRuns, [{ q: 'x' }], 'the tool executed exactly once with the model arguments')
    assert.ok(sawActiveThinking, 'thinking started and stayed active while streaming')
    assert.ok(sawClosedThinking, 'thinking closed when the phase moved on')
    assert.ok(sawStreamingToolRound, 'the tool round emitted its execution phase')

    assert.equal(bodies.length, 2, 'two provider requests: tool call round + final round')
    const assistant = bodies[1].messages.find((message) => message.role === 'assistant')
    assert.equal(assistant.reasoning_content, 'plan tool', 'reasoning is replayed on the tool round')
    assert.equal(assistant.tool_calls?.[0]?.id, 'call_1')
    const toolMessage = bodies[1].messages.find((message) => message.role === 'tool')
    assert.equal(toolMessage.tool_call_id, 'call_1')
    assert.equal(toolMessage.content, 'result:x', 'the tool result goes back to the model')

    const settled = replyModule.settleReply(reply, 'done', now + 1)
    assert.equal(settled.status, 'done')
    assert.equal(replyModule.getReplyText(settled), 'Checking. Final answer.')
    const thinkingBlocks = settled.blocks.filter((block) => block.type === 'thinking')
    assert.equal(thinkingBlocks.length, 2, 'both thinking phases are kept')
    for (const block of thinkingBlocks) {
      assert.ok(block.endedAt !== undefined && block.endedAt >= block.startedAt, 'every thinking block has real timing')
    }
    const built = view.buildReplyView(settled, false)
    const thinkingSteps = built.steps.filter((step) => step.type === 'thinking')
    assert.equal(thinkingSteps.length, 1, 'thinking phases merge into one visible row, not duplicates')
    assert.equal(thinkingSteps[0].blocks.length, 2)
    assert.equal(built.answer?.text, 'Checking. Final answer.')
    const timeline = activity.deriveActivityTimeline(built.steps, { streaming: false, variant: 'chat' })
    assert.equal(
      timeline.items.filter((item) => item.operation === 'thinking').length,
      1,
      'one thinking item in the activity model',
    )
  } finally {
    await server.close()
  }
})

/* -------------------------------------------------------------------------- */
/* 3. Cancellation during stream and during tool execution                   */
/* -------------------------------------------------------------------------- */

test('runtime cancel during stream: partial text kept, upstream closed, no completion', async () => {
  let upstreamClosed = false
  let closedAt = null
  const server = await startServer(async (req, res) => {
    await readBody(req)
    const out = sse(res)
    res.on('close', () => {
      upstreamClosed = true
      closedAt = performance.now()
    })
    out.delta({ role: 'assistant' })
    for (let i = 0; i < 60; i += 1) {
      if (res.destroyed) return
      out.delta({ content: `c${i} ` })
      await sleep(12)
    }
    out.delta({}, 'stop')
    out.done()
  })

  try {
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    const mapper = createEngineEventMapper({ model: 'test-model' })
    const controller = new AbortController()
    const mapped = []
    const protocol = []
    let text = ''
    let abortedAt = 0
    for await (const event of engine.runChat({
      requestId: 'runtime-cancel-stream',
      adapter,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      signal: controller.signal,
    })) {
      protocol.push(event)
      for (const messageEvent of mapper.map(event)) {
        mapped.push(messageEvent)
        if (messageEvent.type === 'content_block_delta' && messageEvent.delta.type === 'text_delta') {
          text += messageEvent.delta.text
          if (text.split(' ').filter(Boolean).length >= 3 && !abortedAt) {
            abortedAt = performance.now()
            controller.abort()
          }
        }
      }
    }
    assert.ok(protocol.some((event) => event.type === 'stream.cancelled'), 'ends as cancelled')
    assert.equal(protocol.some((event) => event.type === 'stream.completed'), false, 'never claims completion')
    assert.ok(text.length > 0, 'partial text arrived before cancellation')
    assert.ok(text.length < 60 * 4, 'the stream stopped early')
    await waitFor(() => upstreamClosed, 1_500, 'upstream close after cancel')
    assert.ok(closedAt !== null && closedAt - abortedAt < 1_500, 'upstream closed promptly after the abort')
    const settled = fold(mapped, 'stopped')
    assert.equal(settled.status, 'stopped')
    assert.equal(replyModule.getReplyText(settled), text, 'partial text is preserved exactly once')
  } finally {
    await server.close()
  }
})

test('runtime cancel during tool execution: the tool is aborted, no completion, no second round', async () => {
  let requests = 0
  const server = await startServer(async (req, res) => {
    requests += 1
    await readBody(req)
    const out = sse(res)
    out.delta({ role: 'assistant' })
    out.delta({
      tool_calls: [
        { index: 0, id: 'call_slow', type: 'function', function: { name: 'slow', arguments: '{}' } },
      ],
    })
    out.delta({}, 'tool_calls')
    out.done()
  })

  try {
    const controller = new AbortController()
    let toolSignal = null
    let toolAborted = false
    let startedTool = false
    const registry = new engine.ToolRegistry()
    registry.register({
      id: 'gemo:slow',
      name: 'slow',
      description: 'slow',
      inputSchema: { type: 'object', properties: {} },
      permissions: [],
      timeoutMs: 5_000,
      parallelSafe: false,
      execute: async (_input, context) => {
        startedTool = true
        toolSignal = context.signal
        return new Promise((resolve) => {
          const onAbort = () => {
            toolAborted = true
            resolve('cancelled')
          }
          if (context.signal.aborted) onAbort()
          else context.signal.addEventListener('abort', onAbort, { once: true })
          setTimeout(() => controller.abort(), 30)
        })
      },
    })
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    const protocol = []
    const started = performance.now()
    for await (const event of engine.runChat({
      requestId: 'runtime-cancel-tool',
      adapter,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: 'slow', description: 'slow', parameters: { type: 'object', properties: {} } }],
      registry,
      granted: new Set(),
      signal: controller.signal,
    })) {
      protocol.push(event)
    }
    const elapsed = performance.now() - started
    assert.ok(startedTool, 'the tool was actually invoked')
    assert.equal(toolAborted, true, 'the tool received the abort signal')
    assert.ok(toolSignal?.aborted, 'the tool signal is aborted')
    assert.ok(elapsed < 2_000, `turn ended promptly after cancel (${Math.round(elapsed)}ms)`)
    assert.ok(protocol.some((event) => event.type === 'tool.execution.failed' && event.code === 'cancelled'))
    assert.ok(protocol.some((event) => event.type === 'stream.cancelled'))
    assert.equal(protocol.some((event) => event.type === 'stream.completed'), false)
    assert.equal(requests, 1, 'the model was never called again after cancellation')
  } finally {
    await server.close()
  }
})

test('runtime cancel during a tool that ignores abort still ends the turn promptly', async () => {
  let requests = 0
  const server = await startServer(async (req, res) => {
    requests += 1
    await readBody(req)
    const out = sse(res)
    out.delta({ role: 'assistant' })
    out.delta({
      tool_calls: [
        { index: 0, id: 'call_stuck', type: 'function', function: { name: 'stuck', arguments: '{}' } },
      ],
    })
    out.delta({}, 'tool_calls')
    out.done()
  })

  try {
    const controller = new AbortController()
    const registry = new engine.ToolRegistry()
    registry.register({
      id: 'gemo:stuck',
      name: 'stuck',
      description: 'stuck',
      inputSchema: { type: 'object', properties: {} },
      permissions: [],
      timeoutMs: 30_000,
      parallelSafe: false,
      execute: async () => new Promise(() => {}),
    })
    const adapter = engine.createOpenAICompatibleAdapter({ baseUrl: server.url, apiKey: 'k' })
    const protocol = []
    const started = performance.now()
    setTimeout(() => controller.abort(), 30)
    for await (const event of engine.runChat({
      requestId: 'runtime-cancel-stuck-tool',
      adapter,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: 'stuck', description: 'stuck', parameters: { type: 'object', properties: {} } }],
      registry,
      granted: new Set(),
      signal: controller.signal,
    })) {
      protocol.push(event)
    }
    const elapsed = performance.now() - started
    assert.ok(elapsed < 2_000, `turn ended without waiting for the 30s tool fence (${Math.round(elapsed)}ms)`)
    assert.ok(protocol.some((event) => event.type === 'tool.execution.failed' && event.code === 'cancelled'))
    assert.ok(protocol.some((event) => event.type === 'stream.cancelled'))
    assert.equal(protocol.some((event) => event.type === 'stream.completed'), false)
    assert.equal(requests, 1)
  } finally {
    await server.close()
  }
})

/* -------------------------------------------------------------------------- */
/* 4. Timeout / watchdog alignment (no race at 45s or 90s)                    */
/* -------------------------------------------------------------------------- */

test('timeouts: provider/worker idle 90s matches the watchdog hard stall; nothing fires at 45s', () => {
  assert.equal(limits.UPSTREAM_IDLE_TIMEOUT_MS, 90_000, 'worker idle timeout is 90s')
  assert.equal(streamPhases.WATCHDOG_HARD_STALL_MS, 90_000, 'watchdog hard stall is 90s')
  assert.equal(streamPhases.WATCHDOG_TICK_MS, 1_000)
  const tick = (quietMs, extra = {}) =>
    streamPhases.evaluateWatchdogTick({
      aborted: false,
      pendingFrame: false,
      quietMs,
      activeStages: [],
      activeToolRuns: 0,
      ...extra,
    })
  assert.equal(tick(45_500).action, 'idle', 'watchdog does not kill a 45s+ thinker')
  assert.equal(tick(46_000).action, 'idle', 'no hard stall before 90s')
  assert.equal(
    tick(46_000, { activeStages: [{ id: 's1', stage: 'planning', status: 'active' }] }).action,
    'annotate',
    'an active stage is annotated, never killed at 45s',
  )
  assert.equal(tick(90_000).action, 'idle', 'the hard stall is strictly after 90s')
  assert.equal(tick(90_001).action, 'hard-stall', 'hard stall fires after 90s of complete silence')
  assert.equal(
    tick(90_001, { activeToolRuns: 1 }).action,
    'annotate',
    'a running tool is fenced by its own timeout, not by the watchdog',
  )
})
