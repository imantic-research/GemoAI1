#!/usr/bin/env node
/**
 * Tests for the rebuilt engine core: SSE decoding, stream protocol, tool
 * validation and execution, provider adapter, and the chat loop.
 *
 * The provider is a local HTTP server with a scripted response. No network
 * and no real credentials are used.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { loadEngine } from './engine-build.mjs'

const engine = await loadEngine()
const {
  SseDecoder,
  STREAM_PROTOCOL_VERSION,
  validateStream,
  validateStreamEvent,
  ToolRegistry,
  executeToolCalls,
  parseToolArguments,
  validateAgainstSchema,
  prepareContext,
  createOpenAICompatibleAdapter,
  createAnthropicAdapter,
  runChat,
  textOf,
  isCompleted,
} = engine

const collect = async (iterable) => {
  const events = []
  for await (const event of iterable) events.push(event)
  return events
}

const signal = () => new AbortController().signal

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

test('SSE: decodes a UTF-8 character split across two chunks', () => {
  const decoder = new SseDecoder()
  const bytes = new TextEncoder().encode('data: {"t":"مرحبا"}\n\n')
  const cut = 14 // inside the Arabic text
  assert.deepEqual(decoder.push(bytes.slice(0, cut)), [])
  const frames = decoder.push(bytes.slice(cut))
  assert.equal(frames.length, 1)
  assert.equal(frames[0].data, '{"t":"مرحبا"}')
})

test('SSE: CRLF, lone CR and multi-line data follow the spec', () => {
  const decoder = new SseDecoder()
  const frames = decoder.pushText('event: x\r\ndata: a\rdata: b\n\r\n')
  assert.equal(frames.length, 1)
  assert.equal(frames[0].event, 'x')
  assert.equal(frames[0].data, 'a\nb')
})

test('SSE: comments are ignored and a pending event is dispatched at clean EOF', () => {
  const decoder = new SseDecoder()
  assert.deepEqual(decoder.pushText(': keep-alive\n\ndata: {"a":1}\n'), [])
  const final = decoder.end()
  assert.equal(final.length, 1)
  assert.equal(final[0].data, '{"a":1}')
})

test('SSE: an abrupt EOF drops the half line', () => {
  const decoder = new SseDecoder()
  decoder.pushText('data: {"a":1}\n\n')
  decoder.pushText('data: {"trunc')
  assert.deepEqual(decoder.endAbrupt(), [])
})

// ---------------------------------------------------------------------------
// Protocol
// ---------------------------------------------------------------------------

test('protocol: a valid stream passes validation', () => {
  const events = [
    { type: 'request.accepted', requestId: 'r1', seq: 1, at: 1 },
    { type: 'stream.started', requestId: 'r1', seq: 2, at: 2, protocol: STREAM_PROTOCOL_VERSION, model: 'm' },
    { type: 'message.started', requestId: 'r1', seq: 3, at: 3, messageId: 'a' },
    { type: 'text.delta', requestId: 'r1', seq: 4, at: 4, messageId: 'a', text: 'hi' },
    { type: 'message.completed', requestId: 'r1', seq: 5, at: 5, messageId: 'a', stopReason: 'end_turn', text: 'hi' },
    { type: 'stream.completed', requestId: 'r1', seq: 6, at: 6, rounds: 1 },
  ]
  assert.deepEqual(validateStream(events), { ok: true })
})

test('protocol: gaps, a second terminal event and events after it are rejected', () => {
  const bad = [
    { type: 'request.accepted', requestId: 'r1', seq: 1, at: 1 },
    { type: 'stream.completed', requestId: 'r1', seq: 3, at: 2, rounds: 1 },
    { type: 'stream.failed', requestId: 'r1', seq: 4, at: 3, code: 'internal', message: 'x', retryable: false },
  ]
  const result = validateStream(bad)
  assert.equal(result.ok, false)
  assert.ok(result.issues.some((issue) => issue.includes('expected seq 2')))
  assert.ok(result.issues.some((issue) => issue.includes('after a terminal event')))
})

test('protocol: unknown event types and missing fields are rejected', () => {
  assert.equal(validateStreamEvent({ type: 'nope', requestId: 'r', seq: 1, at: 1 }).ok, false)
  const missing = validateStreamEvent({ type: 'text.delta', requestId: 'r', seq: 1, at: 1 })
  assert.equal(missing.ok, false)
  assert.ok(missing.issues.some((issue) => issue.includes('messageId')))
})

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

test('tools: invalid JSON arguments are rejected, not guessed', () => {
  const parsed = parseToolArguments('{"q": "unclosed')
  assert.equal(parsed.ok, false)
})

test('tools: schema validation reports missing, wrong type and unknown fields', () => {
  const issues = validateAgainstSchema(
    { query: 5, extra: true },
    {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'integer' } },
      required: ['query', 'limit'],
      additionalProperties: false,
    },
  )
  assert.ok(issues.some((issue) => issue.includes('query: expected string')))
  assert.ok(issues.some((issue) => issue.includes('limit: required field is missing')))
  assert.ok(issues.some((issue) => issue.includes('extra: unknown field')))
})

test('tools: the registry refuses duplicate ids and names', () => {
  const registry = new ToolRegistry()
  const tool = {
    id: 't1',
    name: 'echo',
    description: 'echo',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 100,
    parallelSafe: true,
    execute: async () => 'ok',
  }
  registry.register(tool)
  assert.throws(() => registry.register({ ...tool, name: 'other' }), /Duplicate tool id/)
  assert.throws(() => registry.register({ ...tool, id: 't2' }), /Duplicate tool name/)
})

test('tools: executor rejects unknown tools, missing permissions and bad arguments', async () => {
  const registry = new ToolRegistry().register({
    id: 't1',
    name: 'write',
    description: 'write',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    permissions: ['write'],
    timeoutMs: 100,
    parallelSafe: false,
    execute: async () => 'written',
  })
  const results = await executeToolCalls(
    [
      { callId: 'c1', name: 'missing', arguments: '{}' },
      { callId: 'c2', name: 'write', arguments: '{"text":"x"}' },
      { callId: 'c3', name: 'write', arguments: '{"nope":1}' },
    ],
    { registry, signal: signal(), granted: new Set(['read']) },
  )
  assert.equal(results.length, 3)
  assert.equal(results[0].status, 'rejected')
  assert.equal(results[1].status, 'rejected')
  assert.match(results[1].message, /Permission denied/)
  assert.equal(results[2].status, 'rejected')
  assert.equal(results[0].callId, 'c1')
  assert.equal(results[2].callId, 'c3')
})

test('tools: a timeout is an explicit failure, never a success', async () => {
  const registry = new ToolRegistry().register({
    id: 'slow',
    name: 'slow',
    description: 'slow',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 40,
    parallelSafe: true,
    execute: () => new Promise(() => {}),
  })
  const [result] = await executeToolCalls([{ callId: 'c1', name: 'slow', arguments: '{}' }], {
    registry,
    signal: signal(),
    granted: new Set(),
  })
  assert.equal(result.status, 'timeout')
  assert.equal(result.output, '')
})

test('tools: parallel-safe calls keep declaration order and one result each', async () => {
  const make = (name, delay) => ({
    id: name,
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 500,
    parallelSafe: true,
    execute: async () => {
      await new Promise((resolve) => setTimeout(resolve, delay))
      return name
    },
  })
  const registry = new ToolRegistry().register(make('a', 40)).register(make('b', 5))
  const results = await executeToolCalls(
    [
      { callId: '1', name: 'a', arguments: '{}' },
      { callId: '2', name: 'b', arguments: '{}' },
    ],
    { registry, signal: signal(), granted: new Set() },
  )
  assert.deepEqual(results.map((result) => result.callId), ['1', '2'])
  assert.deepEqual(results.map((result) => result.output), ['a', 'b'])
})

// ---------------------------------------------------------------------------
// Context budget
// ---------------------------------------------------------------------------

test('context: history is dropped whole and tool results are truncated', () => {
  const estimate = (text) => Math.ceil(text.length / 4)
  const history = Array.from({ length: 10 }, (_, index) => ({
    role: 'user',
    content: `message ${index} ${'x'.repeat(200)}`,
  }))
  const prepared = prepareContext({
    system: 'system',
    history,
    userMessage: { role: 'user', content: 'now' },
    tools: [{ name: 't', description: 'd', parameters: { type: 'object' } }],
    limits: { contextWindow: 120, outputReserve: 20, maxToolResultChars: 10 },
    estimate,
  })
  assert.ok(prepared.report.droppedHistoryMessages > 0)
  assert.ok(prepared.report.estimatedInputTokens <= 100)
  assert.equal(prepared.report.estimated, true)
  assert.equal(prepared.messages.at(-1).content, 'now')

  const truncated = prepareContext({
    history: [{ role: 'tool', content: 'y'.repeat(100), toolCallId: 'c1' }],
    userMessage: { role: 'user', content: 'q' },
    limits: { contextWindow: 10_000, outputReserve: 0, maxToolResultChars: 10 },
    estimate,
  })
  assert.equal(truncated.report.truncatedToolResults, 1)
  assert.match(truncated.messages[0].content, /tool result truncated/)
})

// ---------------------------------------------------------------------------
// Provider adapter (local HTTP server)
// ---------------------------------------------------------------------------

const startServer = async (handler) => {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('provider: assembles text, tool-call deltas and usage from SSE', async () => {
  const server = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const frames = [
      { choices: [{ delta: { role: 'assistant', content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":' } },
              ],
            },
          },
        ],
      },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } },
    ]
    for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
  try {
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: server.baseUrl,
      apiKey: 'test-key',
      fetchImpl: fetch,
      connectTimeoutMs: 2000,
      idleTimeoutMs: 2000,
    })
    const events = await collect(
      adapter.stream({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: signal(),
      }),
    )
    assert.equal(events.filter((event) => event.type === 'text.delta').map((event) => event.text).join(''), 'Hello')
    const args = events
      .filter((event) => event.type === 'tool_call.delta')
      .map((event) => event.argumentsDelta ?? '')
      .join('')
    assert.equal(args, '{"q":"x"}')
    assert.deepEqual(events.at(-1), { type: 'finish', reason: 'tool_calls' })
    assert.ok(events.some((event) => event.type === 'usage' && event.usage.inputTokens === 11))
  } finally {
    await server.close()
  }
})

test('provider: an HTTP error becomes a normalized EngineError', async () => {
  const server = await startServer((req, res) => {
    res.writeHead(429, { 'content-type': 'application/json' })
    res.end('{"error":{"message":"slow down"}}')
  })
  try {
    const adapter = createOpenAICompatibleAdapter({
      baseUrl: server.baseUrl,
      apiKey: 'test-key',
      connectTimeoutMs: 2000,
    })
    await assert.rejects(
      collect(adapter.stream({ model: 'm', messages: [], signal: signal() })),
      (error) => error.code === 'rate_limit' && error.retryable === true,
    )
  } finally {
    await server.close()
  }
})

test('engine: a provider HTTP failure keeps its status in stream.failed', async () => {
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* () {
      throw new engine.EngineError('protocol', 'registry.ollama.ai/library/phi3.5:latest does not support tools', { status: 400 })
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-status',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      signal: signal(),
    }),
  )
  const failed = events.find((event) => event.type === 'stream.failed')
  assert.ok(failed)
  assert.equal(failed.status, 400)
  assert.equal(failed.code, 'protocol')
})

// ---------------------------------------------------------------------------
// Chat engine
// ---------------------------------------------------------------------------

const scriptedAdapter = (script) => ({
  id: 'scripted',
  capabilities: () => ({
    streaming: true,
    toolCalling: true,
    parallelToolCalls: true,
    vision: false,
    structuredOutput: false,
    reasoning: false,
    usageReporting: true,
  }),
  stream: async function* (request) {
    const round = script[request.messages.filter((message) => message.role === 'assistant').length]
    if (!round) throw new Error('script exhausted')
    for (const event of round) yield event
  },
})

test('engine: a tool round feeds the result back and finishes with one terminal event', async () => {
  const registry = new ToolRegistry().register({
    id: 'lookup',
    name: 'lookup',
    description: 'lookup',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    permissions: ['read'],
    timeoutMs: 200,
    parallelSafe: true,
    execute: async (input) => `result for ${input.q}`,
  })
  const adapter = scriptedAdapter([
    [
      { type: 'text.delta', text: 'Checking.' },
      { type: 'tool_call.delta', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{"q":"x"}' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
      { type: 'finish', reason: 'tool_calls' },
    ],
    [
      { type: 'text.delta', text: 'The answer is 42.' },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 6 } },
      { type: 'finish', reason: 'stop' },
    ],
  ])
  const events = await collect(
    runChat({
      requestId: 'req-1',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'question' }],
      tools: registry.specs(),
      registry,
      granted: new Set(['read']),
      signal: signal(),
      newMessageId: (() => {
        let n = 0
        return () => `m${++n}`
      })(),
    }),
  )
  assert.deepEqual(validateStream(events), { ok: true })
  assert.equal(isCompleted(events), true)
  assert.equal(textOf(events), 'Checking.The answer is 42.')
  const toolDone = events.find((event) => event.type === 'tool.execution.completed')
  assert.equal(toolDone.output, 'result for x')
  const usage = events.filter((event) => event.type === 'usage.updated').at(-1)
  assert.deepEqual(usage.usage, { inputTokens: 30, outputTokens: 11 })
  assert.equal(usage.estimated, false)
  assert.equal(events.filter((event) => event.type === 'stream.completed').length, 1)
})

test('engine: a failed tool is reported to the model as an error, not a success', async () => {
  const registry = new ToolRegistry().register({
    id: 'boom',
    name: 'boom',
    description: 'boom',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 200,
    parallelSafe: true,
    execute: async () => {
      throw new Error('exploded')
    },
  })
  const seen = []
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* (request) {
      seen.push(request.messages)
      if (seen.length === 1) {
        yield { type: 'tool_call.delta', index: 0, id: 'c1', name: 'boom', argumentsDelta: '{}' }
        yield { type: 'finish', reason: 'tool_calls' }
      } else {
        yield { type: 'text.delta', text: 'It failed.' }
        yield { type: 'finish', reason: 'stop' }
      }
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-2',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'go' }],
      registry,
      granted: new Set(),
      signal: signal(),
    }),
  )
  assert.deepEqual(validateStream(events), { ok: true })
  const failed = events.find((event) => event.type === 'tool.execution.failed')
  assert.equal(failed.code, 'tool_failed')
  const toolMessage = seen[1].find((message) => message.role === 'tool')
  assert.match(toolMessage.content, /^ERROR: exploded/)
})

test('engine: identical tool calls beyond the limit are refused with tool_duplicate', async () => {
  let runs = 0
  const registry = new ToolRegistry().register({
    id: 'same',
    name: 'same',
    description: 'same',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 200,
    parallelSafe: true,
    execute: async () => {
      runs += 1
      return `run ${runs}`
    },
  })
  const seen = []
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* (request) {
      seen.push(request.messages)
      yield { type: 'tool_call.delta', index: 0, id: `c${seen.length}`, name: 'same', argumentsDelta: '{}' }
      yield { type: 'finish', reason: 'tool_calls' }
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-dup',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'loop' }],
      registry,
      granted: new Set(),
      signal: signal(),
      maxToolRounds: 4,
      maxRepeatedToolCalls: 3,
    }),
  )
  assert.deepEqual(validateStream(events), { ok: true })
  assert.equal(runs, 3, 'the identical call runs at most three times')
  const duplicates = events.filter(
    (event) => event.type === 'tool.execution.failed' && event.code === 'tool_duplicate',
  )
  assert.equal(duplicates.length, 1, 'the fourth identical call is refused explicitly')
  assert.match(duplicates[0].message, /Duplicate tool call refused/)
  const lastRound = seen.at(-1)
  assert.ok(
    lastRound.some((message) => message.role === 'tool' && /^ERROR: Duplicate tool call refused/.test(message.content ?? '')),
    'the refusal is returned to the model, not hidden',
  )
})

test('engine: abort that ends the stream cleanly still ends as cancelled', async () => {
  const controller = new AbortController()
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* () {
      yield { type: 'text.delta', text: 'partial' }
      controller.abort()
      // A cancelled reader resolves done without throwing and without finish.
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-cancel-clean',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'go' }],
      signal: controller.signal,
    }),
  )
  assert.equal(events.some((event) => event.type === 'stream.completed'), false)
  assert.equal(events.some((event) => event.type === 'stream.failed'), false)
  assert.equal(events.filter((event) => event.type === 'stream.cancelled').length, 1)
})

test('engine: cancellation ends with stream.cancelled and no completion', async () => {
  const controller = new AbortController()
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* () {
      yield { type: 'text.delta', text: 'partial' }
      controller.abort()
      yield { type: 'text.delta', text: 'more' }
      yield { type: 'finish', reason: 'stop' }
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-3',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'go' }],
      signal: controller.signal,
    }),
  )
  assert.deepEqual(validateStream(events), { ok: true })
  assert.equal(events.at(-1).type, 'stream.cancelled')
  assert.equal(isCompleted(events), false)
})

test('engine: a provider failure ends with stream.failed, never a completion', async () => {
  const adapter = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: true,
      vision: false,
      structuredOutput: false,
      reasoning: false,
      usageReporting: true,
    }),
    stream: async function* () {
      yield { type: 'text.delta', text: 'half' }
      throw new Error('connection lost')
    },
  }
  const events = await collect(
    runChat({
      requestId: 'req-4',
      adapter,
      model: 'm',
      messages: [{ role: 'user', content: 'go' }],
      signal: signal(),
    }),
  )
  assert.deepEqual(validateStream(events), { ok: true })
  assert.equal(events.at(-1).type, 'stream.failed')
  assert.equal(isCompleted(events), false)
  assert.equal(textOf(events), 'half')
})

// ---------------------------------------------------------------------------
// Provider cancellation: no infinite wait, body closed, lock released
// ---------------------------------------------------------------------------

/** A streaming response that sends some frames and then stays open forever. */
const hangingSseResponse = (frames) => {
  const encoder = new TextEncoder()
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      // Never closes — only cancellation can end it.
    },
    cancel() {
      cancelled = true
    },
  })
  return {
    response: new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }),
    stream,
    wasCancelled: () => cancelled,
  }
}

const within = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
  ])

test('provider cancellation: abort mid-stream ends promptly and cancels the body', async () => {
  const { response, stream, wasCancelled } = hangingSseResponse([
    'data: {"choices":[{"delta":{"content":"hello world"}}]}\n\n',
  ])
  const adapter = createOpenAICompatibleAdapter({
    baseUrl: 'https://provider.example/v1',
    apiKey: 'k',
    fetchImpl: async () => response,
  })
  const controller = new AbortController()
  const events = []
  const run = (async () => {
    for await (const event of adapter.stream({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
    })) {
      events.push(event)
      if (event.type === 'text.delta') controller.abort()
    }
  })()
  await within(run, 1000, 'stream did not stop after abort')
  assert.equal(wasCancelled(), true, 'response body was cancelled')
  assert.equal(stream.locked, false, 'reader lock was released')
  assert.ok(events.some((event) => event.type === 'text.delta'), 'partial text was kept')
})

test('provider cancellation: consumer break closes the body and releases the lock', async () => {
  const { response, stream, wasCancelled } = hangingSseResponse([
    'data: {"choices":[{"delta":{"content":"hello world"}}]}\n\n',
  ])
  const adapter = createOpenAICompatibleAdapter({
    baseUrl: 'https://provider.example/v1',
    apiKey: 'k',
    fetchImpl: async () => response,
  })
  let received = ''
  await within(
    (async () => {
      for await (const event of adapter.stream({
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        signal: signal(),
      })) {
        if (event.type === 'text.delta') {
          received += event.text
          break
        }
      }
    })(),
    1000,
    'consumer break did not close the stream',
  )
  assert.equal(received, 'hello world')
  assert.equal(wasCancelled(), true, 'response body was cancelled on early exit')
  assert.equal(stream.locked, false, 'reader lock was released on early exit')
})

test('provider cancellation: Anthropic adapter stops on abort and closes the body', async () => {
  const { response, stream, wasCancelled } = hangingSseResponse([
    'data: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\n',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello world"}}\n\n',
  ])
  const adapter = createAnthropicAdapter({
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'k',
    fetchImpl: async () => response,
  })
  const controller = new AbortController()
  let partial = ''
  const run = (async () => {
    for await (const event of adapter.stream({
      model: 'claude-test',
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
    })) {
      if (event.type === 'text.delta') {
        partial += event.text
        controller.abort()
      }
    }
  })()
  await within(run, 1000, 'Anthropic stream did not stop after abort')
  assert.equal(wasCancelled(), true, 'Anthropic response body was cancelled')
  assert.equal(stream.locked, false, 'Anthropic reader lock was released')
  assert.equal(partial, 'hello world')
})
