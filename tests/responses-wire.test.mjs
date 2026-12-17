#!/usr/bin/env node
/**
 * v2.10 — Responses API wire contract tests.
 *
 * Root causes these tests pin down (verified live against jarvisai.to on
 * 2026-12-17 with the real key):
 *   1. wire protocol — the gateway serves ONLY POST /responses and rejects
 *      /chat/completions ("unsupported_endpoint");
 *   2. streaming — it answers ONLY in streaming mode ("stream_required");
 *   3. CORS — it serves no CORS headers (preflight 403), so the browser path
 *      must go through the Worker relay.
 *
 * These gates keep the translations honest: request conversion, SSE event
 * conversion (text, reasoning, function calls, usage, failure), the
 * non-streaming assembler, the relay allowlist, and the protocol resolver.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadEngine } from './engine-build.mjs'
import { loadUnit } from './unit-build.mjs'

const { createResponsesAdapter, SseDecoder } = await loadEngine()
const wire = await loadUnit('src/engine/provider/responsesWire')
const responsesWorker = await loadUnit('worker/src/responses')
const modelsWorker = await loadUnit('worker/src/models')
const protocol = await loadUnit('src/services/providers/core/protocol')

/** Encode one SSE event frame exactly as the gateway sends it. */
const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** Feed raw SSE text through the shared decoder, chunk by chunk. */
const decode = (text, chunkSize = 7) => {
  const decoder = new SseDecoder()
  const frames = []
  for (let i = 0; i < text.length; i += chunkSize) {
    frames.push(...decoder.push(text.slice(i, i + chunkSize)))
  }
  frames.push(...decoder.end())
  return frames
}

// ---------------------------------------------------------------------------
// 1. Wire conversion: chat-completions ⇄ Responses
// ---------------------------------------------------------------------------

test('responses wire: messages become instructions + input items', () => {
  const messages = [
    { role: 'system', content: 'You are Gemo.' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: '{"temp":12}' },
    { role: 'user', content: 'thanks' },
  ]
  assert.equal(wire.responsesInstructions(messages), 'You are Gemo.')
  const items = wire.responsesInputItems(messages)
  assert.deepEqual(items, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
    { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
    { type: 'function_call_output', call_id: 'call_1', output: '{"temp":12}' },
    { role: 'user', content: 'thanks' },
  ])
})

test('responses wire: image parts become input_image parts', () => {
  const items = wire.responsesInputItems([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'what is this?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
      ],
    },
  ])
  assert.deepEqual(items, [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: 'what is this?' },
        { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
      ],
    },
  ])
})

test('responses wire: tools flatten and reasoning_effort maps to reasoning.effort', () => {
  const tools = wire.responsesTools([
    { type: 'function', function: { name: 'get_weather', description: 'w', parameters: { type: 'object' } } },
  ])
  assert.deepEqual(tools, [
    { type: 'function', name: 'get_weather', description: 'w', parameters: { type: 'object' } },
  ])
  assert.equal(wire.responsesTools(undefined), undefined)

  assert.deepEqual(wire.responsesReasoning({ reasoning_effort: 'low' }), { reasoning: { effort: 'low', summary: 'auto' } })
  assert.deepEqual(wire.responsesReasoning({ reasoning_effort: 'none' }), { reasoning: { effort: 'none' } })
  assert.deepEqual(wire.responsesReasoning({ reasoning_effort: 'xhigh' }), { reasoning: { effort: 'xhigh', summary: 'auto' } })
  // Auto picks the shortest reasoning level and streams summaries live
  assert.deepEqual(wire.responsesReasoning({}), { reasoning: { effort: 'low', summary: 'auto' } })
  assert.deepEqual(wire.responsesReasoning({ reasoning_effort: 'bogus' }), { reasoning: { effort: 'low', summary: 'auto' } })
})

test('worker: chatToResponsesRequest builds a streaming Responses body', () => {
  const body = responsesWorker.chatToResponsesRequest(
    {
      model: 'gpt-6-astra',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      tools: [{ type: 'function', function: { name: 't', description: 'd', parameters: { type: 'object' } } }],
      tool_choice: 'auto',
      temperature: 0.5,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 999,
      reasoning_effort: 'high',
    },
    'gpt-6-astra',
  )
  assert.equal(body.model, 'gpt-6-astra')
  assert.equal(body.stream, true)
  assert.equal(body.instructions, 'sys')
  assert.deepEqual(body.input, [{ role: 'user', content: 'hi' }])
  assert.deepEqual(body.tools, [{ type: 'function', name: 't', description: 'd', parameters: { type: 'object' } }])
  assert.deepEqual(body.reasoning, { effort: 'high', summary: 'auto' })
  assert.equal(body.temperature, 0.5)
  // chat-completions-only fields never reach the Responses upstream
  assert.equal('stream_options' in body, false)
  assert.equal('messages' in body, false)
  assert.equal('max_tokens' in body, false)
  assert.equal('reasoning_effort' in body, false)
})

// ---------------------------------------------------------------------------
// 2. SSE conversion: Responses events -> chat-completions frames
// ---------------------------------------------------------------------------

test('worker: Responses SSE becomes chat-completions frames (text + usage + DONE)', () => {
  const convert = responsesWorker.createResponsesFrameConverter('gpt-6-astra')
  const out = []
  let done = false
  for (const frameEvent of decode(
    [
      frame('response.created', { type: 'response.created', response: { id: 'resp_1', created_at: 1797516101 } }),
      frame('response.output_text.delta', { type: 'response.output_text.delta', delta: 'OK' }),
      frame('response.output_text.delta', { type: 'response.output_text.delta', delta: '!' }),
      frame('response.completed', {
        type: 'response.completed',
        response: {
          usage: { input_tokens: 10, output_tokens: 2, output_tokens_details: { reasoning_tokens: 1 } },
        },
      }),
    ].join(''),
  )) {
    const result = convert(frameEvent.event, frameEvent.data)
    out.push(...result.frames)
    done = done || result.done
    if (result.usage) {
      assert.deepEqual(result.usage, { prompt: 10, completion: 2 })
    }
  }
  assert.ok(done, 'response.completed marks the stream terminal')
  const deltas = out
    .map((data) => JSON.parse(data))
    .filter((chunk) => chunk.choices?.[0]?.delta?.content)
    .map((chunk) => chunk.choices[0].delta.content)
  assert.deepEqual(deltas, ['OK', '!'])
  const terminal = JSON.parse(out[out.length - 1])
  assert.equal(terminal.choices[0].finish_reason, 'stop')
  assert.equal(terminal.usage.prompt_tokens, 10)
  assert.equal(terminal.usage.completion_tokens_details.reasoning_tokens, 1)
  assert.equal(terminal.model, 'gpt-6-astra', 'frames carry the public model id')
})

test('worker: reasoning summary deltas become reasoning_content frames', () => {
  const convert = responsesWorker.createResponsesFrameConverter('gpt-6-astra')
  const result = convert(
    'response.reasoning_summary_text.delta',
    JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'thinking…' }),
  )
  assert.equal(JSON.parse(result.frames[0]).choices[0].delta.reasoning_content, 'thinking…')
})

test('worker: function_call items become tool_calls deltas with stable indexes', () => {
  const convert = responsesWorker.createResponsesFrameConverter('gpt-6-astra')
  const added = convert(
    'response.output_item.added',
    JSON.stringify({
      type: 'response.output_item.added',
      item_id: 'fc_1',
      item: { type: 'function_call', call_id: 'call_9', name: 'get_weather' },
    }),
  )
  const argDelta = convert(
    'response.function_call_arguments.delta',
    JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"city":"' }),
  )
  const argDelta2 = convert(
    'response.function_call_arguments.delta',
    JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: 'Rome"}' }),
  )
  const call = JSON.parse(added.frames[0]).choices[0].delta.tool_calls[0]
  assert.equal(call.index, 0)
  assert.equal(call.id, 'call_9')
  assert.equal(call.function.name, 'get_weather')
  assert.equal(JSON.parse(argDelta.frames[0]).choices[0].delta.tool_calls[0].index, 0)
  assert.equal(JSON.parse(argDelta2.frames[0]).choices[0].delta.tool_calls[0].index, 0)

  const completed = convert(
    'response.completed',
    JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } }),
  )
  const terminal = JSON.parse(completed.frames[0])
  assert.equal(terminal.choices[0].finish_reason, 'tool_calls', 'a tool round ends as tool_calls')
})

test('worker: response.failed becomes an honest error frame + terminal', () => {
  const convert = responsesWorker.createResponsesFrameConverter('gpt-6-astra')
  const result = convert(
    'response.failed',
    JSON.stringify({ type: 'response.failed', response: { error: { message: 'model paused upstream' } } }),
  )
  assert.ok(result.done)
  assert.equal(JSON.parse(result.frames[0]).error.message, 'model paused upstream')
})

// ---------------------------------------------------------------------------
// 3. The SPA engine adapter (relay mode, full event vocabulary)
// ---------------------------------------------------------------------------

const sseResponse = (events, { status = 200, contentType = 'text/event-stream' } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Map([['content-type', contentType]]),
  body: {
    getReader() {
      const encoder = new TextEncoder()
      const bytes = encoder.encode(events.map((e) => frame(e.event, e.data)).join(''))
      let offset = 0
      return {
        read: async () => {
          if (offset >= bytes.length) {
            return { done: true, value: undefined }
          }
          const value = bytes.slice(offset, offset + 3)
          offset += 3
          return { done: false, value }
        },
        cancel: async () => undefined,
        releaseLock: () => undefined,
      }
    },
  },
  text: async () => events.map((e) => JSON.stringify(e.data)).join(''),
})

const collect = async (adapter, request) => {
  const events = []
  for await (const event of adapter.stream(request)) {
    events.push(event)
  }
  return events
}

test('engine adapter: Responses stream maps to provider events (relay mode)', async () => {
  const calls = []
  const adapter = createResponsesAdapter({
    id: 'jarvis-test',
    baseUrl: 'https://jarvisai.to/v1',
    apiKey: 'sk-test',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return sseResponse([
        { event: 'response.created', data: { type: 'response.created' } },
        { event: 'response.reasoning_summary_text.delta', data: { type: 'response.reasoning_summary_text.delta', delta: 'hmm' } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: 'OK' } },
        { event: 'response.completed', data: { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 7 } } } },
      ])
    },
    relay: { url: '/v1/responses-relay' },
  })
  const events = await collect(adapter, {
    model: 'gpt-6-astra',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    signal: new AbortController().signal,
  })

  // relay call: same-origin URL, envelope body with base_url + user key
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/v1/responses-relay')
  const envelope = JSON.parse(calls[0].init.body)
  assert.equal(envelope.base_url, 'https://jarvisai.to/v1')
  assert.equal(envelope.api_key, 'sk-test')
  assert.equal(envelope.request.model, 'gpt-6-astra')
  assert.equal(envelope.request.stream, true)
  assert.equal(envelope.request.instructions, 'sys')
  assert.deepEqual(envelope.request.input, [{ role: 'user', content: 'hi' }])

  assert.deepEqual(
    events.filter((event) => event.type === 'reasoning.delta').map((event) => event.text),
    ['hmm'],
  )
  assert.deepEqual(
    events.filter((event) => event.type === 'text.delta').map((event) => event.text),
    ['OK'],
  )
  const usage = events.find((event) => event.type === 'usage')
  assert.deepEqual(usage.usage, { inputTokens: 5, outputTokens: 7 })
  const finish = events.find((event) => event.type === 'finish')
  assert.equal(finish.reason, 'stop')
})

test('engine adapter: reasoning_effort travels as reasoning.effort, tools flatten', async () => {
  let sent = null
  const adapter = createResponsesAdapter({
    baseUrl: 'https://jarvisai.to/v1',
    apiKey: 'k',
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body)
      return sseResponse([
        { event: 'response.completed', data: { type: 'response.completed', response: {} } },
      ])
    },
    relay: { url: '/v1/responses-relay' },
  })
  await collect(adapter, {
    model: 'gpt-6-astra',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'get_weather', description: 'w', parameters: { type: 'object' } }],
    extraBody: { reasoning_effort: 'low' },
    signal: new AbortController().signal,
  })
  assert.deepEqual(sent.request.reasoning, { effort: 'low', summary: 'auto' })
  assert.deepEqual(sent.request.tools, [{ type: 'function', name: 'get_weather', description: 'w', parameters: { type: 'object' } }])
  assert.equal('reasoning_effort' in sent.request, false)
})

test('engine adapter: response.failed raises an honest provider error', async () => {
  const adapter = createResponsesAdapter({
    baseUrl: 'https://jarvisai.to/v1',
    apiKey: 'k',
    fetchImpl: async () =>
      sseResponse([
        { event: 'response.failed', data: { type: 'response.failed', response: { error: { message: 'paused' } } } },
      ]),
    relay: { url: '/v1/responses-relay' },
  })
  await assert.rejects(
    collect(adapter, {
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    }),
    /paused/,
  )
})

test('engine adapter: non-SSE upstream is a protocol error, upstream HTTP errors keep their status', async () => {
  const adapter = createResponsesAdapter({
    baseUrl: 'https://jarvisai.to/v1',
    apiKey: 'k',
    fetchImpl: async () => sseResponse([], { status: 200, contentType: 'application/json' }),
    relay: { url: '/v1/responses-relay' },
  })
  await assert.rejects(
    collect(adapter, {
      model: 'gpt-6-astra',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    }),
    /did not return an event stream/,
  )

  const unauthorized = createResponsesAdapter({
    baseUrl: 'https://jarvisai.to/v1',
    apiKey: 'bad',
    fetchImpl: async () => sseResponse([], { status: 401, contentType: 'application/json' }),
    relay: { url: '/v1/responses-relay' },
  })
  await assert.rejects(
    collect(unauthorized, {
      model: 'gpt-6-astra',
      messages: [{ role: 'user', content: 'hi' }],
      signal: new AbortController().signal,
    }),
    (error) => error.code === 'auth',
  )
})

// ---------------------------------------------------------------------------
// 4. Protocol resolution + the multi-channel model router
// ---------------------------------------------------------------------------

test('protocol: jarvisai.to auto-detects as the Responses protocol', () => {
  assert.equal(protocol.isResponsesHost('https://jarvisai.to/v1'), true)
  assert.equal(protocol.isResponsesHost('https://api.openai.com/v1'), false)
  assert.equal(protocol.resolveProviderProtocol({ baseUrl: 'https://jarvisai.to/v1' }), 'openai-responses')
  assert.equal(protocol.resolveProviderProtocol({ kind: 'responses', baseUrl: 'https://example.com/v1' }), 'openai-responses')
  assert.equal(protocol.providerKindFor('https://jarvisai.to/v1', 'openai'), 'responses')
  // an explicit responses hint wins over the URL, exactly like the anthropic hint
  assert.equal(protocol.providerKindFor('https://api.openai.com/v1', 'responses'), 'responses')
  assert.equal(protocol.providerKindFor('https://api.openai.com/v1', 'anthropic'), 'anthropic')
  assert.equal(protocol.providerEndpoint('https://jarvisai.to/v1/', 'openai-responses', 'chat'), 'https://jarvisai.to/v1/responses')
  assert.equal(protocol.providerEndpoint('https://jarvisai.to/v1/', 'openai-responses', 'models'), 'https://jarvisai.to/v1/models')
  assert.deepEqual(protocol.providerAuthHeaders('openai-responses', 'k'), { Authorization: 'Bearer k' })
  // untouched legacy behaviour
  assert.equal(protocol.resolveProviderProtocol({ baseUrl: 'https://api.anthropic.com/v1' }), 'anthropic-messages')
  assert.equal(protocol.resolveProviderProtocol({ baseUrl: 'https://api.openai.com/v1' }), 'openai-chat')
})

test('models router: GPT-6 ids route to the jarvis channel, everything else stays gemo', () => {
  assert.deepEqual(modelsWorker.resolveRequestedModel('gpt-6-astra'), {
    publicId: 'gpt-6-astra',
    upstreamId: 'gpt-6-astra',
    channel: 'jarvis',
  })
  assert.deepEqual(modelsWorker.resolveRequestedModel('GPT-6.1-Sol'), {
    publicId: 'gpt-6.1-sol',
    upstreamId: 'gpt-6.1-sol',
    channel: 'jarvis',
  })
  const gemo = modelsWorker.resolveRequestedModel('gemo-2.7')
  assert.equal(gemo.channel, 'gemo')
  assert.equal(gemo.upstreamId, 'deepseek-v4.1-flash-1017')
  assert.equal(gemo.publicId, 'gemo-2.7')
  // retired ids never break — same honest mapping as v2.9
  assert.equal(modelsWorker.resolveRequestedModel('super-gemo').channel, 'gemo')
  assert.equal(modelsWorker.resolveRequestedModel('totally-unknown').upstreamId, 'deepseek-v4.1-flash-1017')

  const catalog = modelsWorker.modelsResponse().data
  assert.equal(catalog.length, 4, 'the cloud catalog lists Gemo-2.7 + the three GPT-6 models')
  const names = catalog.map((model) => model.display_name)
  assert.deepEqual(names, ['Gemo-2.7', 'GPT-6.1 Sol', 'GPT-6 Astra', 'GPT-6.3 Astra'])
  assert.ok(catalog.every((model) => model.name === model.display_name), 'picker names stay in sync')
  for (const model of catalog) {
    if (model.id !== 'gemo-2.7') {
      assert.equal(model.owned_by, 'jarvis')
      assert.deepEqual(model.input_modalities, ['text'], 'vision is not claimed without proof')
      assert.equal(model.context_length, null, 'no invented context window')
    }
  }
})
