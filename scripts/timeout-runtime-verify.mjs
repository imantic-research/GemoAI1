#!/usr/bin/env node
/**
 * Wall-clock verification of the 45s / 90s timeout policy.
 *
 * Runs every scenario in parallel against one real local HTTP upstream:
 *  - Worker proxy: >45s streaming, 46s idle then data, 90s idle end.
 *  - OpenAI adapter (default timeouts): >45s streaming, 46s idle then data,
 *    90s idle timeout.
 *
 * Not part of `npm run ci` (takes ~95s of real time). Run manually:
 *   node scripts/timeout-runtime-verify.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { performance } from 'node:perf_hooks'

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

const { loadUnit } = await import('../tests/unit-build.mjs')
const { loadEngine } = await import('../tests/engine-build.mjs')
const chat = await loadUnit('worker/src/chat')
const limits = await loadUnit('worker/src/limits')
const engine = await loadEngine()

const frame = (payload) => `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`
const delta = (text, finish = null) =>
  frame({ choices: [{ index: 0, delta: text === null ? {} : { content: text }, finish_reason: finish }] })

const server = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    const scenario = req.url.split('/')[1]
    const kind = scenario.replace(/^[wp]-/, '')
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    res.flushHeaders?.()
    const timers = []
    const at = (ms, fn) => {
      timers.push(setTimeout(fn, ms))
    }
    res.on('close', () => {
      for (const timer of timers) clearTimeout(timer)
      if (scenario === 'w-idle90') server.emit('scenario-close', 'upstream-closed')
    })
    if (kind === 'long') {
      for (let i = 0; i < 6; i += 1) at(i * 10_000, () => res.write(delta(`part-${i} `)))
      at(50_500, () => {
        res.write(delta(null, 'stop'))
        res.write(frame('[DONE]'))
        res.end()
      })
    } else if (kind === 'idle46') {
      at(46_000, () => {
        res.write(delta('late-1 '))
        res.write(delta('late-2 '))
        res.write(delta(null, 'stop'))
        res.write(frame('[DONE]'))
        res.end()
      })
    }
    // idle90: never write a data frame; stay silent until the client closes.
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const origin = base

const results = []
const errors = []
const run = async (name, fn) => {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail })
    console.log(`PASS ${name} — ${detail}`)
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message ?? String(error) })
    errors.push(name)
    console.log(`FAIL ${name} — ${error?.message ?? String(error)}`)
  }
}

const upstreamFetch = (scenario) =>
  fetch(`${base}/${scenario}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'go' }] }),
  })

const readProxy = async (scenario, { onBody } = {}) => {
  const started = performance.now()
  const upstream = await upstreamFetch(scenario)
  const completions = []
  let completedAt = null
  let upstreamClosedAt = null
  const onClose = () => {
    upstreamClosedAt = performance.now()
  }
  if (scenario === 'w-idle90') server.once('scenario-close', onClose)
  const ctx = { waitUntil() {}, passThroughOnException() {} }
  const response = chat.proxyGemoStream(
    upstream,
    ctx,
    async (usage) => {
      completions.push({ at: performance.now() - started, usage })
      completedAt = performance.now() - started
    },
    {},
  )
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    body += decoder.decode(value, { stream: true })
    onBody?.(body)
  }
  body += decoder.decode()
  const elapsed = performance.now() - started
  // let the finally block finish onComplete and release the upstream socket
  await new Promise((resolve) => setTimeout(resolve, 100))
  if (scenario === 'w-idle90') server.off('scenario-close', onClose)
  return {
    body,
    elapsed,
    completions,
    completedAt,
    upstreamClosedAt,
    upstreamClosed: upstreamClosedAt !== null,
  }
}

const consumeAdapter = async (scenario) => {
  const started = performance.now()
  const adapter = engine.createOpenAICompatibleAdapter({
    baseUrl: `${origin}/${scenario}/v1`,
    apiKey: 'local-test-key',
  })
  const controller = new AbortController()
  let text = ''
  let deltas = 0
  let stopReason = null
  const arrivals = []
  for await (const event of adapter.stream({
    model: 'm',
    messages: [{ role: 'user', content: 'go' }],
    signal: controller.signal,
  })) {
    if (event.type === 'text.delta') {
      text += event.text
      deltas += 1
      arrivals.push({ at: performance.now() - started, length: text.length })
    } else if (event.type === 'finish') {
      stopReason = event.reason ?? null
    }
  }
  return { text, deltas, stopReason, elapsed: performance.now() - started, arrivals }
}

await Promise.all([
  run('worker: stream lasting >45s completes', async () => {
    const result = await readProxy('w-long')
    assert.ok(result.elapsed > 45_000, `elapsed ${Math.round(result.elapsed)}ms must exceed 45s`)
    for (let i = 0; i < 6; i += 1) {
      assert.ok(result.body.includes(`part-${i} `), `missing part-${i}`)
    }
    assert.ok(result.body.includes('data: [DONE]'), 'completion marker forwarded')
    assert.equal(result.completions.length, 1, 'onComplete called once')
    return `elapsed=${Math.round(result.elapsed)}ms parts=6 onComplete=1`
  }),

  run('worker: 46s idle then data is not cut at 45s', async () => {
    const result = await readProxy('w-idle46')
    assert.ok(result.elapsed >= 45_000 && result.elapsed < 52_000, `elapsed ${Math.round(result.elapsed)}ms`)
    assert.ok(result.body.includes('late-1 ') && result.body.includes('late-2 '), 'late frames delivered')
    assert.ok(result.body.includes('data: [DONE]'), 'late completion marker delivered')
    assert.equal(result.completions.length, 1)
    return `elapsed=${Math.round(result.elapsed)}ms late frames delivered`
  }),

  run('worker: 90s idle ends honestly, no invented [DONE], upstream released', async () => {
    const result = await readProxy('w-idle90')
    assert.ok(
      result.elapsed >= 88_000 && result.elapsed <= 97_000,
      `elapsed ${Math.round(result.elapsed)}ms must be about 90s (not 45s)`,
    )
    assert.ok(!result.body.includes('[DONE]'), 'no fabricated [DONE]')
    assert.ok(!/data: \{/.test(result.body), 'no data frames after silence')
    assert.equal(result.completions.length, 1, 'onComplete called once')
    assert.ok(result.upstreamClosed, 'upstream closed on idle timeout')
    return `elapsed=${Math.round(result.elapsed)}ms noDONE onComplete=1 upstreamClosed=1`
  }),

  run('provider adapter: stream lasting >45s completes by default', async () => {
    const result = await consumeAdapter('p-long')
    assert.ok(result.elapsed > 45_000, `elapsed ${Math.round(result.elapsed)}ms must exceed 45s`)
    let expected = ''
    for (let i = 0; i < 6; i += 1) expected += `part-${i} `
    assert.equal(result.text, expected, 'exact streamed text')
    assert.ok(result.deltas >= 6)
    assert.equal(result.stopReason, 'stop')
    return `elapsed=${Math.round(result.elapsed)}ms deltas=${result.deltas} stop=${result.stopReason}`
  }),

  run('provider adapter: 46s idle then data is not cut at 45s', async () => {
    const result = await consumeAdapter('p-idle46')
    assert.ok(result.elapsed >= 45_000 && result.elapsed < 52_000, `elapsed ${Math.round(result.elapsed)}ms`)
    assert.equal(result.text, 'late-1 late-2 ')
    assert.equal(result.stopReason, 'stop')
    return `elapsed=${Math.round(result.elapsed)}ms text="${result.text}"`
  }),

  run('provider adapter: default idle timeout fires at ~90s as timeout', async () => {
    let caught = null
    const started = performance.now()
    try {
      await consumeAdapter('p-idle90')
    } catch (error) {
      caught = error
    }
    const elapsed = performance.now() - started
    assert.ok(caught, 'adapter threw on idle timeout')
    assert.equal(caught.code, 'timeout', `code=${caught.code} message=${caught.message}`)
    assert.ok(
      elapsed >= 88_000 && elapsed <= 97_000,
      `elapsed ${Math.round(elapsed)}ms must be about 90s (not 45s)`,
    )
    return `elapsed=${Math.round(elapsed)}ms code=${caught.code}`
  }),
])

server.closeAllConnections?.()
await new Promise((resolve) => server.close(resolve))

console.log('---')
console.log(`worker idle limit: ${limits.UPSTREAM_IDLE_TIMEOUT_MS}ms`)
assert.equal(limits.UPSTREAM_IDLE_TIMEOUT_MS, 90_000)
console.log(`passed ${results.length - errors.length}/${results.length}`)
if (errors.length > 0) {
  console.error(`failed: ${errors.join(', ')}`)
  process.exit(1)
}
