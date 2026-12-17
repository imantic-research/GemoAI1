#!/usr/bin/env node
/**
 * Live provider smoke test on the engine + Reasoning Controller path.
 *
 * Required env:
 *   GEMO_API_KEY   provider key (never printed, never written to disk)
 * Optional env:
 *   GEMO_BASE_URL  default https://discovery-api.intern-ai.org.cn/v1
 *   GEMO_MODEL     default deepseek-v4.1-flash-1017
 *
 * Usage: GEMO_API_KEY=... node scripts/live-smoke.mjs
 *
 * The shared channel can answer 429 "Channel rate limit reached for model";
 * every network check retries a 429 with a short pause (it is a real limit,
 * not a model error).
 */
import assert from 'node:assert/strict'
import { loadEngine } from '../tests/engine-build.mjs'

const BASE_URL = (process.env.GEMO_BASE_URL ?? 'https://discovery-api.intern-ai.org.cn/v1').replace(/\/+$/, '')
const MODEL = process.env.GEMO_MODEL ?? 'deepseek-v4.1-flash-1017'
const KEY = process.env.GEMO_API_KEY ?? ''

if (!KEY) {
  console.error('GEMO_API_KEY is not set. The test needs a provider key in the environment.')
  process.exit(2)
}

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}

const engine = await loadEngine()
const { createOpenAICompatibleAdapter, runChat, ToolRegistry } = engine
const { reasoning, reasoningCapabilities } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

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

const results = []
const report = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail ?? ''}`)
}

const adapter = createOpenAICompatibleAdapter({
  id: 'live-provider',
  baseUrl: BASE_URL,
  apiKey: KEY,
  reasoning: undefined,
  connectTimeoutMs: 30_000,
  idleTimeoutMs: 90_000,
})

const streamOnce = async ({
  extraBody = {},
  maxOutputTokens = 1024,
  prompt = 'Reply with exactly two words: Gemo ready',
  tools,
}) => {
  const startedAt = performance.now()
  let firstContentMs = null
  let firstVisibleMs = null
  let firstReasoningMs = null
  let text = ''
  let reasoningText = ''
  let finish = null
  let usage = null
  for await (const event of adapter.stream({
    model: MODEL,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0,
    maxOutputTokens,
    maxOutputField: 'max_tokens',
    ...(tools ? { tools } : {}),
    ...(Object.keys(extraBody).length > 0 ? { extraBody } : {}),
    signal: new AbortController().signal,
  })) {
    const at = performance.now() - startedAt
    if (event.type === 'text.delta') {
      firstContentMs ??= at
      firstVisibleMs ??= at
      text += event.text
    } else if (event.type === 'reasoning.delta') {
      firstContentMs ??= at
      firstReasoningMs ??= at
      reasoningText += event.text
    } else if (event.type === 'usage') usage = event.usage
    else if (event.type === 'finish') finish = event.reason
  }
  return {
    text,
    reasoningText,
    finish,
    usage,
    firstContentMs: firstContentMs === null ? null : Math.round(firstContentMs),
    firstVisibleMs: firstVisibleMs === null ? null : Math.round(firstVisibleMs),
    firstReasoningMs: firstReasoningMs === null ? null : Math.round(firstReasoningMs),
    totalMs: Math.round(performance.now() - startedAt),
  }
}

// 1. /models lists the requested model -------------------------------------
try {
  await retry429(async () => {
    const res = await fetch(`${BASE_URL}/models`, { headers: { Authorization: `Bearer ${KEY}` } })
    const text = await res.text()
    if (res.status !== 200) {
      const error = new Error(`upstream HTTP ${res.status}: ${text.slice(0, 120)}`)
      error.status = res.status
      throw error
    }
    let body
    try {
      body = JSON.parse(text)
    } catch {
      // Some upstream edges answer 200 with a plain-text rate-limit notice.
      throw new Error(`non-JSON models response: ${text.slice(0, 120)}`)
    }
    const ids = (body.data ?? []).map((m) => m.id)
    assert.ok(ids.includes(MODEL), `model ${MODEL} is listed`)
    report('models', true, `${ids.length} models, ${MODEL} present`)
  })
} catch (error) {
  report('models', false, String(error?.message ?? error))
}

// 2. Plain streaming: text + reasoning + finish + usage ---------------------
try {
  await retry429(async () => {
    const { text, reasoningText, finish, usage, firstContentMs, firstVisibleMs } = await streamOnce({})
    assert.match(text.toLowerCase(), /gemo\s+ready/, `reply text: ${JSON.stringify(text.slice(0, 80))}`)
    assert.equal(finish, 'stop')
    assert.ok(usage && usage.outputTokens > 0, 'provider reported usage')
    report(
      'stream-text',
      true,
      `ttftVisible=${firstVisibleMs ?? '-'}ms ttftFirst=${firstContentMs ?? '-'}ms text=${JSON.stringify(text.trim().slice(0, 40))} reasoningChars=${reasoningText.length} usage=${usage.inputTokens}/${usage.outputTokens}`
    )
  })
} catch (error) {
  report('stream-text', false, String(error?.message ?? error))
}

// 3. Tool round through runChat --------------------------------------------
try {
  await retry429(async () => {
    const registry = new ToolRegistry().register({
      id: 'live:echo',
      name: 'echo',
      description: 'Returns the text it is given.',
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string' } },
        required: ['q'],
      },
      permissions: [],
      timeoutMs: 2_000,
      parallelSafe: true,
      execute: async (input) => `ECHO:${input.q}`,
    })
    const events = []
    for await (const event of runChat({
      requestId: 'live-tool-turn',
      adapter,
      model: MODEL,
      messages: [
        {
          role: 'user',
          content: 'You must call the tool "echo" with {"q":"hello"} first. After you receive the tool result, reply with the exact tool output only.',
        },
      ],
      tools: [
        {
          name: 'echo',
          description: 'Returns the text it is given.',
          parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        },
      ],
      registry,
      granted: new Set(),
      signal: new AbortController().signal,
      maxToolRounds: 3,
    })) {
      events.push(event)
    }
    const completed = events.filter((e) => e.type === 'tool_call.completed')
    const executed = events.filter((e) => e.type === 'tool.execution.completed')
    const failed = events.filter((e) => e.type === 'tool.execution.failed')
    const done = events.some((e) => e.type === 'stream.completed')
    if (completed.length === 0) {
      report('tool-round', false, 'model did not request a tool call')
    } else {
      assert.ok(executed.length > 0 && failed.length === 0, 'tool executed without failure')
      assert.equal(executed[0].output, 'ECHO:hello')
      assert.ok(done, 'turn completed')
      const rounds = events.find((e) => e.type === 'stream.completed')?.rounds
      report('tool-round', true, `calls=${completed.length} executed=${executed.length} rounds=${rounds}`)
    }
  })
} catch (error) {
  report('tool-round', false, String(error?.message ?? error))
}

// 4. Reasoning Controller live matrix --------------------------------------
try {
  const modelInfo = { id: MODEL, maxOutputTokens: 32768 }
  const providerId = 'live-provider'
  const modelCaps = reasoningCapabilities.resolveReasoningCapabilities({
    providerId,
    providerKind: 'openai',
    baseUrl: BASE_URL,
    model: modelInfo,
  })
  assert.deepEqual([...modelCaps.efforts], ['low', 'high', 'xhigh', 'max'])

  const medium = reasoning.planReasoning({
    requested: true,
    effort: 'medium',
    providerId,
    providerKind: 'openai',
    baseUrl: BASE_URL,
    model: modelInfo,
  })
  assert.deepEqual(medium.wire, {}, 'unsupported medium is not sent')

  for (const level of ['low', 'high', 'xhigh', 'max']) {
    await retry429(async () => {
      const plan = reasoning.planReasoning({
        requested: true,
        effort: level,
        providerId,
        providerKind: 'openai',
        baseUrl: BASE_URL,
        model: modelInfo,
      })
      assert.deepEqual(plan.wire, { reasoning_effort: level })
      const { text, reasoningText, finish, usage } = await streamOnce({
        extraBody: plan.wire,
        prompt: 'What is 37 * 48? Answer only the number.',
        maxOutputTokens: 2048,
      })
      assert.equal(finish, 'stop')
      assert.match(text, /1776/, `reply text was ${JSON.stringify(text.slice(0, 60))}`)
      report(
        `reasoning.${level}`,
        true,
        `wire=${JSON.stringify(plan.wire)} reasoningChars=${reasoningText.length} reasoningTokens=${usage?.reasoningTokens ?? 'n/a'}`
      )
    })
  }

  await retry429(async () => {
    const plan = reasoning.planReasoning({
      requested: false,
      providerId,
      providerKind: 'openai',
      baseUrl: BASE_URL,
      model: modelInfo,
    })
    assert.equal(plan.active, false)
    assert.deepEqual(plan.wire, { thinking: { type: 'disabled' } })
    const { text, reasoningText, finish, usage } = await streamOnce({
      extraBody: plan.wire,
      prompt: 'What is 37 * 48? Answer only the number.',
      maxOutputTokens: 1024,
    })
    assert.equal(finish, 'stop')
    assert.match(text, /1776/)
    assert.equal(reasoningText.length, 0, 'Off produced no reasoning text')
    assert.equal(usage?.reasoningTokens ?? 0, 0, 'Off produced zero reasoning tokens')
    report('reasoning.off', true, `wire=${JSON.stringify(plan.wire)} reasoningTokens=0`)
  })

  // Off with tool declarations present (the real chat path can carry tools).
  await retry429(async () => {
    const plan = reasoning.planReasoning({
      requested: false,
      providerId,
      providerKind: 'openai',
      baseUrl: BASE_URL,
      model: modelInfo,
    })
    assert.deepEqual(plan.wire, { thinking: { type: 'disabled' } })
    const { text, reasoningText, finish, usage } = await streamOnce({
      extraBody: plan.wire,
      prompt: 'Do not call any tool. Reply with exactly: OFF-TOOLS-OK',
      maxOutputTokens: 1024,
      tools: [
        {
          name: 'echo',
          description: 'Returns the text it is given.',
          parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        },
      ],
    })
    assert.equal(finish, 'stop')
    assert.match(text, /OFF-TOOLS-OK/)
    assert.equal(reasoningText.length, 0, 'Off with tools produced no reasoning text')
    assert.equal(usage?.reasoningTokens ?? 0, 0, 'Off with tools produced zero reasoning tokens')
    report('reasoning.off.tools', true, `wire=${JSON.stringify(plan.wire)} reasoningTokens=0`)
  })
} catch (error) {
  report('reasoning', false, String(error?.message ?? error))
}

// 5. Cancellation keeps partial text and stops -----------------------------
try {
  await retry429(async () => {
    const controller = new AbortController()
    let partial = ''
    let stopped = false
    // Hard deadline: the check must never wait forever for text.
    const deadline = setTimeout(() => controller.abort(), 20_000)
    try {
      for await (const event of adapter.stream({
        model: MODEL,
        messages: [{ role: 'user', content: 'Write a long paragraph about the sea, at least 200 words.' }],
        maxOutputTokens: 256,
        // Reasoning off: the check measures cancellation, not the reasoning phase.
        extraBody: { thinking: { type: 'disabled' } },
        stream: true,
        signal: controller.signal,
      })) {
        if (event.type === 'text.delta') {
          partial += event.text
          if (partial.length >= 10) {
            controller.abort()
            stopped = true
            break
          }
        }
      }
    } catch {
      // the adapter surfaces the abort as an error
    } finally {
      clearTimeout(deadline)
    }
    assert.equal(stopped, true, 'abort happened after first text')
    assert.ok(partial.length >= 10, 'partial text kept')
    report('cancellation', true, `kept ${partial.length} chars after abort`)
  })
} catch (error) {
  report('cancellation', false, String(error?.message ?? error))
}

// 6. Auth error is honest --------------------------------------------------
try {
  const bad = createOpenAICompatibleAdapter({
    id: 'bad',
    baseUrl: BASE_URL,
    apiKey: 'sk-invalid-key-for-test',
    connectTimeoutMs: 15_000,
  })
  let code = null
  try {
          for await (const _ of bad.stream({
        model: MODEL,
        messages: [{ role: 'user', content: 'hi' }],
        signal: AbortSignal.timeout(20_000),
      })) {
      // no events expected
    }
  } catch (error) {
    code = error?.code ?? null
  }
  assert.ok(code === 'auth' || code === 'protocol', `error code was ${code}`)
  report('auth-error', true, `invalid key rejected with code=${code}`)
} catch (error) {
  report('auth-error', false, String(error?.message ?? error))
}

const failed = results.filter((r) => !r.ok)
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
