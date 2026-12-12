#!/usr/bin/env node
/**
 * Repro: "Recovering from an error" appears from the FIRST message even though
 * the model works. Replicates the EXACT first-message request shape that
 * buildOpenAIRequest produces (max_tokens + reasoning_effort variants) and runs
 * it through the app's real streamOpenAIMessage against the live provider.
 * Keys come from env; never printed.
 *
 *   GEMO_AUDIT_BASE=... GEMO_AUDIT_KEY=... GEMO_AUDIT_MODEL=... node scripts/repro-recovery.mjs
 */
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const BASE = process.env.GEMO_AUDIT_BASE
const KEY = process.env.GEMO_AUDIT_KEY
const MODEL = process.env.GEMO_AUDIT_MODEL
const SWEEP = process.env.GEMO_AUDIT_SWEEP === '1'
if (!BASE || !KEY || !MODEL) {
  console.error('GEMO_AUDIT_BASE / GEMO_AUDIT_KEY / GEMO_AUDIT_MODEL missing')
  process.exit(1)
}

const { openai: oa } = await (await import('./unit-build.mjs')).buildAndGet()
const context = { id: 'custom-repro', name: 'Repro', baseUrl: BASE, kind: 'openai', apiKey: KEY }

const systemPrompt = 'You are Gemo, a helpful assistant. Reply concisely.'
const messages = [
  { role: 'system', content: systemPrompt },
  { role: 'user', content: 'Say OK and nothing else.' },
]

const sampleTool = {
  type: 'function',
  function: {
    name: 'web_search',
    description: 'Search the web for information.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
}

const variants = [
  { id: 'A-thinking-off-effort-none', body: { reasoning_effort: 'none', max_tokens: 4096 } },
  { id: 'B-thinking-on-effort-high', body: { reasoning_effort: 'high', max_tokens: 4096 } },
  { id: 'C-no-effort', body: { max_tokens: 4096 } },
  { id: 'D-effort-none-max-32768', body: { reasoning_effort: 'none', max_tokens: 32768 } },
  { id: 'E-tools-declared', body: { reasoning_effort: 'none', max_tokens: 4096, tools: [sampleTool], tool_choice: 'auto' } },
]

const modelList = SWEEP
  ? (await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${KEY}` } }).then((r) => r.json())).data
      .map((m) => m.id)
      .filter(Boolean)
  : [MODEL]

const redact = (s) => String(s ?? '').replace(/sk-[A-Za-z0-9-_]+/g, 'sk-<REDACTED>')

for (const currentModel of modelList) {
  console.log(`\n=== MODEL: ${currentModel} ===`)
  for (const variant of variants) {
    const t0 = Date.now()
    let textLen = 0
    let thinkLen = 0
    let events = 0
    let stopReason = null
    try {
      const stream = oa.streamOpenAIMessage(
        context,
        { model: currentModel, messages, ...variant.body },
        new AbortController().signal,
        { thinking: variant.id.startsWith('B') ? 'keep' : 'block' }
      )
      for await (const event of stream) {
        events += 1
        if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') textLen += event.delta.text.length
          if (event.delta.type === 'thinking_delta') thinkLen += event.delta.thinking.length
        }
        if (event.type === 'message_delta') {
          stopReason = event.delta.stop_reason
        }
      }
      console.log(`[${variant.id}] OK ${Date.now() - t0}ms ev=${events} text=${textLen} think=${thinkLen} stop=${stopReason}`)
    } catch (error) {
      console.log(`[${variant.id}] ERROR ${Date.now() - t0}ms kind=${error?.kind ?? '?'} status=${error?.status ?? '?'} msg="${redact(error?.message).slice(0, 260)}"`)
    }
  }
}
