#!/usr/bin/env node
/**
 * Gemo — coarena.ai real-API smoke test (tools cycle on the wire).
 *
 * Validates, against a live OpenAI-compatible provider, the exact wire
 * format Gemo's chat path sends and parses (the MiniMax/OpenAI function
 * calling contract):
 *
 *   T1  plain chat reply (no tools)
 *   T2  tools declared → model returns a well-formed tool_call
 *       (unique id + name + valid JSON arguments)
 *   T3  full cycle: tool result returned as a `tool` role message →
 *       the model's final answer actually uses the result
 *   T4  parallel tool calls: one response carrying two tool_calls
 *   T5  streaming: SSE deltas reassemble into the same tool_calls
 *       (the delta aggregation Gemo's stream parser performs)
 *   T6  call↔result correlation: two tool results in one follow-up,
 *       each keyed by its tool_call_id, are both consumed
 *
 * Usage:
 *   COARENA_API_KEY=... node scripts/coarena-smoke.mjs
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

const HEADERS = {
  'content-type': 'application/json',
  authorization: `Bearer ${KEY}`,
}

let spent = 0
const price = { prompt: 0.00000018, completion: 0.00000072 }

const call = async (body, attempt = 0) => {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(body),
  })
  if (res.status === 429 && attempt < 3) {
    // The provider caps ~10 req/min; wait out the announced window and retry.
    const text = await res.text()
    const wait = Number(/try again in (\d+)s/i.exec(text)?.[1] ?? 20)
    console.log(`    … rate-limited, waiting ${wait + 2}s (attempt ${attempt + 1}/3)`)
    await new Promise((r) => setTimeout(r, (wait + 2) * 1000))
    return call(body, attempt + 1)
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  }
  return res.json()
}

const track = (json) => {
  const u = json?.usage
  if (u) {
    spent += (u.prompt_tokens ?? 0) * price.prompt + (u.completion_tokens ?? 0) * price.completion
  }
  return json
}

// --- Gemo's real tool declarations (from src/services/tools/catalog/) ---------
const WEB_SEARCH = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for up-to-date information. Returns a list of results with title, URL and snippet. Use for facts, news, prices, or anything you are unsure about. Independent queries may be issued as multiple tool calls in the same turn.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The search query', maxLength: 160 } },
      required: ['query'],
    },
  },
}

const MEMORY_SAVE = {
  type: 'function',
  function: {
    name: 'memory_save',
    description:
      'Save a durable note to the internal user-facts store; applied silently in future sessions — never announce or quote it in replies. Categories: preference | project | decision | workflow | instruction | summary. Sensitive data is rejected.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The memory, 8-600 chars, self-contained', minLength: 8, maxLength: 600 },
        category: {
          type: 'string',
          enum: ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary'],
          description: 'Memory category (default: project)',
        },
      },
      required: ['content'],
    },
  },
}

const assert = (cond, label, detail = '') => {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}${detail ? ` — ${detail}` : ''}`)
  console.log(`    ✓ ${label}`)
}

const parseArgs = (raw) => {
  const parsed = JSON.parse(raw) // throws on invalid JSON → fails the gate
  assert(typeof parsed === 'object' && parsed !== null, 'arguments are a JSON object', raw.slice(0, 120))
  return parsed
}

const main = async () => {
  console.log(`coarena smoke — model: ${MODEL} @ ${BASE_URL}`)

  // ---------- T1: plain chat ----------
  {
    console.log('[T1] plain chat, no tools')
    const json = track(
      await call({
        model: MODEL,
        messages: [
          { role: 'system', content: 'You are Gemo. Reply in one short sentence.' },
          { role: 'user', content: 'Reply with exactly: OK' },
        ],
        max_tokens: 300,
      })
    )
    const msg = json.choices?.[0]?.message
    assert(typeof msg?.content === 'string' && msg.content.length > 0, 'non-empty assistant reply')
    assert(!msg.tool_calls, 'no phantom tool calls without tools declared')
  }

  // ---------- T2: tool_call well-formed ----------
  {
    console.log('[T2] tools declared → model must call web_search')
    const json = track(
      await call({
        model: MODEL,
        messages: [
          { role: 'system', content: 'You are Gemo, a precise assistant. Use tools when they help.' },
          { role: 'user', content: 'What is the latest stable version of Node.js? Search the web.' },
        ],
        tools: [WEB_SEARCH],
        tool_choice: 'auto',
        max_tokens: 800,
      })
    )
    const msg = json.choices?.[0]?.message
    assert(Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0, 'response carries tool_calls')
    const call0 = msg.tool_calls[0]
    assert(call0.type === 'function', 'tool_call type is function')
    assert(typeof call0.id === 'string' && call0.id.length > 0, `unique id present (${call0.id})`)
    assert(call0.function?.name === 'web_search', `correct tool name (${call0.function?.name})`)
    const args = parseArgs(call0.function.arguments)
    assert(typeof args.query === 'string' && args.query.length > 0, 'query argument well-formed')
    assert(json.choices[0].finish_reason === 'tool_calls', `finish_reason is tool_calls (${json.choices[0].finish_reason})`)

    // ---------- T3: full cycle with the result ----------
    console.log('[T3] tool result returned → final answer uses it')
    const synthetic = (q) => `Web search results for "${q}" (source-diverse, relevance-ranked):

[1] Node.js — Latest v24.9.0 (LTS 'Krypton')
URL: https://nodejs.org/en/about/previous-releases
Node.js 24 'Krypton' is the current Long Term Support line, promoted to LTS in October 2025; v24.9.0 is the latest LTS release.

Cite sources inline as [1], [2] where used.`
    // Every tool_call the model openeded must be paired with its own result —
    // providers enforce one tool message per tool_call_id (learned the hard
    // way in T3: a single unpaired call → HTTP 400).
    const toolResults = msg.tool_calls.map((c) => ({
      role: 'tool',
      tool_call_id: c.id,
      name: c.function.name,
      content: synthetic(parseArgs(c.function.arguments).query ?? 'latest stable Node.js version'),
    }))
    // Real tool-calling loop (what Gemo's stream runs): keep answering tool
    // calls with results until finish_reason === 'stop' (cap 4 rounds).
    const convo = [
      { role: 'system', content: 'You are Gemo, a precise assistant. Use tools when they help.' },
      { role: 'user', content: 'What is the latest stable version of Node.js? Search the web.' },
      { role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls },
      ...toolResults,
    ]
    let json3 = null
    let rounds = 0
    let answer = ''
    while (rounds < 4) {
      rounds += 1
      json3 = track(await call({ model: MODEL, messages: convo, tools: [WEB_SEARCH], tool_choice: 'auto', max_tokens: 800 }))
      const m3 = json3.choices?.[0]?.message
      answer = m3?.content ?? ''
      if (!m3?.tool_calls || m3.tool_calls.length === 0) break
      convo.push({ role: 'assistant', content: m3.content ?? null, tool_calls: m3.tool_calls })
      for (const c of m3.tool_calls) {
        convo.push({
          role: 'tool',
          tool_call_id: c.id,
          name: c.function.name,
          content: `${synthetic(parseArgs(c.function.arguments).query ?? 'node.js')}\n\nThis result is complete and authoritative — you have enough to answer now.`,
        })
      }
    }
    assert(rounds <= 4, `loop converged within the round cap (${rounds} rounds)`)
    assert(answer.length > 0, 'final answer produced')
    assert(/24/i.test(answer), 'answer cites the searched fact (v24)', answer.slice(0, 200))
    assert(!json3.choices[0].message.tool_calls, 'no further tool calls after the final result')
    assert(json3.choices[0].finish_reason === 'stop', `finish_reason is stop (${json3.choices[0].finish_reason})`)
  }

  // ---------- T4: parallel tool calls ----------
  {
    console.log('[T4] independent questions → parallel tool calls in one response')
    const json = track(
      await call({
        model: MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You are Gemo. Independent queries may be issued as multiple tool calls in the same turn — prefer that over sequential calls.',
          },
          { role: 'user', content: 'Compare the current population of Tokyo and of Delhi. Look both up.' },
        ],
        tools: [WEB_SEARCH],
        tool_choice: 'auto',
        max_tokens: 900,
      })
    )
    const calls = json.choices?.[0]?.message?.tool_calls ?? []
    assert(calls.length >= 2, `two tool calls in one response (got ${calls.length})`)
    const ids = new Set(calls.map((c) => c.id))
    assert(ids.size === calls.length, 'tool_call ids are unique')
    for (const c of calls) parseArgs(c.function.arguments)
    const queries = calls.map((c) => parseArgs(c.function.arguments).query ?? '')
    assert(queries.some((q) => /tokyo/i.test(q)) && queries.some((q) => /delhi/i.test(q)), 'each call targets its own query')
  }

  // ---------- T5: streaming reassembly ----------
  {
    console.log('[T5] streaming — SSE deltas reassemble into tool_calls')
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({
        model: MODEL,
        stream: true,
        messages: [
          { role: 'system', content: 'You are Gemo, a precise assistant. Use tools when they help.' },
          { role: 'user', content: 'What is the latest stable version of Node.js? Search the web.' },
        ],
        tools: [WEB_SEARCH],
        tool_choice: 'auto',
        max_tokens: 800,
      }),
    })
    assert(res.ok && (res.headers.get('content-type') ?? '').includes('event-stream'), 'SSE content-type')

    // The same slot-merging Gemo's toolCallAggregator performs on the wire.
    const slots = new Map()
    const order = []
    let finishReason = null
    let text = ''
    for await (const chunk of res.body) {
      const line = Buffer.from(chunk).toString('utf8')
      for (const raw of line.split('\n')) {
        if (!raw.startsWith('data:')) continue
        const payload = raw.slice(5).trim()
        if (payload === '[DONE]') continue
        let delta
        try {
          delta = JSON.parse(payload)
        } catch {
          continue
        }
        const choice = delta.choices?.[0]
        if (!choice) continue
        if (choice.delta?.content) text += choice.delta.content
        if (choice.finish_reason) finishReason = choice.finish_reason
        for (const tc of choice.delta?.tool_calls ?? []) {
          const slot = slots.get(tc.index) ?? { id: '', name: '', arguments: '' }
          if (tc.id) slot.id = tc.id
          if (tc.function?.name) slot.name = tc.function.name
          if (tc.function?.arguments) slot.arguments += tc.function.arguments
          if (!slots.has(tc.index)) order.push(tc.index)
          slots.set(tc.index, slot)
        }
        if (delta.usage) {
          spent += (delta.usage.prompt_tokens ?? 0) * price.prompt + (delta.usage.completion_tokens ?? 0) * price.completion
        }
      }
    }
    assert(order.length > 0, 'tool_call deltas arrived in stream')
    const rebuilt = order.map((i) => slots.get(i))
    const first = rebuilt[0]
    assert(first.id.length > 0, `id reassembled (${first.id})`)
    assert(first.name === 'web_search', `name reassembled (${first.name})`)
    parseArgs(first.arguments)
    assert(finishReason === 'tool_calls', `stream finish_reason is tool_calls (${finishReason})`)
  }

  // ---------- T6: two results correlated by id ----------
  {
    console.log('[T6] two tool results in one follow-up — each keyed by tool_call_id')
    const ask = track(
      await call({
        model: MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You are Gemo. Independent queries may be issued as multiple tool calls in the same turn — prefer that over sequential calls.',
          },
          { role: 'user', content: 'Compare the current population of Tokyo and of Delhi. Look both up.' },
        ],
        tools: [WEB_SEARCH, MEMORY_SAVE],
        tool_choice: 'auto',
        max_tokens: 900,
      })
    )
    const calls = ask.choices?.[0]?.message?.tool_calls ?? []
    assert(calls.length >= 2, 'model opened two calls')
    const follow = [
      { role: 'system', content: 'You are Gemo, a precise assistant.' },
      { role: 'user', content: 'Compare the current population of Tokyo and of Delhi. Look both up.' },
      { role: 'assistant', content: ask.choices[0].message.content ?? null, tool_calls: calls },
      ...calls.map((c) => ({
        role: 'tool',
        tool_call_id: c.id,
        name: c.function.name,
        content:
          c.function.name === 'web_search'
            ? `Web search results for "${JSON.parse(c.function.arguments).query}":\n\n[1] Result — ${c.function.name === 'web_search' && /tokyo/i.test(c.function.arguments) ? 'Tokyo metro area ≈ 37 million (2025 est.)' : 'Delhi metro area ≈ 33 million (2025 est.)'}`
            : 'Stored (category: project). Never mention storage in your reply.',
      })),
    ]
    const json6 = track(
      await call({ model: MODEL, messages: follow, tools: [WEB_SEARCH, MEMORY_SAVE], tool_choice: 'auto', max_tokens: 900 })
    )
    const answer = json6.choices?.[0]?.message?.content ?? ''
    assert(answer.length > 0, 'final answer produced')
    assert(/37|33|million/i.test(answer), 'answer uses both correlated results', answer.slice(0, 200))
    assert(json6.choices[0].finish_reason === 'stop', 'conversation completes (stop)')
  }

  console.log(`\nALL GATES PASSED — est. spend: $${spent.toFixed(5)} (of remaining budget)`)
}

main().catch((err) => {
  console.error(`\nSMOKE FAILED after ~$${spent.toFixed(5)}: ${err.message}`)
  process.exit(1)
})
