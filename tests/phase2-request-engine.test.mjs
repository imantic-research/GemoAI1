#!/usr/bin/env node
/**
 * Phase 2 — Request Engine Performance (strict tests).
 *
 * Covers:
 *  - one shared token estimator (content parts, images, messages, request totals)
 *  - context planning with precomputed rounds (same output, extracted once)
 *  - composed prompt token accounting is exact and incremental (no re-scanning)
 *  - auto-compact prefetch extracts rounds once
 *  - image prep decodes dimensions before encoding (no wasted original data URL)
 *  - memory retrieval reuses entry features and defers touch persistence off the
 *    pre-fetch critical path
 *  - request path reuses the system prompt and tool declarations
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const count = (text, needle) => text.split(needle).length - 1

const { buildAndGet } = await import('../scripts/unit-build.mjs')
const {
  tokenEstimate,
  openaiRequest,
  contextPlan,
  contextWindow,
  contextCompact,
  autoCompactPrefetch,
  prompt,
  imageCompress,
  memoryStore,
  reply,
} = await buildAndGet()

/* ------------------------------------------------------------------------- */
/* 1) One token estimator                                                    */
/* ------------------------------------------------------------------------- */

test('phase2/estimator: estimateContentTokens is the single shared implementation', () => {
  assert.equal(typeof tokenEstimate.estimateContentTokens, 'function')
  const content = [
    { type: 'text', text: 'hello world' },
    { type: 'image_url', image_url: { url: 'fake://image' } },
  ]
  const dims = new Map([['fake://image', { width: 1600, height: 2000 }]])
  const textTokens = tokenEstimate.estimateTextTokens('hello world')
  assert.equal(openaiRequest.estimateContentTokens(content, dims), textTokens + 1017)
  assert.equal(
    openaiRequest.estimateContentTokens(content, dims),
    tokenEstimate.estimateContentTokens(content, dims)
  )
  assert.equal(
    openaiRequest.estimateContentTokens(content),
    textTokens + tokenEstimate.DEFAULT_IMAGE_TOKENS
  )
  assert.equal(openaiRequest.estimateContentTokens('abc def'), tokenEstimate.estimateTextTokens('abc def'))
  assert.equal(openaiRequest.estimateContentTokens(null), 0)
  assert.equal(contextCompact.estimateTokens([{ role: 'user', content: 'abc' }]), tokenEstimate.estimateMessagesTokens([{ role: 'user', content: 'abc' }]))
})

test('phase2/estimator: context window request total uses the shared message estimator', () => {
  const messages = ['first message', '', 'third message']
  const toolsJson = JSON.stringify({ type: 'function', function: { name: 'web_open' } })
  const expected =
    tokenEstimate.estimateTextTokens('system prompt') +
    tokenEstimate.estimateMessagesTokens(messages.map((content) => ({ content }))) +
    tokenEstimate.estimateTextTokens(toolsJson, { dense: true })
  assert.equal(contextWindow.estimateRequestTokens('system prompt', messages, toolsJson), expected)
})

test('phase2/estimator: duplicate formulas are removed from the request path', () => {
  const requestSource = read('src/services/chat/openaiRequest.ts')
  assert.equal(requestSource.includes('total += dims ? estimateImageTokens'), false, 'no private content-part walker')
  assert.ok(requestSource.includes("export { estimateContentTokens } from '../tools/tokenEstimate.js'"), 'one import/export surface')
  const planSource = read('src/services/chat/contextPlan.ts')
  assert.ok(planSource.includes('DEFAULT_IMAGE_TOKENS'), 'image default comes from the shared estimator')
  assert.equal(planSource.includes('const IMAGE_TOKENS = 1100'), false)
  const windowSource = read('src/services/tokens/contextWindow.ts')
  assert.ok(windowSource.includes('estimateMessagesTokens('), 'context window total uses the shared message estimator')
  const guardSource = read('src/services/tokens/requestGuard.ts')
  assert.ok(guardSource.includes('estimateTextTokens'), 'request guard uses the shared estimator')
})

test('phase2/estimator: unknown image dimensions use the shared default in plan cost', () => {
  const file = {
    id: 'phase2-unknown-image',
    serverId: null,
    name: 'photo.png',
    size: 1000,
    isImage: true,
    mimeType: 'image/png',
  }
  const question = { id: 'u1', role: 'user', content: 'hi', files: [file], createdAt: 0 }
  assert.equal(
    contextPlan.roundCostTokens(question),
    tokenEstimate.estimateTextTokens('hi') + tokenEstimate.DEFAULT_IMAGE_TOKENS + 16
  )
})

/* ------------------------------------------------------------------------- */
/* 2) Context planning: precomputed rounds, same result                      */
/* ------------------------------------------------------------------------- */

const mkUser = (id, content, files = []) => ({ id, role: 'user', content, files, createdAt: 0 })
const mkReply = (id, text) => ({
  id,
  role: 'assistant',
  status: 'done',
  blocks: [{ type: 'text', text }],
  createdAt: 0,
})

test('phase2/context: precomputed rounds give the exact same plan', () => {
  const history = []
  for (let index = 1; index <= 40; index += 1) {
    history.push(mkUser(`u${index}`, `question ${index}: keep FACT-${index}`))
    history.push(mkReply(`a${index}`, `answer ${index}. ${'detail '.repeat(30)}`))
  }
  const question = mkUser('q', 'current question')
  const rounds = reply.getContextRounds(history)
  assert.equal(rounds.length, 40)
  const baseline = openaiRequest.planContextRounds(history, question, 2500, {
    systemPromptTokens: 500,
  })
  const prepared = openaiRequest.planContextRounds(history, question, 2500, {
    systemPromptTokens: 500,
    rounds,
  })
  assert.deepEqual(prepared, baseline)
  assert.ok(prepared.rounds.length > 0 && prepared.omitted > 0)
})

test('phase2/context: request builder extracts history rounds once and reuses the plan', () => {
  const engine = read('src/services/chat/store/engine.ts')
  assert.equal(count(engine, 'getContextRounds(leanHistory)'), 1, 'rounds extracted exactly once')
  assert.ok(engine.includes('rounds: allRounds'), 'the same rounds array feeds the context plan')
  assert.ok(engine.includes('contextPlan'), 'the prepared plan is passed to the final builder')
  assert.ok(read('src/services/chat/openaiRequest.ts').includes('preparedPlan'), 'the final builder accepts a prepared plan')
})

/* ------------------------------------------------------------------------- */
/* 3) Prompt composer: exact incremental token accounting                    */
/* ------------------------------------------------------------------------- */

const composeOptions = {
  responseShape: 'detailed',
  model: { id: 'phase2-model', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
  toolNames: ['web_search'],
  toolsEnabled: true,
  injectedContextTokens: 900,
}

test('phase2/compose: token report equals actual composed modules at any budget', () => {
  const full = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: 16000 })
  assert.ok(full.report.tokens > 0 && full.report.tokens <= 16000)
  assert.equal(full.report.dropped.length, 0)

  const exact = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: full.report.tokens })
  assert.equal(exact.report.tokens, full.report.tokens)
  assert.deepEqual(exact.report.included, full.report.included)
  assert.equal(exact.report.dropped.length, 0)

  const oneLess = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: full.report.tokens - 1 })
  assert.equal(oneLess.report.dropped.length, 1, 'exactly one optional module is dropped')
  assert.ok(oneLess.report.tokens <= full.report.tokens - 1)
  assert.ok(oneLess.report.tokens < full.report.tokens, 'dropped module tokens were subtracted')
  assert.equal(oneLess.report.included.length, full.report.included.length - 1)

  const stable = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: oneLess.report.tokens })
  assert.equal(stable.report.tokens, oneLess.report.tokens)
  assert.deepEqual(stable.report.included, oneLess.report.included)
  assert.equal(stable.report.dropped.length, 1, 'the same single module lands exactly on the post-drop total')
})

test('phase2/compose: repeated composition is deterministic and cached tokens match', () => {
  const first = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: 4000 })
  const second = prompt.composeSystemPrompt({ ...composeOptions, budgetTokens: 4000 })
  assert.equal(first.text, second.text)
  assert.deepEqual(first.report, second.report)
  const source = read('src/services/policy/prompt/compose.ts')
  assert.ok(source.includes('sectionTokenCache'), 'section token counts are cached')
  assert.ok(source.includes('tokens -= sections[victimIndex]!.tokens'), 'drops subtract cached tokens instead of re-measuring')
})

/* ------------------------------------------------------------------------- */
/* 4) Auto-compact prefetch extracts rounds once                             */
/* ------------------------------------------------------------------------- */

test('phase2/autocompact: prefetch prediction is deterministic and extracts lean rounds once', () => {
  const history = []
  for (let index = 1; index <= 18; index += 1) {
    history.push(mkUser(`u${index}`, `q ${index}`))
    history.push(mkReply(`r${index}`, `a ${index}`))
  }
  const input = {
    history,
    contextTokens: 131072,
    lean: true,
    reserveTokens: 0,
    systemPromptTokens: 3200,
  }
  const first = autoCompactPrefetch.predictNextOmittedRounds(input)
  const second = autoCompactPrefetch.predictNextOmittedRounds(input)
  assert.deepEqual(first, second)
  // LEAN_HISTORY_MESSAGES = 24 keeps last 12 rounds (u7..u18), omitting u1..u6 (6 rounds)
  assert.equal(first.length, 6)
  const source = read('src/services/chat/autoCompactPrefetch.ts')
  assert.equal(count(source, 'toRounds(leanHistory)'), 1, 'lean rounds are derived once')
})

/* ------------------------------------------------------------------------- */
/* 5) Image prep: decode dimensions before encoding the original             */
/* ------------------------------------------------------------------------- */

class CountingFileReader {
  static reads = 0
  readAsDataURL(blob) {
    CountingFileReader.reads += 1
    queueMicrotask(() => {
      this.result = `data:test;base64,size=${blob.size}`
      this.onload?.()
    })
  }
}

class FakeOffscreenCanvas {
  constructor(width, height) {
    this.width = width
    this.height = height
  }
  getContext() {
    return {
      fillStyle: '',
      fillRect() {},
      drawImage() {},
      getImageData() {
        return { data: new Uint8ClampedArray(32 * 32 * 4).fill(255) }
      },
    }
  }
  async convertToBlob() {
    return new Blob(['x'], { type: 'image/png' })
  }
}

const withImageGlobals = async (globals, fn) => {
  const saved = {
    FileReader: globalThis.FileReader,
    createImageBitmap: globalThis.createImageBitmap,
    OffscreenCanvas: globalThis.OffscreenCanvas,
  }
  CountingFileReader.reads = 0
  globalThis.FileReader = CountingFileReader
  for (const [key, value] of Object.entries(globals)) {
    if (value === undefined) {
      delete globalThis[key]
    } else {
      globalThis[key] = value
    }
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete globalThis[key]
      } else {
        globalThis[key] = value
      }
    }
  }
}

test('phase2/images: compressed image encodes the original never — one data URL read only', async () => {
  let closed = false
  const bitmap = { width: 5000, height: 3000, close: () => { closed = true } }
  const result = await withImageGlobals(
    {
      createImageBitmap: async () => bitmap,
      OffscreenCanvas: FakeOffscreenCanvas,
    },
    () => imageCompress.compressForVision(new Blob(['original-bytes'], { type: 'image/png' }), 'image/png')
  )
  assert.equal(result.width, 2048)
  assert.equal(result.height, 1229)
  assert.ok(result.dataUrl.startsWith('data:test;base64,'))
  assert.equal(CountingFileReader.reads, 1, 'only the encoded output is read as a data URL')
  assert.equal(closed, true)
})

test('phase2/images: small image bypasses compression after reading dimensions once', async () => {
  let closed = false
  const bitmap = { width: 100, height: 80, close: () => { closed = true } }
  const result = await withImageGlobals(
    {
      createImageBitmap: async () => bitmap,
      OffscreenCanvas: FakeOffscreenCanvas,
    },
    () => imageCompress.compressForVision(new Blob(['small'], { type: 'image/png' }), 'image/png')
  )
  assert.equal(result.width, 100)
  assert.equal(result.height, 80)
  assert.equal(CountingFileReader.reads, 1)
  assert.equal(closed, true)
})

test('phase2/images: without createImageBitmap the original is read once and width is unknown', async () => {
  const result = await withImageGlobals(
    { createImageBitmap: undefined, OffscreenCanvas: undefined },
    () => imageCompress.compressForVision(new Blob(['raw'], { type: 'image/png' }), 'image/png')
  )
  assert.equal(result.width, 0)
  assert.equal(result.height, 0)
  assert.equal(CountingFileReader.reads, 1)
})

test('phase2/images: original data URL is created lazily, not before decoding', () => {
  const source = read('src/services/uploads/imageCompress.ts')
  assert.equal(
    source.includes('const original = await toDataUrl(blob, mimeType)'),
    false,
    'original is not eagerly encoded before decoding'
  )
  assert.ok(source.includes('originalDataUrl'), 'original data URL is produced on demand')
})

/* ------------------------------------------------------------------------- */
/* 6) Memory retrieval: cached features + deferred touch persistence         */
/* ------------------------------------------------------------------------- */

test('phase2/memory: retrieval is stable and repeated lookups reuse cached features', () => {
  memoryStore.clearAllMemory()
  memoryStore.addMemory('The project uses TypeScript strict mode and Vitest for tests', 'project')
  memoryStore.addMemory('Prefer concise Arabic answers with short sentences', 'preference')
  const query = 'TypeScript strict mode tests'
  const first = memoryStore.retrieveRelevantMemories(query, 8)
  const second = memoryStore.retrieveRelevantMemories(query, 8)
  assert.ok(first.length > 0)
  assert.deepEqual(first.map((entry) => entry.id), second.map((entry) => entry.id))
  const store = read('src/services/memory/store.ts')
  assert.ok(store.includes('entryFeatureCache'), 'entry tokenization is cached')
  assert.ok(count(store, 'featuresOf(entry)') >= 2, 'idf and scoring share cached features')
})

test('phase2/memory: toMemoryPrompt defers touch persistence until after the send task', async () => {
  memoryStore.clearAllMemory()
  memoryStore.addMemory('The project uses TypeScript strict mode and Vitest for tests', 'project')
  const query = 'TypeScript strict mode tests'
  const before = memoryStore.useMemoryBank.getState().entries.find((entry) => entry.content.includes('TypeScript strict mode'))
  assert.ok(before)
  const promptText = memoryStore.toMemoryPrompt(query, 8)
  assert.ok(promptText && promptText.includes('TypeScript strict mode'))
  const rightAfter = memoryStore.useMemoryBank.getState().entries.find((entry) => entry.id === before.id)
  assert.equal(rightAfter.useCount, before.useCount, 'state is not written synchronously before fetch()')
  await sleep(30)
  const after = memoryStore.useMemoryBank.getState().entries.find((entry) => entry.id === before.id)
  assert.equal(after.useCount, before.useCount + 1, 'the same touch lands in the background')
  const store = read('src/services/memory/store.ts')
  assert.ok(store.includes('scheduleMemoryTouch'), 'deferred touch helper is present')
})

/* ------------------------------------------------------------------------- */
/* 7) Request path reuses work before fetch()                                */
/* ------------------------------------------------------------------------- */

test('phase2/request-path: system prompt is composed once unless vision changes', () => {
  const engine = read('src/services/chat/store/engine.ts')
  assert.ok(engine.includes('const promptFor = (visionActive: boolean)'), 'prompt composition is a reusable function')
  assert.ok(engine.includes('let systemPrompt = promptFor(initialVision)'), 'provisional prompt is kept')
  assert.ok(engine.includes('if (vision !== initialVision)'), 'prompt is recomposed only when vision changes')
  assert.equal(count(engine, 'getSystemPrompt({'), 1, 'only one getSystemPrompt call site in the builder')
  assert.equal(engine.includes('provisionalPromptTokens = estimateTextTokens(\n    getSystemPrompt({'), false)
})

test('phase2/request-path: tool declarations built for the estimate are reused by every round', () => {
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('let toolsDeclForRound'), 'round tool declarations are cached per attempt')
  assert.ok(stream.includes('toolsDeclForRound ??'), 'engine rounds reuse the built declarations')
  const engineStream = read('src/services/chat/engineStream.ts')
  assert.ok(engineStream.includes('buildToolDeclarations(ctx.toolAvailability)'), 'tool availability remains the source of registry facts')
})
