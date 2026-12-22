#!/usr/bin/env node
/**
 * Integration tests for the frontend bridge.
 *
 * They run the real engine turn loop, the real `gemo.stream/1` event mapper,
 * and the real reply reducer (`src/services/chat/reply.ts`). No network and
 * no provider credentials are used.
 */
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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const engine = await loadEngine()
const mapperModule = await loadMapper()
const { buildAndGet } = await import('../scripts/unit-build.mjs')
const { reply: replyModule } = await buildAndGet()

const { runChat, ToolRegistry, validateStream } = engine
const { createEngineEventMapper, EngineStreamFailure } = mapperModule

const signal = () => new AbortController().signal

const newReply = () => ({
  id: 'reply-1',
  role: 'assistant',
  createdAt: 0,
  model: 'test-model',
  prefix: true,
  status: 'pending',
  blocks: [],
})

const fold = (events, status = 'done') => {
  let reply = newReply()
  const indexes = new Map()
  for (const event of events) {
    reply = replyModule.applyEvent(reply, event, 1, indexes)
  }
  return replyModule.settleReply(reply, status, 2)
}

const adapter = (script) => ({
  id: 'scripted',
  capabilities: () => ({
    streaming: true,
    toolCalling: true,
    parallelToolCalls: true,
    vision: false,
    structuredOutput: false,
    reasoning: true,
    usageReporting: true,
  }),
  stream: async function* (request) {
    const round = script[request.messages.filter((message) => message.role === 'assistant').length]
    if (!round) throw new Error('script exhausted')
    for (const event of round) yield event
  },
})

// ---------------------------------------------------------------------------
// Mapper
// ---------------------------------------------------------------------------

test('mapper: text deltas open one block, tool calls close it, completion is terminal', () => {
  const mapper = createEngineEventMapper({ model: 'm' })
  const base = { requestId: 'r', at: 1 }
  const out = [
    ...mapper.map({ ...base, seq: 1, type: 'message.started', messageId: 'a' }),
    ...mapper.map({ ...base, seq: 2, type: 'text.delta', messageId: 'a', text: 'Hel' }),
    ...mapper.map({ ...base, seq: 3, type: 'text.delta', messageId: 'a', text: 'lo' }),
    ...mapper.map({ ...base, seq: 4, type: 'tool_call.started', callId: 'c1', name: 'lookup' }),
    ...mapper.map({ ...base, seq: 5, type: 'message.completed', messageId: 'a', stopReason: 'end_turn', text: 'Hello' }),
    ...mapper.map({ ...base, seq: 6, type: 'stream.completed', rounds: 1 }),
    ...mapper.map({ ...base, seq: 7, type: 'text.delta', messageId: 'a', text: 'late' }),
  ]
  const textStarts = out.filter((event) => event.type === 'content_block_start')
  assert.equal(textStarts.length, 1, 'one text block for the whole message')
  const text = out
    .filter((event) => event.type === 'content_block_delta')
    .map((event) => event.delta.text)
    .join('')
  assert.equal(text, 'Hello')
  assert.equal(out.filter((event) => event.type === 'message_stop').length, 1)
  assert.equal(out.filter((event) => event.type === 'message_delta').length, 1)
  assert.equal(out.at(-1).type, 'message_stop', 'nothing is emitted after the terminal event')
})

test('mapper: reasoning opens a thinking block and usage is carried once', () => {
  const mapper = createEngineEventMapper({ model: 'm' })
  const base = { requestId: 'r', at: 1 }
  const out = [
    ...mapper.map({ ...base, seq: 1, type: 'message.started', messageId: 'a' }),
    ...mapper.map({ ...base, seq: 2, type: 'reasoning.delta', messageId: 'a', text: 'think' }),
    ...mapper.map({ ...base, seq: 3, type: 'text.delta', messageId: 'a', text: 'answer' }),
    ...mapper.map({
      ...base,
      seq: 4,
      type: 'usage.updated',
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 2 },
      estimated: false,
    }),
    ...mapper.map({ ...base, seq: 5, type: 'message.completed', messageId: 'a', stopReason: 'end_turn', text: 'answer' }),
  ]
  const starts = out.filter((event) => event.type === 'content_block_start')
  assert.deepEqual(
    starts.map((event) => event.content_block.type),
    ['thinking', 'text'],
  )
  const delta = out.find((event) => event.type === 'message_delta')
  assert.equal(delta.usage.input_tokens, 8)
  assert.equal(delta.usage.cache_read_input_tokens, 2)
  assert.equal(delta.usage.output_tokens, 4)
})

test('mapper: a failed stream throws a typed failure and stops emitting', () => {
  const mapper = createEngineEventMapper({ model: 'm' })
  const base = { requestId: 'r', at: 1 }
  mapper.map({ ...base, seq: 1, type: 'message.started', messageId: 'a' })
  assert.throws(
    () =>
      mapper.map({
        ...base,
        seq: 2,
        type: 'stream.failed',
        code: 'rate_limit',
        message: 'slow down',
        retryable: true,
        status: 429,
      }),
    (error) =>
      error instanceof EngineStreamFailure &&
      error.code === 'rate_limit' &&
      error.retryable === true &&
      error.status === 429,
  )
  assert.deepEqual(mapper.map({ ...base, seq: 3, type: 'text.delta', messageId: 'a', text: 'x' }), [])
})

// ---------------------------------------------------------------------------
// Full turn: engine -> mapper -> reply reducer
// ---------------------------------------------------------------------------

test('integration: a tool round reaches the reply as text and the tool result returns to the model', async () => {
  const registry = new ToolRegistry().register({
    id: 'gemo:lookup',
    name: 'lookup',
    description: 'lookup',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    permissions: [],
    timeoutMs: 500,
    parallelSafe: false,
    execute: async (input) => `result for ${input.q}`,
  })
  const seen = []
  const scripted = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: false,
      vision: false,
      structuredOutput: false,
      reasoning: true,
      usageReporting: true,
    }),
    stream: async function* (request) {
      seen.push(request.messages)
      if (seen.length === 1) {
        yield { type: 'text.delta', text: 'Checking. ' }
        yield { type: 'tool_call.delta', index: 0, id: 'call_1', name: 'lookup', argumentsDelta: '{"q":"x"}' }
        yield { type: 'finish', reason: 'tool_calls' }
      } else {
        yield { type: 'text.delta', text: 'The answer is 42.' }
        yield { type: 'finish', reason: 'stop' }
      }
    },
  }
  const mapper = createEngineEventMapper({ model: 'test-model' })
  const mapped = []
  const protocol = []
  for await (const event of runChat({
    requestId: 'turn-1',
    adapter: scripted,
    model: 'test-model',
    messages: [{ role: 'user', content: 'question' }],
    tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object' } }],
    registry,
    granted: new Set(),
    signal: signal(),
    newMessageId: (() => {
      let n = 0
      return () => `m${++n}`
    })(),
  })) {
    protocol.push(event)
    mapped.push(...mapper.map(event))
  }
  assert.deepEqual(validateStream(protocol), { ok: true })
  const reply = fold(mapped)
  assert.equal(reply.status, 'done')
  assert.equal(reply.stopReason, 'end_turn')
  assert.equal(replyModule.getReplyText(reply), 'Checking. The answer is 42.')
  const toolMessage = seen[1].find((message) => message.role === 'tool')
  assert.equal(toolMessage.content, 'result for x')
  assert.equal(toolMessage.toolCallId, 'call_1')
})

test('integration: a provider failure settles the reply as an error with the real message', async () => {
  const failing = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: false,
      vision: false,
      structuredOutput: false,
      reasoning: true,
      usageReporting: true,
    }),
    stream: async function* () {
      yield { type: 'text.delta', text: 'half' }
      throw new Error('connection lost')
    },
  }
  const mapper = createEngineEventMapper({ model: 'test-model' })
  const mapped = []
  let failure = null
  try {
    for await (const event of runChat({
      requestId: 'turn-2',
      adapter: failing,
      model: 'test-model',
      messages: [{ role: 'user', content: 'go' }],
      signal: signal(),
    })) {
      mapped.push(...mapper.map(event))
    }
  } catch (error) {
    failure = error
  }
  assert.ok(failure instanceof EngineStreamFailure)
  assert.equal(failure.code, 'internal')
  const reply = fold(mapped, 'error')
  assert.equal(reply.status, 'error')
  assert.equal(replyModule.getReplyText(reply), 'half', 'partial text is kept')
})

test('integration: cancellation keeps partial text and never claims completion', async () => {
  const controller = new AbortController()
  const cancelling = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: false,
      vision: false,
      structuredOutput: false,
      reasoning: true,
      usageReporting: true,
    }),
    stream: async function* () {
      yield { type: 'text.delta', text: 'partial' }
      controller.abort()
      yield { type: 'text.delta', text: 'more' }
      yield { type: 'finish', reason: 'stop' }
    },
  }
  const mapper = createEngineEventMapper({ model: 'test-model' })
  const mapped = []
  for await (const event of runChat({
    requestId: 'turn-3',
    adapter: cancelling,
    model: 'test-model',
    messages: [{ role: 'user', content: 'go' }],
    signal: controller.signal,
  })) {
    mapped.push(...mapper.map(event))
  }
  assert.equal(mapped.some((event) => event.type === 'message_stop'), false)
  const reply = fold(mapped, 'stopped')
  assert.equal(reply.status, 'stopped')
  assert.equal(replyModule.getReplyText(reply), 'partial')
})

test('integration: a failed tool is reported to the model and never becomes a success', async () => {
  const registry = new ToolRegistry().register({
    id: 'gemo:boom',
    name: 'boom',
    description: 'boom',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 500,
    parallelSafe: false,
    execute: async () => {
      throw new Error('exploded')
    },
  })
  const seen = []
  const scripted = {
    id: 'scripted',
    capabilities: () => ({
      streaming: true,
      toolCalling: true,
      parallelToolCalls: false,
      vision: false,
      structuredOutput: false,
      reasoning: true,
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
  const mapper = createEngineEventMapper({ model: 'test-model' })
  const mapped = []
  for await (const event of runChat({
    requestId: 'turn-4',
    adapter: scripted,
    model: 'test-model',
    messages: [{ role: 'user', content: 'go' }],
    registry,
    granted: new Set(),
    signal: signal(),
  })) {
    mapped.push(...mapper.map(event))
  }
  const reply = fold(mapped)
  assert.equal(replyModule.getReplyText(reply), 'It failed.')
  const toolMessage = seen[1].find((message) => message.role === 'tool')
  assert.match(toolMessage.content, /^ERROR: exploded/)
})
