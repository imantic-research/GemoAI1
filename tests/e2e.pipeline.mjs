#!/usr/bin/env node
import http from 'node:http'
import assert from 'node:assert/strict'
import { test } from 'node:test'

// Browser globals the services expect at module scope.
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
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const { openai: oa, reply: rp, coreExecutor: tl, view: vw, webPreview: wp } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const chunk = (delta, extra = {}) => ({
  id: 'chatcmpl-e2e',
  object: 'chat.completion.chunk',
  created: 1700000000,
  model: 'mock-e2e',
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra,
})

const writeSSE = (res, chunks) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  for (const item of chunks) res.write(`data: ${JSON.stringify(item)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

/** One server, two scripted rounds: (1) a tool call, (2) the final answer. */
const startProvider = async () => {
  const seen = { requests: [], authHeaders: [], toolMessages: 0 }
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    req.on('data', (part) => {
      raw += part
    })
    req.on('end', () => {
      const body = JSON.parse(raw || '{}')
      seen.requests.push(body)
      seen.authHeaders.push(req.headers.authorization ?? null)
      seen.toolMessages += (body.messages ?? []).filter((m) => m.role === 'tool').length
      const round = seen.requests.length

      if (round === 1) {
        writeSSE(res, [
          chunk({ role: 'assistant', content: '' }),
          chunk({ content: 'Let me write that file.' }),
          chunk({
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'memory_save',
                  arguments: '{"content":"e2e pipeline note: hello from the chat pipeline","category":"workflow"}',
                },
              },
            ],
          }),
          chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
          chunk({}, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } }),
        ])
        return
      }

      writeSSE(res, [
        chunk({ role: 'assistant', content: '' }),
        chunk({ content: 'Created ' }),
        chunk({ content: 'the note.' }),
        chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      ])
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    seen,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const collect = async (generator) => {
  const events = []
  for await (const event of generator) events.push(event)
  return events
}

const textOf = (events) =>
  events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
    .map((e) => e.delta.text)
    .join('')

const fold = (events) => {
  let reply = {
    id: 'm-e2e',
    role: 'assistant',
    createdAt: Date.now(),
    model: 'mock-e2e',
    prefix: true,
    status: 'streaming',
    blocks: [],
  }
  const indexes = new Map()
  for (const event of events) reply = rp.applyEvent(reply, event, Date.now(), indexes)
  return rp.settleReply(reply, 'done', Date.now())
}

test('chat → streaming → tool execution → final answer', async () => {
  const provider = await startProvider()
  const controller = new AbortController()
  const context = {
    id: 'e2e-provider',
    name: 'E2E provider',
    baseUrl: provider.baseUrl,
    kind: 'openai',
    apiKey: 'test-key-not-a-secret',
  }
  try {
    // ---------- round 1: the model answers with a tool call ----------
    const round1 = await collect(
      oa.streamOpenAIMessage(
        context,
        {
          model: 'mock-e2e',
          messages: [
            { role: 'system', content: 'You are a helpful agent.' },
            { role: 'user', content: 'Remember this note' },
          ],
        },
        controller.signal,
        { connectTimeoutMs: 5000 }
      )
    )

    assert.equal(provider.seen.authHeaders[0], 'Bearer test-key-not-a-secret')
    assert.equal(textOf(round1), 'Let me write that file.')

    const callEvent = round1.find((e) => e.type === 'agent_tool_calls')
    assert.ok(callEvent, 'the stream must surface the assembled tool call')
    // The adapter normalises the wire format into { id, name, arguments }.
    const call = callEvent.calls[0]
    assert.equal(call.name, 'memory_save')
    assert.equal(call.id, 'call_1')
    const args = JSON.parse(call.arguments)
    assert.equal(args.content, 'e2e pipeline note: hello from the chat pipeline')

    const usage = round1.find((e) => e.type === 'message_delta')?.usage
    assert.equal(usage?.output_tokens, 7)

    // ---------- the real executor runs the tool (v2 unified cycle) ----------
    const outcome = await tl.runToolCallCycle(
      { id: call.id, name: call.name, arguments: call.arguments },
      { provider: context, signal: controller.signal },
      {
        availability: { imageReady: false, connectedSources: new Set() },
        signal: controller.signal,
      }
    )
    assert.equal(outcome.kind, 'executed', 'the v2 cycle must execute the call')
    assert.equal(outcome.tool.name, 'memory_save')
    const result = outcome.result
    assert.equal(result.ok, true, `memory_save failed: ${result.output}`)

    // ---------- round 2: the tool result goes back to the provider ----------
    const round2 = await collect(
      oa.streamOpenAIMessage(
        context,
        {
          model: 'mock-e2e',
          messages: [
            { role: 'system', content: 'You are a helpful agent.' },
            { role: 'user', content: 'Remember this note' },
            {
              role: 'assistant',
              content: 'Let me write that file.',
              tool_calls: [
                {
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: call.arguments },
                },
              ],
            },
            { role: 'tool', tool_call_id: call.id, content: result.output },
          ],
        },
        controller.signal,
        { connectTimeoutMs: 5000 }
      )
    )

    assert.equal(provider.seen.toolMessages, 1, 'the provider must receive the tool result message')
    const final = fold(round2)
    assert.equal(final.status, 'done')
    assert.match(rp.getReplyText(final), /Created the note\./)
    assert.equal(rp.hasRenderableContent(final), true)

    // The same message renders as one text block in the view layer.
    const view = vw.buildReplyView(final, false)
    assert.ok(JSON.stringify(view).includes('the note'), 'the view must expose the final text')
  } finally {
    await provider.close()
  }
})

test('preview: a delivered project assembles into a runnable document', () => {
  const files = [
    {
      name: 'index.html',
      content: '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>hi</h1><script type="module" src="app.js"></script></body></html>',
    },
    { name: 'app.js', content: "document.querySelector('h1').textContent = 'preview ran'" },
    { name: 'style.css', content: 'h1 { color: red }' },
  ]
  assert.equal(wp.hasHtmlEntry(files), true)
  assert.equal(wp.isWebProject(files), true)

  const assembled = wp.assembleProjectDocument(files, undefined, 'run_e2e', { createBlobs: false })
  assert.ok(assembled, 'the preview engine must assemble a real project')
  assert.equal(assembled.entry, 'index.html')
  assert.deepEqual(assembled.missing, [], 'no local reference should be reported missing')
  // The module and the stylesheet are inlined/rewritten into the document itself.
  assert.match(assembled.doc, /preview ran/)
  assert.match(assembled.doc, /color: red/)
})

test('a mid-stream abort keeps what already arrived (Stop button behaviour)', async () => {
  const provider = await startProvider()
  const controller = new AbortController()
  const context = {
    id: 'e2e-provider',
    name: 'E2E provider',
    baseUrl: provider.baseUrl,
    kind: 'openai',
    apiKey: 'test-key-not-a-secret',
  }
  try {
    const received = []
    const generator = oa.streamOpenAIMessage(
      context,
      { model: 'mock-e2e', messages: [{ role: 'user', content: 'hi' }] },
      controller.signal,
      { connectTimeoutMs: 5000 }
    )
    for await (const event of generator) {
      received.push(event)
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        controller.abort()
      }
    }
    // Whatever arrived before the abort stays usable; the stream must terminate.
    assert.ok(received.length > 0)
    assert.ok(textOf(received).length > 0)
  } finally {
    await provider.close()
  }
})
