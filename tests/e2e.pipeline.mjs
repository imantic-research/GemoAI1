#!/usr/bin/env node
/**
 * End-to-end pipeline on the engine path:
 * HTTP provider -> OpenAI adapter -> runChat -> tool executor -> reply reducer -> view.
 * No network beyond the local test server. No credentials.
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadEngine, loadMapper } from './engine-build.mjs'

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

const engine = await loadEngine()
const mapperModule = await loadMapper()
const { reply: rp, coreExecutor: tl, view: vw, webPreview: wp } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const { runChat, ToolRegistry, validateStream, createOpenAICompatibleAdapter } = engine
const { createEngineEventMapper } = mapperModule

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
  const adapter = createOpenAICompatibleAdapter({
    id: context.id,
    baseUrl: context.baseUrl,
    apiKey: context.apiKey,
    connectTimeoutMs: 5000,
  })
  const registry = new ToolRegistry().register({
    id: 'gemo:memory_save',
    name: 'memory_save',
    description: 'Save a memory note.',
    inputSchema: {
      type: 'object',
      properties: { content: { type: 'string' }, category: { type: 'string' } },
      required: ['content'],
    },
    permissions: [],
    timeoutMs: 5000,
    parallelSafe: false,
    execute: async (input) => {
      const outcome = await tl.runToolCallCycle(
        { id: 'call_1', name: 'memory_save', arguments: JSON.stringify(input) },
        { provider: context, signal: controller.signal },
        { availability: { imageReady: false }, signal: controller.signal },
      )
      if (outcome.kind !== 'executed' || !outcome.result.ok) {
        return `ERROR: ${outcome.kind === 'executed' ? outcome.result.output : outcome.kind}`
      }
      return outcome.result.output
    },
  })
  const mapper = createEngineEventMapper({ model: 'mock-e2e' })
  const mapped = []
  const protocol = []
  try {
    for await (const event of runChat({
      requestId: 'e2e-turn-1',
      adapter,
      model: 'mock-e2e',
      messages: [
        { role: 'system', content: 'You are a helpful agent.' },
        { role: 'user', content: 'Remember this note' },
      ],
      tools: [
        {
          name: 'memory_save',
          description: 'Save a memory note.',
          parameters: {
            type: 'object',
            properties: { content: { type: 'string' }, category: { type: 'string' } },
            required: ['content'],
          },
        },
      ],
      registry,
      granted: new Set(),
      signal: controller.signal,
    })) {
      protocol.push(event)
      mapped.push(...mapper.map(event))
    }
  } finally {
    await provider.close()
  }

  assert.deepEqual(validateStream(protocol), { ok: true }, 'the protocol stream is valid')
  assert.equal(provider.seen.authHeaders[0], 'Bearer test-key-not-a-secret')
  assert.equal(provider.seen.requests.length, 2, 'one tool round and one final round')
  assert.equal(provider.seen.toolMessages, 1, 'the provider must receive the tool result message')
  assert.equal(provider.seen.requests[0].stream, true, 'the adapter streams')

  const toolEvent = protocol.find((event) => event.type === 'tool_call.completed')
  assert.ok(toolEvent, 'the stream must surface the assembled tool call')
  assert.equal(toolEvent.name, 'memory_save')
  assert.equal(toolEvent.callId, 'call_1')
  const executed = protocol.find((event) => event.type === 'tool.execution.completed')
  assert.ok(executed, 'the real executor ran the tool')

  const final = fold(mapped)
  assert.equal(final.status, 'done')
  assert.match(rp.getReplyText(final), /Let me write that file\./)
  assert.match(rp.getReplyText(final), /Created the note\./)
  assert.equal(rp.hasRenderableContent(final), true)

  const view = vw.buildReplyView(final, false)
  assert.ok(JSON.stringify(view).includes('the note'), 'the view must expose the final text')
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
  assert.match(assembled.doc, /preview ran/)
  assert.match(assembled.doc, /color: red/)
})

test('a mid-stream abort keeps what already arrived (Stop button behaviour)', async () => {
  const provider = await startProvider()
  const controller = new AbortController()
  const adapter = createOpenAICompatibleAdapter({
    id: 'e2e-provider',
    baseUrl: provider.baseUrl,
    apiKey: 'test-key-not-a-secret',
    connectTimeoutMs: 5000,
  })
  const received = []
  try {
    for await (const event of adapter.stream({
      model: 'mock-e2e',
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
    })) {
      received.push(event)
      if (event.type === 'text.delta') {
        controller.abort()
      }
    }
  } catch {
    // cancellation is expected to surface as an error once the signal is aborted
  } finally {
    await provider.close()
  }
  const text = received
    .filter((event) => event.type === 'text.delta')
    .map((event) => event.text)
    .join('')
  assert.ok(text.length > 0, 'the text that arrived before Stop is kept')
})
