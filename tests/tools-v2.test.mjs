#!/usr/bin/env node
// Gemo Tools v2 — اختبارات تكاملية: تنفيذ متوازٍ، ربط النتائج بمعرّفات
// الاستدعاء، إلغاء فعلي، وتحليل استدعاءات MiniMax المتعددة (نمط tool_calls
// المتوازي).
import assert from 'node:assert/strict'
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

const {
  coreExecutor,
  coreRegistry,
  coreSecurity,
  toolCallAggregator,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const availability = { imageReady: false }
const bareContext = (signal) => ({ provider: { baseUrl: 'http://127.0.0.1:1', apiKey: 'x' }, signal })

// ---------------------------------------------------------------------------
// التنفيذ المتوازي
// ---------------------------------------------------------------------------

test('parallel: independent readonly calls run concurrently (wall clock proves overlap)', async () => {
  const originalFetch = globalThis.fetch
  let inFlight = 0
  let peak = 0
  globalThis.fetch = async () => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 60))
    inFlight -= 1
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      text: async () => '[]',
      json: async () => ({ searchParameters: {}, results: [] }),
    }
  }
  try {
    const started = Date.now()
    const outcomes = []
    const { parallel } = coreExecutor.partitionBatch(
      [
        { id: 'p1', name: 'web_search', arguments: '{"query":"parallel one"}' },
        { id: 'p2', name: 'web_search', arguments: '{"query":"parallel two"}' },
        { id: 'p3', name: 'web_search', arguments: '{"query":"parallel three"}' },
      ],
      availability
    )
    assert.equal(parallel.length, 3, 'all readonly search calls must be parallel-safe')
    await coreExecutor.runParallel(parallel, 4, async (request) => {
      const outcome = await coreExecutor.runToolCallCycle(request, bareContext(new AbortController().signal), {
        availability,
        signal: new AbortController().signal,
      })
      outcomes.push(outcome)
    })
    const elapsed = Date.now() - started
    assert.equal(outcomes.length, 3)
    // 3 نداءات × 60ms تسلسليًا = 180ms على الأقل؛ التوازي الفعلي أسرع بوضوح
    assert.ok(elapsed < 170, `concurrent execution too slow: ${elapsed}ms (peak overlap=${peak})`)
    assert.ok(peak >= 2, `calls must overlap in flight (peak=${peak})`)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ---------------------------------------------------------------------------
// ربط النتائج بمعرّفات الاستدعاء (نمط MiniMax tool_call_id)
// ---------------------------------------------------------------------------

test('pairing: every tool result is linked to its own tool_call_id', async () => {
  const trail = []
  const calls = [
    { id: 'call_a', name: 'memory_save', arguments: '{"content":"pairing note A","category":"project"}' },
    { id: 'call_b', name: 'memory_save', arguments: '{"content":"pairing note B","category":"project"}' },
  ]
  await coreExecutor.runParallel(calls, 2, async (request) => {
    const outcome = await coreExecutor.runToolCallCycle(request, bareContext(new AbortController().signal), {
      availability,
      signal: new AbortController().signal,
    })
    trail.push({ tool_call_id: request.id, ok: outcome.kind === 'executed' && outcome.result.ok })
  })
  assert.deepEqual(trail, [
    { tool_call_id: 'call_a', ok: true },
    { tool_call_id: 'call_b', ok: true },
  ])
})

test('pairing: MiniMax multi-invoke stream aggregates into independent calls', () => {
  // نمط توثيق MiniMax: عدة استدعاءات داخل نفس الرد (index واحد لكل استدعاء)
  const state = toolCallAggregator.createAggregationState()
  toolCallAggregator.applyToolCallDelta(state, {
    index: 0,
    id: 'call_function_a1',
    type: 'function',
    function: { name: 'web_search', arguments: '{"query":"first"}' },
  })
  toolCallAggregator.applyToolCallDelta(state, {
    index: 1,
    id: 'call_function_a2',
    type: 'function',
    function: { name: 'web_search', arguments: '{"query":"second"}' },
  })
  const calls = toolCallAggregator.finalizeToolCalls(state)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((call) => call.name),
    ['web_search', 'web_search']
  )
  assert.deepEqual(
    calls.map((call) => JSON.parse(call.arguments).query),
    ['first', 'second']
  )
})

// ---------------------------------------------------------------------------
// الإلغاء الفعلي
// ---------------------------------------------------------------------------

test('cancellation: an aborted run refuses to execute pending tools', async () => {
  const controller = new AbortController()
  controller.abort()
  const outcome = await coreExecutor.runToolCallCycle(
    { id: 'call_c', name: 'web_search', arguments: '{"query":"late"}' },
    bareContext(controller.signal),
    { availability, signal: controller.signal }
  )
  assert.equal(outcome.kind, 'rejected')
  assert.ok(outcome.message.includes('Cancelled'), 'cancelled runs must be reported honestly')
})

// ---------------------------------------------------------------------------
// حدود الاستخدام
// ---------------------------------------------------------------------------

test('usage limits: exceeding maxCallsPerTurn refuses further calls of the same tool', async () => {
  const callCounts = new Map()
  const request = { id: 'call_e', name: 'compact_context', arguments: '{}' }
  const signal = new AbortController().signal
  const options = { availability, callCounts, signal }
  const cap = coreRegistry.getTool('compact_context').maxCallsPerTurn
  let lastOutcome
  for (let index = 0; index <= cap; index += 1) {
    lastOutcome = await coreExecutor.runToolCallCycle(request, bareContext(signal), options)
  }
  assert.equal(lastOutcome.kind, 'rejected')
  assert.ok(lastOutcome.message.includes('Usage limit'))
})

// ---------------------------------------------------------------------------
// توليد الصور: بوابة التوفّر والعقد
// ---------------------------------------------------------------------------

test('images: image_generate is only declared when an image model is configured', () => {
  const off = coreRegistry.buildToolDeclarations({ imageReady: false })
  assert.equal(off.some((spec) => spec.function.name === 'image_generate'), false)
  const on = coreRegistry.buildToolDeclarations({ imageReady: true })
  const imageSpec = on.find((spec) => spec.function.name === 'image_generate')
  assert.ok(imageSpec, 'image_generate must be declared when the model is ready')
  assert.ok(imageSpec.function.description.includes('no extra approval'), 'direct execution contract')
  assert.ok(imageSpec.function.description.includes('"latest"'), 'source referencing contract')
  void coreSecurity
})
