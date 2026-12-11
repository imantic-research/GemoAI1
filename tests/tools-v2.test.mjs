#!/usr/bin/env node
// Gemo Tools v2 — اختبارات تكاملية: تنفيذ متوازٍ، ربط النتائج بمعرّفات
// الاستدعاء، إلغاء فعلي، محولات الخدمات المتصلة (fetch مُزوَّق)،
// وتحليل استدعاءات MiniMax المتعددة (نمط tool_calls المتوازي).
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
  catalogServiceAdapters,
  toolCallAggregator,
  integrationsStore,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const connectApp = (app, token = 'token-x') => {
  integrationsStore.useIntegrations.setState({
    appConnections: [
      {
        id: `app:${app}`,
        app,
        token,
        account: 'me@test',
        status: 'ok',
        detail: null,
        lastTestedAt: 0,
        createdAt: 0,
        via: 'local',
      },
    ],
  })
}

const availability = { imageReady: false, connectedSources: new Set() }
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

test('parallel: sensitive external actions stay sequential and ordered', async () => {
  const withGmail = { imageReady: false, connectedSources: new Set(['gmail']) }
  const { parallel, sequential } = coreExecutor.partitionBatch(
    [
      { id: 's1', name: 'search', arguments: '{"source":"gmail","query":"bill"}' },
      { id: 's2', name: 'send_message', arguments: '{"source":"gmail","to":"a@b.c","body":"hi"}' },
      { id: 's3', name: 'delete', arguments: '{"source":"gmail","id":"123"}' },
      { id: 's4', name: 'web_search', arguments: '{"query":"x"}' },
    ],
    withGmail
  )
  assert.deepEqual(
    sequential.map((call) => call.id),
    ['s2', 's3'],
    'external write/delete calls must run sequentially'
  )
  assert.deepEqual(
    parallel.map((call) => call.id),
    ['s1', 's4'],
    'readonly calls stay parallel'
  )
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

test('cancellation: confirmation windows are abortable too', async () => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 30)
  const outcome = await coreExecutor.runToolCallCycle(
    { id: 'call_d', name: 'send_message', arguments: '{"source":"slack","channel":"x","text":"y"}' },
    bareContext(controller.signal),
    {
      availability: { imageReady: false, connectedSources: new Set(['slack']) },
      signal: controller.signal,
      confirmWithUser: async () => new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve(false), { once: true })),
    }
  )
  assert.equal(outcome.kind, 'rejected')
  assert.ok(outcome.message.includes('Cancelled'))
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
// محولات الخدمات المتصلة (fetch مُزوَّق)
// ---------------------------------------------------------------------------

const withMockedFetch = async (handler, run) => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = handler
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('services: a connected source runs the real adapter (gmail search)', async () => {
  connectApp('gmail')
  const calls = []
  await withMockedFetch(
    async (url) => {
      calls.push(String(url))
      if (String(url).includes('q=')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          text: async () => JSON.stringify({ messages: [{ id: 'm1' }, { id: 'm2' }] }),
        }
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ id: 'm1', snippet: 'the invoice', payload: { headers: [{ name: 'Subject', value: 'Invoice' }] } }),
      }
    },
    async () => {
      const result = await catalogServiceAdapters.runServiceVerb(
        'search',
        { source: 'gmail', query: 'invoice' },
        bareContext(new AbortController().signal)
      )
      assert.equal(result.ok, true)
      assert.ok(result.output.includes('Invoice') || result.output.includes('invoice'), result.output)
      assert.ok(calls.some((url) => url.includes('gmail.googleapis.com')), 'the gmail API must be called')
    }
  )
})

test('services: an unconnected source refuses honestly and requests connection', async () => {
  integrationsStore.useIntegrations.setState({ appConnections: [] })
  const result = await catalogServiceAdapters.runServiceVerb(
    'send_message',
    { source: 'gmail', to: 'a@b.c', body: 'hello' },
    bareContext(new AbortController().signal)
  )
  assert.equal(result.ok, false)
  assert.equal(result.authRequest?.app, 'gmail', 'a connect card must be requested')
  assert.ok(result.output.includes('NOT connected'))
  assert.ok(result.output.includes('Do not claim any result'))
})

test('services: unsupported verbs per source are rejected with the supported list', async () => {
  const result = await catalogServiceAdapters.runServiceVerb(
    'send_message',
    { source: 'gdrive', to: 'x', body: 'y' },
    bareContext(new AbortController().signal)
  )
  assert.equal(result.ok, false)
  assert.ok(result.output.includes('not supported for send_message'))
  assert.ok(result.output.includes('gmail') && result.output.includes('slack'))
})

test('services: the declaration of connected services is generated per request', () => {
  const connected = { imageReady: false, connectedSources: new Set(['gmail', 'github']) }
  const specs = coreRegistry.buildToolDeclarations(connected)
  const searchSpec = specs.find((spec) => spec.function.name === 'search')
  assert.ok(searchSpec, 'search must be declared when sources are connected')
  assert.deepEqual(searchSpec.function.parameters.properties.source.enum, ['gmail', 'github'])
  assert.ok(searchSpec.function.description.includes('gmail'), 'the description lists live sources')
})

// ---------------------------------------------------------------------------
// توليد الصور: بوابة التوفّر والعقد
// ---------------------------------------------------------------------------

test('images: image_generate is only declared when an image model is configured', () => {
  const off = coreRegistry.buildToolDeclarations({ imageReady: false, connectedSources: new Set() })
  assert.equal(off.some((spec) => spec.function.name === 'image_generate'), false)
  const on = coreRegistry.buildToolDeclarations({ imageReady: true, connectedSources: new Set() })
  const imageSpec = on.find((spec) => spec.function.name === 'image_generate')
  assert.ok(imageSpec, 'image_generate must be declared when the model is ready')
  assert.ok(imageSpec.function.description.includes('no extra approval'), 'direct execution contract')
  assert.ok(imageSpec.function.description.includes('"latest"'), 'source referencing contract')
  void coreSecurity
})
