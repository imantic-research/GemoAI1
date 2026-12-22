#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = `/tmp/gemo-modern-tests-${process.pid}`

process.on('exit', () => {
  try {
    rmSync(outDir, { recursive: true, force: true })
  } catch {
  }
})

const compileModules = () => {
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const entryFiles = [
    'src/engine/thinkTagSplitter.ts',
    'src/engine/provider/openai.ts',
    'src/engine/provider/responses.ts',
    'src/engine/provider/gemini.ts',
    'src/services/providers/core/protocol.ts',
    'src/services/providers/core/probe.ts',
    'src/services/providers/types.ts',
    'src/services/reasoning/types.ts',
    'src/services/reasoning/adapters.ts',
    'src/services/reasoning/capabilities.ts',
    'src/services/uploads/imageCompress.ts',
    'src/services/attachments.ts',
    'src/services/chat/openaiRequest.ts',
    'src/services/api/openai.ts',
    'src/env.d.ts',
  ]
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'tsc',
      '--ignoreConfig',
      ...entryFiles,
      '--outDir',
      outDir,
      '--module',
      'esnext',
      '--target',
      'es2022',
      '--moduleResolution',
      'bundler',
      '--lib',
      'es2022,dom',
      '--skipLibCheck',
    ],
    { cwd: root, stdio: 'pipe' }
  )
  for (const file of readdirSync(outDir, { recursive: true })) {
    if (typeof file !== 'string' || !file.endsWith('.js')) continue
    const full = join(outDir, file)
    const text = readFileSync(full, 'utf8')
    const patched = text.replace(
      /(from\s+')(\.\.?\/[^']*)(')/g,
      (whole, pre, spec, post) => (spec.endsWith('.js') ? whole : `${pre}${spec}.js${post}`)
    )
    if (patched !== text) writeFileSync(full, patched)
  }
  const link = resolve(outDir, 'node_modules')
  if (!existsSync(link)) {
    symlinkSync(resolve(root, 'node_modules'), link, 'dir')
  }
}

compileModules()

const load = (rel) => {
  const direct = resolve(outDir, `${rel}.js`)
  const stripped = resolve(outDir, `${rel.replace(/^src\//, '')}.js`)
  return import(`file://${existsSync(direct) ? direct : stripped}`)
}

globalThis.__API_ORIGIN__ = ''
const thinkTag = await load('src/engine/thinkTagSplitter')
const openaiAdapter = await load('src/engine/provider/openai')
const responsesAdapter = await load('src/engine/provider/responses')
const geminiAdapter = await load('src/engine/provider/gemini')
const protocol = await load('src/services/providers/core/protocol')
const probe = await load('src/services/providers/core/probe')
const reasoningCaps = await load('src/services/reasoning/capabilities')
const reasoningAdapters = await load('src/services/reasoning/adapters')
const imageCompress = await load('src/services/uploads/imageCompress')
const attachments = await load('src/services/attachments')
const openaiReq = await load('src/services/chat/openaiRequest')
const apiOpenai = await load('src/services/api/openai')

const collectEvents = async (iterable) => {
  const out = []
  for await (const event of iterable) out.push(event)
  return out
}

const makeStreamResponse = (chunks, contentType = 'text/event-stream') => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': contentType } })
}

test('thinkTagSplitter: splits <think>, <thought>, <reasoning> across arbitrary chunk boundaries', () => {
  const s = thinkTag.createThinkTagSplitter()
  const chunks = ['Hello ', '<th', 'ink>step ', '1</thi', 'nk> world ', '<reasoning>why</reasoning>!']
  const out = chunks.flatMap((c) => s.push(c)).concat(s.flush())
  const text = out.filter((p) => p.type === 'text').map((p) => p.text).join('')
  const thinking = out.filter((p) => p.type === 'reasoning').map((p) => p.text).join('')
  assert.equal(text, 'Hello  world !')
  assert.equal(thinking, 'step 1why')
  assert.equal(s.inThinking, false)
})

test('thinkTagSplitter: emits plain text immediately without buffering until completion', () => {
  const s = thinkTag.createThinkTagSplitter()
  assert.deepEqual(s.push('Fast token'), [{ type: 'text', text: 'Fast token' }])
  assert.deepEqual(s.push(' next'), [{ type: 'text', text: ' next' }])
  // Partial tag tail stays held until resolved
  assert.deepEqual(s.push(' <t'), [{ type: 'text', text: ' ' }])
  // Non-matching tag emits immediately
  assert.deepEqual(s.push('able'), [{ type: 'text', text: '<table' }])
  assert.deepEqual(s.flush(), [])
})

test('openai adapter: streams inline <think> tags, array content parts, and reasoning_details', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    makeStreamResponse([
      'data: {"choices":[{"delta":{"reasoning_details":[{"text":"Plan A. "}],"content":"<th"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ink>Step B</think>Answer: "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":"(extra)"},{"type":"text","text":"42"}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ])
  try {
    const adapter = openaiAdapter.createOpenAICompatibleAdapter({
      baseUrl: 'https://openrouter.ai',
      apiKey: 'sk-test',
    })
    const events = await collectEvents(
      adapter.stream({
        model: 'test-model',
        messages: [{ role: 'user', content: 'hi' }],
        system: '',
        tools: [],
        maxTokens: 100,
        signal: new AbortController().signal,
      })
    )
    const thinking = events.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join('')
    const text = events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('')
    const end = events.find((e) => e.type === 'finish')
    const usage = events.find((e) => e.type === 'usage')?.usage
    assert.equal(thinking, 'Plan A. Step B(extra)')
    assert.equal(text, 'Answer: 42')
    assert.equal(end?.reason, 'stop')
    assert.equal(usage?.inputTokens, 10)
    assert.equal(usage?.outputTokens, 5)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('openai adapter: handles NDJSON streams and non-streaming JSON fallback', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () =>
      makeStreamResponse(
        [
          '{"choices":[{"delta":{"content":"Live "}}]}\n',
          '{"choices":[{"delta":{"content":"NDJSON"},"finish_reason":"stop"}]}\n',
        ],
        'application/x-ndjson'
      )
    const adapter = openaiAdapter.createOpenAICompatibleAdapter({
      baseUrl: 'http://localhost:11434',
      apiKey: '',
    })
    const ndjsonEvents = await collectEvents(
      adapter.stream({
        model: 'qwen',
        messages: [{ role: 'user', content: 'hi' }],
        system: '',
        tools: [],
        maxTokens: 100,
        signal: new AbortController().signal,
      })
    )
    assert.equal(ndjsonEvents.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'Live NDJSON')
    assert.equal(ndjsonEvents.find((e) => e.type === 'finish')?.reason, 'stop')

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Fallback JSON', reasoning_content: 'thought' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    const jsonAdapter = openaiAdapter.createOpenAICompatibleAdapter({
      baseUrl: 'http://localhost:11434',
      apiKey: '',
    })
    const jsonEvents = await collectEvents(
      jsonAdapter.stream({
        model: 'qwen',
        messages: [{ role: 'user', content: 'hi' }],
        system: '',
        tools: [],
        maxTokens: 100,
        signal: new AbortController().signal,
      })
    )
    assert.equal(jsonEvents.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join(''), 'thought')
    assert.equal(jsonEvents.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'Fallback JSON')
    assert.equal(jsonEvents.find((e) => e.type === 'finish')?.reason, 'stop')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('responses adapter: streams reasoning, text, tool calls, and usage from /responses', async () => {
  const originalFetch = globalThis.fetch
  let calledUrl = ''
  globalThis.fetch = async (url) => {
    calledUrl = String(url)
    return makeStreamResponse([
      'event: response.reasoning_summary_text.delta\ndata: {"delta":"Analyzing"}\n\n',
      'event: response.output_text.delta\ndata: {"delta":"Done!"}\n\n',
      'event: response.output_item.added\ndata: {"item":{"type":"function_call","id":"item_1","call_id":"call_1","name":"search"}}\n\n',
      'event: response.function_call_arguments.delta\ndata: {"item_id":"item_1","delta":"{\\"q\\":\\"ai\\"}"}\n\n',
      'event: response.completed\ndata: {"response":{"status":"completed","usage":{"input_tokens":12,"output_tokens":7}}}\n\n',
    ])
  }
  try {
    const adapter = responsesAdapter.createResponsesAdapter({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test',
    })
    const events = await collectEvents(
      adapter.stream({
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hi' }],
        system: 'be brief',
        tools: [],
        maxTokens: 200,
        signal: new AbortController().signal,
      })
    )
    assert.equal(calledUrl, 'https://api.openai.com/v1/responses')
    assert.equal(events.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join(''), 'Analyzing')
    assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'Done!')
    assert.equal(
      events.find((e) => e.type === 'tool_call.delta' && e.argumentsDelta)?.argumentsDelta,
      '{"q":"ai"}'
    )
    assert.equal(events.find((e) => e.type === 'usage')?.usage?.inputTokens, 12)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('gemini adapter: separates thought parts, emits function calls and usageMetadata', async () => {
  const originalFetch = globalThis.fetch
  let calledUrl = ''
  let calledHeaders = null
  globalThis.fetch = async (url, init) => {
    calledUrl = String(url)
    calledHeaders = init?.headers ?? null
    return makeStreamResponse([
      'data: {"candidates":[{"content":{"parts":[{"text":"Thinking...","thought":true},{"text":"Hello "}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"world"},{"functionCall":{"name":"get_time","args":{"tz":"UTC"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":4,"thoughtsTokenCount":6}}\n\n',
    ])
  }
  try {
    const adapter = geminiAdapter.createGeminiAdapter({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-test',
    })
    const events = await collectEvents(
      adapter.stream({
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'time?' }],
        system: 'sys',
        tools: [],
        maxTokens: 200,
        signal: new AbortController().signal,
      })
    )
    assert.equal(
      calledUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse'
    )
    assert.equal(calledHeaders?.['x-goog-api-key'], 'AIza-test')
    assert.equal(events.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join(''), 'Thinking...')
    assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'Hello world')
    assert.equal(events.find((e) => e.type === 'tool_call.delta')?.argumentsDelta, '{"tz":"UTC"}')
    assert.equal(events.find((e) => e.type === 'finish')?.reason, 'tool_calls')
    assert.equal(events.find((e) => e.type === 'usage')?.usage?.outputTokens, 4)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('protocol: normalizes diverse base URLs, query strings, local hosts, and model payloads', () => {
  assert.equal(protocol.normalizeProviderBaseUrl('/v1/'), '/v1')
  assert.equal(protocol.normalizeProviderBaseUrl('localhost:11434/v1/chat/completions'), 'http://localhost:11434/v1')
  assert.equal(protocol.normalizeProviderBaseUrl('127.0.0.1:1234/'), 'http://127.0.0.1:1234')
  assert.equal(protocol.normalizeProviderBaseUrl('openrouter.ai'), 'https://openrouter.ai/api/v1')
  assert.equal(
    protocol.normalizeProviderBaseUrl('https://my.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2025-01-01'),
    'https://my.openai.azure.com/openai/deployments/gpt4?api-version=2025-01-01'
  )
  assert.equal(
    protocol.providerEndpoint('https://api.openai.com', 'openai-chat', 'chat'),
    'https://api.openai.com/v1/chat/completions'
  )
  assert.equal(
    protocol.providerEndpoint('https://my.openai.azure.com/openai/deployments/gpt4?api-version=2025-01-01', 'openai-chat', 'chat'),
    'https://my.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2025-01-01'
  )
  assert.deepEqual(
    protocol.providerAuthHeaders('openai-chat', 'az-key', 'https://my.openai.azure.com/openai/deployments/gpt4'),
    { 'api-key': 'az-key' }
  )
  assert.deepEqual(
    protocol.providerAuthHeaders('gemini-native', 'g-key', 'https://generativelanguage.googleapis.com/v1beta'),
    { 'x-goog-api-key': 'g-key' }
  )
  assert.deepEqual(protocol.parseModelListPayload({ models: [{ name: 'models/gemini-2.5-flash' }] }), [
    { name: 'models/gemini-2.5-flash' },
  ])
  assert.equal(apiOpenai.readModel({ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', inputTokenLimit: 1000000, outputTokenLimit: 65536 }).id, 'gemini-2.5-flash')
  assert.equal(apiOpenai.readModel({ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', inputTokenLimit: 1000000, outputTokenLimit: 65536 }).maxOutputTokens, 65536)

  const geminiProbe = probe.buildReachabilityProbe(
    { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'k', kind: 'gemini' },
    { model: 'gemini-2.5-flash' }
  )
  assert.equal(
    geminiProbe.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
  )
  assert.equal(geminiProbe.headers['x-goog-api-key'], 'k')
  assert.ok(Array.isArray(geminiProbe.body.contents))
})

test('reasoning: Gemini 2.5, Gemini 3, and OpenAI Responses produce exact modern wire configs', () => {
  const g25 = reasoningCaps.resolveModelReasoningCapabilities(
    { id: 'gemini-2.5-flash' },
    { providerKind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }
  )
  assert.equal(g25.dialect, 'gemini')
  assert.equal(g25.offStrategy, 'thinking-budget-zero')
  assert.deepEqual(
    reasoningAdapters.getProviderReasoningAdapter(g25.dialect).requestFields(g25, { requested: false }).wire,
    { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } }
  )

  const g3 = reasoningCaps.resolveModelReasoningCapabilities(
    { id: 'gemini-3-flash' },
    { providerKind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }
  )
  assert.equal(g3.dialect, 'gemini')
  assert.deepEqual(
    reasoningAdapters.getProviderReasoningAdapter(g3.dialect).requestFields(g3, { requested: true, effort: 'high' }).wire,
    { thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } }
  )

  const resp = reasoningCaps.resolveModelReasoningCapabilities(
    { id: 'gpt-5' },
    { providerKind: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }
  )
  assert.equal(resp.dialect, 'openai-responses')
  assert.deepEqual(
    reasoningAdapters.getProviderReasoningAdapter(resp.dialect).requestFields(resp, { requested: true, effort: 'high' }).wire,
    { reasoning: { effort: 'high', summary: 'auto' } }
  )

  assert.equal(
    reasoningAdapters.reasoningTextFromDelta({
      reasoning_details: [{ text: 'one ' }, { summary: 'two' }],
    }),
    'one two'
  )
})

test('attachments & imageCompress: exotic formats force transcoding, WebP fallback works, head+tail preserves errors', () => {
  assert.equal(imageCompress.isExoticImageMime('image/bmp'), true)
  assert.equal(imageCompress.isExoticImageMime('image/heic'), true)
  assert.equal(imageCompress.isExoticImageMime('image/avif'), true)
  assert.equal(imageCompress.isExoticImageMime('image/png'), false)
  // Small BMP (<256KB) still requires transcoding for vision APIs
  assert.equal(imageCompress.needsCompression(512, 512, 50_000, 'image/bmp'), true)
  assert.equal(imageCompress.needsCompression(512, 512, 50_000, 'image/png'), false)
  // WebP fallback when browser lacks WebP encoder
  assert.equal(imageCompress.chooseMime(true, true, 100_000, true), 'image/webp')
  assert.equal(imageCompress.chooseMime(true, true, 100_000, false), 'image/png')
  assert.deepEqual(imageCompress.computeResizeStep(1000, 500, 0.8), { width: 800, height: 400 })
  assert.equal(attachments.resolveMimeType({ name: 'photo.heic', type: '' }), 'image/heic')
  assert.equal(attachments.resolveMimeType({ name: 'pic.jxl', type: '' }), 'image/jxl')

  const head = 'HEAD_START_' + 'a'.repeat(500)
  const mid = 'MIDDLE_' + 'b'.repeat(500)
  const tail = 'TAIL_ERROR_TRACE_' + 'c'.repeat(100)
  const cut = openaiReq.truncateTextHeadTail(head + mid + tail, 300)
  assert.equal(cut.truncated, true)
  assert.equal(cut.text.length, 300)
  assert.ok(cut.omittedChars > 0)
  assert.ok(cut.text.startsWith('HEAD_START_'))
  assert.ok(cut.text.includes('characters omitted'))
  assert.ok(cut.text.endsWith(tail.slice(-50)))
})
