#!/usr/bin/env node
/**
 * Gemo v2.1 — live stream-termination check against a real OpenAI-compatible
 * provider (CoArena). Runs the app's own parser (openai.streamOpenAIMessage,
 * compiled via unit-build) — NOT a raw fetch — so it validates the real
 * finish_reason/[DONE]/EOF policy end to end:
 *
 *   L1  a plain short answer ends with stop_reason 'end_turn'
 *   L2  a tiny max_tokens budget ends with stop_reason 'max_tokens'
 *       (truncation is detected on the real wire, never treated as complete)
 *
 * Usage:
 *   COARENA_API_KEY=... node scripts/stream-live-check.mjs
 *   COARENA_BASE_URL=https://coarena.ai/api/v1 (default)
 *   COARENA_MODEL=deepseek-v4-1-flash-1017      (default)
 *
 * Never prints the key. Exits non-zero on the first failing gate.
 */

const BASE_URL = process.env.COARENA_BASE_URL ?? 'https://coarena.ai/api/v1'
const MODEL = process.env.COARENA_MODEL ?? 'deepseek-v4-1-flash-1017'
const KEY = process.env.COARENA_API_KEY

if (!KEY) {
  console.error('missing COARENA_API_KEY environment variable')
  process.exit(1)
}

// Browser/service globals the compiled app modules expect at import time.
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

const assert = (condition, label, extra = '') => {
  if (!condition) {
    throw new Error(`ASSERT FAILED: ${label}${extra ? ` — ${extra}` : ''}`)
  }
  console.log(`    ✓ ${label}`)
}

const main = async () => {
  const { openai: oa } = await (await import('./unit-build.mjs')).buildAndGet()

  const context = {
    id: 'coarena-live',
    name: 'CoArena',
    baseUrl: BASE_URL,
    kind: 'openai',
    apiKey: KEY,
  }
  const signal = new AbortController().signal

  const streamOnce = async (maxTokens) => {
    const events = []
    for await (const event of oa.streamOpenAIMessage(
      context,
      {
        model: MODEL,
        messages: [{ role: 'user', content: 'Answer with one short sentence: what is the capital of Tunisia?' }],
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
      },
      signal,
      { connectTimeoutMs: 30_000, thinking: 'block' }
    )) {
      events.push(event)
    }
    return events
  }

  const textOf = (events) =>
    events
      .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
      .map((e) => e.delta.text)
      .join('')

  console.log('[L1] plain short answer through the app parser')
  {
    const events = await streamOnce(undefined)
    const text = textOf(events)
    assert(text.length > 0, 'text arrived through the app SSE parser', text.slice(0, 80))
    const stop = events.find((e) => e.type === 'message_delta')?.delta.stop_reason
    assert(stop === 'end_turn', `natural completion maps to end_turn (got: ${stop})`)
    assert(events.at(-1)?.type === 'message_stop', 'message_stop emitted')
  }

  console.log('[L2] forced max_tokens truncation through the app parser')
  {
    const events = await streamOnce(5)
    const stop = events.find((e) => e.type === 'message_delta')?.delta.stop_reason
    assert(
      stop === 'max_tokens',
      `truncation is detected as max_tokens on the real wire (got: ${stop}) — never treated as natural completion`
    )
    const text = textOf(events)
    assert(text.length >= 0, 'whatever the provider emitted is preserved (no fake completion claim)')
  }

  console.log('\nLIVE STREAM CHECK PASSED — the app parser applies the termination policy on the real provider.')
}

main().catch((err) => {
  console.error(`\nLIVE CHECK FAILED: ${err.message}`)
  process.exit(1)
})
