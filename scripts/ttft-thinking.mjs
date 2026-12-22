#!/usr/bin/env node
/**
 * TTFT comparison: Thinking ON vs OFF on the real adapter + Reasoning
 * Controller path, plus a background-load check.
 *
 * Mock/local check (no key, no network):
 *   npm run test:ttft:thinking -- --mock --runs 3
 *
 * Live check (save GEMO_API_KEY in Settings → Project settings → Secrets first):
 *   npm run test:ttft:thinking -- --runs 3
 *
 * Optional env:
 *   GEMO_BASE_URL  default https://discovery-api.intern-ai.org.cn/v1
 *   GEMO_MODEL     default deepseek-v4.1-flash-1017
 *
 * The --mock mode adds synthetic provider delays and is only a check of the
 * client path and the background lifecycle — not a measurement of the real
 * provider.
 *
 * Reported timings:
 *   first      request start -> first reasoning or text delta
 *   visible    request start -> first visible text delta (what the user sees)
 *   reasoning  request start -> first reasoning delta (null when none)
 *   total      request start -> finish
 */
import http from 'node:http'
import { performance } from 'node:perf_hooks'
import { loadEngine } from '../tests/engine-build.mjs'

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

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const at = args.indexOf(name)
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback
}
const MOCK = args.includes('--mock')
const RUNS = Math.max(1, Number(argOf('--runs', '3')) || 3)
const EFFORT = argOf('--effort', 'high')
const MODEL = process.env.GEMO_MODEL ?? 'deepseek-v4.1-flash-1017'
let BASE_URL = (process.env.GEMO_BASE_URL ?? 'https://discovery-api.intern-ai.org.cn/v1').replace(/\/+$/, '')
const KEY = MOCK ? 'mock-key' : (process.env.GEMO_API_KEY ?? '')
const PROMPT = 'What is 37 * 48? Answer only the number.'
const MAX_OUTPUT_TOKENS = 1024

if (!MOCK && !KEY) {
  console.error('GEMO_API_KEY is not set. Save it in Settings → Project settings → Secrets, or run with --mock for a local check.')
  process.exit(2)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const isRateLimit = (error) =>
  error?.status === 429 ||
  error?.code === 'rate_limit' ||
  /rate[_ ]?limit|channel rate limit|429/i.test(String(error?.message ?? error))

const retry429 = async (fn, attempts = 8) => {
  let last
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn()
    } catch (error) {
      last = error
      if (!isRateLimit(error) || i === attempts - 1) throw error
      console.log(`  (429 rate limit, retry ${i + 1}/${attempts - 1} in 4s)`)
      await sleep(4000)
    }
  }
  throw last
}

/* -------------------------------------------------------------------------- */
/* Optional local mock provider                                               */
/* -------------------------------------------------------------------------- */

// Synthetic provider model. The mock accepts up to MOCK_CAPACITY concurrent
// requests (like a small shared channel) and answers each one independently.
// Background helper durations are modelled from a prefill plus output tokens.
const MOCK_CAPACITY = 4
const MOCK_TIMING = {
  mainTtftMs: 80,
  reasoningChunkMs: 70,
  reasoningChunks: 6,
  textChunkMs: 12,
  tokenMs: 15,
  title: { prefillMs: 220, tokens: 6 },
  memory: { prefillMs: 320, tokens: 80 },
  compact: { prefillMs: 420, tokens: 140 },
}

let mockServer = null
const mockRequests = []
let mockActive = 0
let mockMaxActive = 0
// One-shot forced 429s, used to prove retried requests keep the off wire.
const mockForce429 = { main: 0, title: 0, memory: 0, compact: 0 }

const classifyMockRequest = (body) => {
  if (body.stream === true) {
    return 'main'
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => (typeof message.content === 'string' ? message.content : ''))
    .join('\n')
  if (systemText.includes('You title conversations')) {
    return 'title'
  }
  if (systemText.includes('memory-curation component')) {
    return 'memory'
  }
  if (systemText.includes('You compact earlier conversation history')) {
    return 'compact'
  }
  return 'other'
}

if (MOCK) {
  mockServer = http.createServer(async (req, res) => {
    const receivedAt = performance.now()
    if (req.method !== 'POST' || !req.url?.includes('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    await new Promise((resolve) => {
      req.on('data', (chunk) => {
        raw += chunk
      })
      req.on('end', resolve)
    })
    let body = {}
    try {
      body = JSON.parse(raw)
    } catch {
      body = {}
    }
    const kind = classifyMockRequest(body)
    const entry = { kind, body, receivedAt, finishedAt: null }
    mockRequests.push(entry)
    if (mockForce429[kind] > 0) {
      mockForce429[kind] -= 1
      entry.finishedAt = performance.now()
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: { message: 'Channel rate limit reached for model (forced retry probe)', type: 'rate_limit' },
        })
      )
      return
    }
    mockActive += 1
    mockMaxActive = Math.max(mockMaxActive, mockActive)
    if (mockActive > MOCK_CAPACITY) {
      mockActive -= 1
      entry.finishedAt = performance.now()
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: { message: 'Channel rate limit reached for model (mock capacity)', type: 'rate_limit' },
        })
      )
      return
    }
    let released = false
    const release = () => {
      if (released) {
        return
      }
      released = true
      mockActive -= 1
      entry.finishedAt = performance.now()
    }

    if (kind !== 'main') {
      const timing =
        kind === 'title'
          ? MOCK_TIMING.title
          : kind === 'memory'
            ? MOCK_TIMING.memory
            : kind === 'compact'
              ? MOCK_TIMING.compact
              : { prefillMs: 300, tokens: 20 }
      await sleep(timing.prefillMs + timing.tokens * MOCK_TIMING.tokenMs)
      release()
      const content =
        kind === 'title'
          ? 'Quick math check'
          : kind === 'memory'
            ? '[{"content":"The user asks short arithmetic questions and wants only the answer.","category":"workflow"}]'
            : kind === 'compact'
              ? 'The user asked a short arithmetic question. The assistant answered 1776. No open threads.'
              : 'short background answer'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? 'mock',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: timing.tokens },
        })
      )
      return
    }

    const off =
      body.thinking?.type === 'disabled' ||
      body.reasoning_effort === 'none' ||
      body.enable_thinking === false
    const reasoningOn =
      !off &&
      (typeof body.reasoning_effort === 'string' ||
        body.thinking?.type === 'enabled' ||
        body.enable_thinking === true)

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    const base = {
      id: 'chatcmpl-mock',
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: body.model ?? 'mock',
    }
    try {
      // Base time to first token is the same for ON and OFF (80ms).
      await sleep(MOCK_TIMING.mainTtftMs)
      if (reasoningOn) {
        // Synthetic reasoning stream: 6 chunks * 70ms = 420ms before text.
        for (let i = 0; i < MOCK_TIMING.reasoningChunks; i += 1) {
          send({ ...base, choices: [{ index: 0, delta: { reasoning_content: 'thinking ' } }] })
          await sleep(MOCK_TIMING.reasoningChunkMs)
        }
      }
      for (const piece of ['17', '76']) {
        send({ ...base, choices: [{ index: 0, delta: { content: piece } }] })
        await sleep(MOCK_TIMING.textChunkMs)
      }
      send({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: reasoningOn ? 420 : 2,
          completion_tokens_details: { reasoning_tokens: reasoningOn ? 400 : 0 },
        },
      })
      res.write('data: [DONE]\n\n')
      res.end()
    } finally {
      release()
    }
  })
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  const address = mockServer.address()
  BASE_URL = `http://127.0.0.1:${address.port}/v1`
  console.log(
    `MOCK provider on ${BASE_URL} (synthetic delays: ON adds 420ms reasoning; background title/memory/compact are slow)`
  )
}

/* -------------------------------------------------------------------------- */

const engine = await loadEngine()
const { createOpenAICompatibleAdapter } = engine
const { reasoning, openai, memoryExtract, autoCompact, patientComplete } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()
const { completeText } = openai

const provider = { id: 'ttft-probe', kind: 'openai', baseUrl: BASE_URL }
const modelInfo = { id: MODEL, maxOutputTokens: 32768 }

const planFor = (on) =>
  reasoning.planReasoning({
    requested: on,
    effort: on ? EFFORT : undefined,
    providerId: provider.id,
    providerKind: 'openai',
    baseUrl: BASE_URL,
    model: modelInfo,
  })

const adapter = createOpenAICompatibleAdapter({
  id: provider.id,
  baseUrl: BASE_URL,
  apiKey: KEY,
  reasoning: undefined,
  connectTimeoutMs: 30_000,
  idleTimeoutMs: 90_000,
})

const streamOnce = async (plan) => {
  const started = performance.now()
  let firstMs = null
  let firstReasoningMs = null
  let firstVisibleMs = null
  let text = ''
  let reasoningText = ''
  let finish = null
  let usage = null
  for await (const event of adapter.stream({
    model: MODEL,
    messages: [{ role: 'user', content: PROMPT }],
    temperature: 0,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    maxOutputField: 'max_tokens',
    extraBody: plan.wire,
    signal: new AbortController().signal,
  })) {
    const now = performance.now() - started
    if (event.type === 'reasoning.delta') {
      firstMs ??= now
      firstReasoningMs ??= now
      reasoningText += event.text
    } else if (event.type === 'text.delta') {
      firstMs ??= now
      firstVisibleMs ??= now
      text += event.text
    } else if (event.type === 'usage') {
      usage = event.usage
    } else if (event.type === 'finish') {
      finish = event.reason
    }
  }
  const totalMs = performance.now() - started
  const round = (value) => (value === null ? null : Math.round(value))
  return {
    wire: plan.wire,
    firstMs: round(firstMs),
    firstReasoningMs: round(firstReasoningMs),
    firstVisibleMs: round(firstVisibleMs),
    totalMs: round(totalMs),
    text,
    reasoningText,
    finish,
    usage,
    reasoningTokens: usage?.reasoningTokens ?? null,
  }
}

const median = (values) => {
  const sorted = values.filter((value) => typeof value === 'number').sort((a, b) => a - b)
  if (sorted.length === 0) {
    return null
  }
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

const onPlan = planFor(true)
const offPlan = planFor(false)
console.log(`model=${MODEL} base=${BASE_URL} effort=${EFFORT} runs=${RUNS}`)
console.log(`ON wire=${JSON.stringify(onPlan.wire)}  OFF wire=${JSON.stringify(offPlan.wire)}`)

const results = { on: [], off: [] }
const failures = []

// Warm-up so connection setup does not hit the first measured sample.
try {
  await retry429(() => streamOnce(offPlan))
} catch (error) {
  console.log(`warmup failed: ${error?.message ?? error}`)
}

for (let run = 0; run < RUNS; run += 1) {
  const order = run % 2 === 0 ? [true, false] : [false, true]
  for (const on of order) {
    const plan = on ? onPlan : offPlan
    try {
      const sample = await retry429(() => streamOnce(plan))
      results[on ? 'on' : 'off'].push(sample)
      console.log(
        `run ${run + 1} ${on ? 'ON ' : 'OFF'} visible=${sample.firstVisibleMs}ms first=${sample.firstMs}ms ` +
          `reasoning=${sample.firstReasoningMs ?? '-'} total=${sample.totalMs}ms ` +
          `reasoningTokens=${sample.reasoningTokens ?? 'n/a'} text=${JSON.stringify(sample.text.trim().slice(0, 20))}`
      )
      if (!sample.text.includes('1776')) {
        failures.push(`${on ? 'ON' : 'OFF'} run ${run + 1}: reply did not contain 1776`)
      }
      if (sample.finish !== 'stop') {
        failures.push(`${on ? 'ON' : 'OFF'} run ${run + 1}: finish was ${sample.finish}`)
      }
      if (!on && sample.reasoningText.length > 0) {
        failures.push(`OFF run ${run + 1}: provider streamed reasoning (${sample.reasoningText.length} chars)`)
      }
      if (!on && (sample.reasoningTokens ?? 0) !== 0) {
        failures.push(`OFF run ${run + 1}: reasoning tokens were ${sample.reasoningTokens}`)
      }
    } catch (error) {
      failures.push(`${on ? 'ON' : 'OFF'} run ${run + 1}: ${error?.message ?? error}`)
      console.log(`run ${run + 1} ${on ? 'ON ' : 'OFF'} FAILED ${error?.message ?? error}`)
    }
  }
}

const summary = (samples) => ({
  visible: median(samples.map((sample) => sample.firstVisibleMs)),
  first: median(samples.map((sample) => sample.firstMs)),
  reasoning: median(samples.map((sample) => sample.firstReasoningMs)),
  total: median(samples.map((sample) => sample.totalMs)),
})
const onSummary = summary(results.on)
const offSummary = summary(results.off)
const deltaVisible =
  onSummary.visible !== null && offSummary.visible !== null
    ? onSummary.visible - offSummary.visible
    : null

console.log('\n── TTFT summary (median ms) ──────────────────────────────────────')
console.log(
  `Thinking ON : visible=${onSummary.visible ?? '-'}  first=${onSummary.first ?? '-'}  reasoningTTFT=${onSummary.reasoning ?? '-'}  total=${onSummary.total ?? '-'}`
)
console.log(
  `Thinking OFF: visible=${offSummary.visible ?? '-'}  first=${offSummary.first ?? '-'}  reasoningTTFT=${offSummary.reasoning ?? '-'}  total=${offSummary.total ?? '-'}`
)
console.log(
  `Visible TTFT saved by OFF: ${deltaVisible === null ? 'n/a' : `${deltaVisible} ms`}` +
    (MOCK ? '  [MOCK — synthetic provider delay, not a real provider measurement]' : '')
)

/* -------------------------------------------------------------------------- */
/* Background calls must not block the main request (mock check)              */
/* -------------------------------------------------------------------------- */

if (MOCK) {
  console.log('\n── Background load check (mock, realistic lifecycle) ─────────────')
  const helperWire = reasoning.offReasoningWire(provider, MODEL)
  const hasHelperWire = Object.keys(helperWire).length > 0
  const helperContext = { id: provider.id, kind: 'openai', baseUrl: BASE_URL, apiKey: KEY, name: 'mock', models: [] }

  // Production payload shapes (engine.ts title, memory/extract.ts, autoCompact.ts).
  const question = PROMPT
  const answer = '1776'
  const TITLE_INSTRUCTION =
    'You title conversations. The text below is the OPENING MESSAGE of a conversation. Give the conversation a short title (3-6 words; for Chinese, at most 12 characters). Write the title in the same language as the opening message. Do NOT answer or continue the message, do NOT introduce yourself, and never mention any model, company or identity - output ONLY the title text, no quotes.'
  const titleRequest = {
    model: MODEL,
    messages: [
      { role: 'system', content: TITLE_INSTRUCTION },
      { role: 'user', content: `Opening message:\n${question.slice(0, 400)}` },
    ],
    max_tokens: 256,
    temperature: 0.7,
    ...(hasHelperWire ? { reasoning: helperWire } : {}),
  }
  const memoryRequest = {
    model: MODEL,
    messages: [
      { role: 'system', content: memoryExtract.EXTRACTION_PROMPT },
      {
        role: 'user',
        content: `USER MESSAGE:\n${question.slice(0, 1200)}\n\nASSISTANT REPLY (excerpt):\n${answer.slice(0, 1200)}`,
      },
    ],
    max_tokens: 3000,
    temperature: 0,
    ...(hasHelperWire ? { reasoning: helperWire } : {}),
  }
  const compactRounds = [
    [
      { id: 'u1', role: 'user', content: question, files: [], createdAt: 0 },
      {
        id: 'a1',
        role: 'assistant',
        createdAt: 1,
        model: null,
        thinking: false,
        status: 'done',
        blocks: [{ type: 'text', text: answer, citations: [] }],
      },
    ],
  ]

  const HELPER_KINDS = new Set(['title', 'memory', 'compact'])
  const GAP_MS = 120
  const MAX_DELTA_MS = 100
  const MAX_START_LATENCY_MS = 100

  const startHelpers = (scenario) => {
    const controller = new AbortController()
    const tasks = [
      patientComplete.completeTextPatient(helperContext, titleRequest, controller.signal),
      patientComplete.completeTextPatient(helperContext, memoryRequest, controller.signal),
    ]
    if (scenario === 'long') {
      tasks.push(
        autoCompact.ensureAutoCompactSummary(
          `ttft-bench-${Date.now()}-${Math.random()}`,
          compactRounds,
          (context, request, signal) =>
            patientComplete.completeTextPatient(
              context,
              { ...request, ...(hasHelperWire ? { reasoning: helperWire } : {}) },
              signal ?? new AbortController().signal
            ),
          helperContext,
          MODEL,
          undefined,
          { maxWaitMs: 0 }
        )
      )
    }
    return tasks.map((task) => task.catch((error) => error))
  }

  const waitForHelpers = async (tasks) => {
    await Promise.all(tasks)
    for (let i = 0; i < 200; i += 1) {
      const stillActive = mockRequests.some(
        (entry) => HELPER_KINDS.has(entry.kind) && entry.finishedAt === null
      )
      if (!stillActive) {
        break
      }
      await sleep(25)
    }
  }

  const assertOffWire = (label, entry) => {
    if (hasHelperWire && entry.body.thinking?.type !== 'disabled' && entry.body.reasoning_effort === undefined) {
      failures.push(`${label}: request did not send an off reasoning field`)
    }
    if (hasHelperWire && entry.body.reasoning_effort !== undefined) {
      failures.push(`${label}: request sent a reasoning effort`)
    }
    if (entry.body.thinking?.type !== 'disabled') {
      failures.push(`${label}: missing thinking:{type:"disabled"}`)
    }
  }

  // Retry path: the first attempt of each helper gets a 429. The retry must
  // carry the same off wire (this is what production patientComplete does).
  {
    const before = mockRequests.length
    mockForce429.title = 1
    mockForce429.memory = 1
    mockForce429.compact = 1
    const retryTasks = startHelpers('long')
    // Compact returns a ticket immediately (maxWaitMs: 0) while its generation
    // and retry keep running, so wait for the retried requests themselves.
    const retryDeadline = performance.now() + 15_000
    while (performance.now() < retryDeadline) {
      const recent = mockRequests.slice(before)
      const allRetried = ['title', 'memory', 'compact'].every(
        (kind) => recent.filter((entry) => entry.kind === kind).length >= 2
      )
      const allFinished = recent
        .filter((entry) => HELPER_KINDS.has(entry.kind))
        .every((entry) => entry.finishedAt !== null)
      if (allRetried && allFinished) {
        break
      }
      await sleep(50)
    }
    await waitForHelpers(retryTasks)
    const retryRows = []
    for (const kind of ['title', 'memory', 'compact']) {
      const attempts = mockRequests.slice(before).filter((entry) => entry.kind === kind)
      if (attempts.length < 2) {
        failures.push(`retry check: ${kind} was not retried after 429 (saw ${attempts.length} attempt(s))`)
      }
      attempts.forEach((entry, index) => assertOffWire(`retry check ${kind} attempt ${index + 1}`, entry))
      retryRows.push(`${kind}=${attempts.length} attempts`)
    }
    console.log(`retry check (helpers, forced 429): ${retryRows.join(' ')}`)
  }

  // Retry path: the main request gets one 429 and is sent again with the OFF wire.
  {
    const before = mockRequests.length
    mockForce429.main = 1
    try {
      await retry429(() => streamOnce(offPlan))
    } catch (error) {
      failures.push(`retry check main: ${error?.message ?? error}`)
    }
    const attempts = mockRequests.slice(before).filter((entry) => entry.kind === 'main')
    if (attempts.length < 2) {
      failures.push(`retry check main: expected 2 attempts, saw ${attempts.length}`)
    }
    attempts.forEach((entry, index) => assertOffWire(`retry check main attempt ${index + 1}`, entry))
    console.log(`retry check (main, forced 429): ${attempts.length} attempts, all sent thinking disabled`)
  }

  // Real lifecycle: the previous reply settles, its background helpers start,
  // the user reads for GAP_MS, then sends the next message while helpers run.
  const runScenario = async (scenario) => {
    const before = mockRequests.length
    const tasks = startHelpers(scenario)
    await sleep(GAP_MS)
    const helperEntries = mockRequests
      .slice(before)
      .filter((entry) => HELPER_KINDS.has(entry.kind))
    const expectedHelpers = scenario === 'long' ? 3 : 2
    if (helperEntries.length !== expectedHelpers) {
      failures.push(`${scenario}: expected ${expectedHelpers} background requests, saw ${helperEntries.length}`)
    }
    for (const entry of helperEntries) {
      if (helperWire.thinking?.type === 'disabled' && entry.body.thinking?.type !== 'disabled') {
        failures.push(`${scenario}: ${entry.kind} helper did not send thinking disabled`)
      }
      if (hasHelperWire && entry.body.reasoning_effort !== undefined) {
        failures.push(`${scenario}: ${entry.kind} helper sent a reasoning effort`)
      }
    }
    const activeAtStart = helperEntries.filter((entry) => entry.finishedAt === null).length
    if (activeAtStart === 0) {
      failures.push(`${scenario}: background calls finished before the next message`)
    }

    const sentAt = performance.now()
    const sample = await streamOnce(offPlan)
    const mainEntry = mockRequests
      .slice(before)
      .find((entry) => entry.kind === 'main')
    const startLatencyMs = mainEntry ? Math.round(mainEntry.receivedAt - sentAt) : null
    const activeAtFinish = helperEntries.filter((entry) => entry.finishedAt === null).length
    if (activeAtFinish === 0) {
      failures.push(`${scenario}: no background call was still running after the main reply`)
    }

    await waitForHelpers(tasks)
    const helperDurations = helperEntries.map((entry) => ({
      kind: entry.kind,
      ms: Math.round((entry.finishedAt ?? performance.now()) - entry.receivedAt),
    }))
    return { sample, activeAtStart, activeAtFinish, startLatencyMs, helperDurations }
  }

  // Baseline: main request alone.
  const alone = []
  for (let i = 0; i < RUNS; i += 1) {
    alone.push(await streamOnce(offPlan))
  }
  const aloneVisible = median(alone.map((sample) => sample.firstVisibleMs))
  console.log(`baseline main alone: visible TTFT median=${aloneVisible}ms`)

  for (const scenario of ['normal', 'long']) {
    const rows = []
    for (let i = 0; i < RUNS; i += 1) {
      rows.push(await runScenario(scenario))
    }
    const visible = median(rows.map((row) => row.sample.firstVisibleMs))
    const startLatency = median(rows.map((row) => row.startLatencyMs))
    const delta = visible - aloneVisible
    const durations = rows[0].helperDurations
      .map((entry) => `${entry.kind}=${entry.ms}ms`)
      .join(' ')
    console.log(
      `${scenario}: visible TTFT median=${visible}ms delta=${delta}ms mainStartLatency=${startLatency}ms ` +
        `helpersActiveAtMainStart=${rows.map((row) => row.activeAtStart).join('/')} ` +
        `helpersActiveAfterMain=${rows.map((row) => row.activeAtFinish).join('/')} ` +
        `helperDurations=[${durations}]`
    )
    if (Math.abs(delta) > MAX_DELTA_MS) {
      failures.push(`${scenario}: background calls changed main visible TTFT by ${delta}ms`)
    }
    if (rows.some((row) => row.startLatencyMs === null || row.startLatencyMs > MAX_START_LATENCY_MS)) {
      failures.push(`${scenario}: main request reached the mock ${MAX_START_LATENCY_MS}ms+ late`)
    }
    if (rows.some((row) => row.activeAtStart < (scenario === 'long' ? 3 : 2))) {
      failures.push(`${scenario}: background helpers did not overlap the main request at start`)
    }
  }
  console.log(
    `max concurrent provider requests observed=${mockMaxActive} (mock capacity=${MOCK_CAPACITY})`
  )
  if (mockMaxActive < 4) {
    failures.push('background calls never overlapped the main request in the mock')
  }

  // Wire audit across every request the mock actually received.
  const allMain = mockRequests.filter((entry) => entry.kind === 'main')
  const offMain = allMain.filter((entry) => entry.body.thinking?.type === 'disabled')
  const onMain = allMain.filter((entry) => entry.body.reasoning_effort !== undefined)
  for (const entry of allMain) {
    if (entry.body.thinking?.type !== 'disabled' && entry.body.reasoning_effort === undefined) {
      failures.push('main request carried no reasoning field at all')
    }
  }
  const expectedOffMain = 3 + 4 * RUNS // warmup + OFF runs + baseline + scenarios + 2 retry probes
  if (offMain.length !== expectedOffMain) {
    failures.push(`main OFF requests: expected ${expectedOffMain}, saw ${offMain.length}`)
  }
  if (onMain.length !== RUNS || onMain.some((entry) => entry.body.reasoning_effort !== EFFORT)) {
    failures.push(`main ON requests: expected ${RUNS} with effort=${EFFORT}, saw ${onMain.length}`)
  }
  console.log(
    `wire audit: main OFF=${offMain.length} (all thinking disabled), main ON=${onMain.length} (effort=${EFFORT})`
  )
}

if (mockServer) {
  mockServer.closeAllConnections?.()
  mockServer.close()
}

if (failures.length > 0) {
  console.log('\nFAILURES:')
  for (const failure of failures) {
    console.log(`  - ${failure}`)
  }
  process.exit(1)
}
console.log('\nPASS: OFF sent no reasoning and produced no reasoning tokens; timings collected.')
process.exit(0)
