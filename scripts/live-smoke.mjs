#!/usr/bin/env node
/**
 * Live provider smoke test on the engine path.
 *
 * Required env:
 *   GEMO_API_KEY   provider key (never printed, never written to disk)
 * Optional env:
 *   GEMO_BASE_URL  default https://discovery-api.intern-ai.org.cn/v1
 *   GEMO_MODEL     default deepseek-v4.1-flash-1017
 *
 * Usage: GEMO_API_KEY=... node scripts/live-smoke.mjs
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

const engine = await loadEngine()
const { createOpenAICompatibleAdapter, runChat, ToolRegistry } = engine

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
  idleTimeoutMs: 60_000,
})

// 1. /models lists the requested model -------------------------------------
try {
  const res = await fetch(`${BASE_URL}/models`, { headers: { Authorization: `Bearer ${KEY}` } })
  const body = await res.json()
  const ids = (body.data ?? []).map((m) => m.id)
  assert.equal(res.status, 200)
  assert.ok(ids.includes(MODEL), `model ${MODEL} is listed`)
  report('models', true, `${ids.length} models, ${MODEL} present`)
} catch (error) {
  report('models', false, String(error?.message ?? error))
}

// 2. Plain streaming: text + finish + usage --------------------------------
try {
  const startedAt = Date.now()
  let firstDeltaAt = 0
  let text = ''
  let reasoning = ''
  let finish = null
  let usage = null
  for await (const event of adapter.stream({
    model: MODEL,
    messages: [{ role: 'user', content: 'Reply with exactly two words: Gemo ready' }],
    temperature: 0,
    signal: new AbortController().signal,
  })) {
    if (event.type === 'text.delta') {
      if (!firstDeltaAt) firstDeltaAt = Date.now()
      text += event.text
    } else if (event.type === 'reasoning.delta') {
      reasoning += event.text
    } else if (event.type === 'usage') {
      usage = event.usage
    } else if (event.type === 'finish') {
      finish = event.reason
    }
  }
  assert.match(text.toLowerCase(), /gemo\s+ready/, `reply text: ${JSON.stringify(text.slice(0, 80))}`)
  assert.equal(finish, 'stop')
  assert.ok(usage && usage.outputTokens > 0, 'provider reported usage')
  report(
    'stream-text',
    true,
    `ttft=${firstDeltaAt - startedAt}ms text=${JSON.stringify(text.trim().slice(0, 40))} reasoningChars=${reasoning.length} usage=${usage.inputTokens}/${usage.outputTokens}`,
  )
} catch (error) {
  report('stream-text', false, String(error?.message ?? error))
}

// 3. Tool round through runChat --------------------------------------------
try {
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
    const finalText = events.find((e) => e.type === 'stream.completed')?.rounds
    report('tool-round', true, `calls=${completed.length} executed=${executed.length} rounds=${finalText}`)
  }
} catch (error) {
  report('tool-round', false, String(error?.message ?? error))
}

// 4. Cancellation keeps partial text and stops -----------------------------
try {
  const controller = new AbortController()
  let partial = ''
  let stopped = false
  try {
    for await (const event of adapter.stream({
      model: MODEL,
      messages: [{ role: 'user', content: 'Write a long paragraph about the sea, at least 200 words.' }],
      signal: controller.signal,
    })) {
      if (event.type === 'text.delta') {
        partial += event.text
        if (partial.length >= 10) {
          controller.abort()
          stopped = true
        }
      }
    }
  } catch {
    // the adapter surfaces the abort as an error
  }
  assert.equal(stopped, true, 'abort happened after first text')
  assert.ok(partial.length >= 10, 'partial text kept')
  report('cancellation', true, `kept ${partial.length} chars after abort`)
} catch (error) {
  report('cancellation', false, String(error?.message ?? error))
}

// 5. Auth error is honest --------------------------------------------------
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
      signal: new AbortController().signal,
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
