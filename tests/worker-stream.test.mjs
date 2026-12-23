#!/usr/bin/env node
/**
 * Worker stream regression tests.
 *
 * SSE parsing is shared with the SPA (`src/engine/sse.ts`); the Worker keeps
 * only `worker/src/frames.ts` (model-name translation) and the proxy in
 * `worker/src/chat.ts`. `worker/src/sseReframe.ts` was deleted in v3.0.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadEngine } from './engine-build.mjs'
import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { SseDecoder } = await loadEngine()
const { translateModelFrame } = await loadUnit('worker/src/frames')

/** Feed a string through fixed-size chunks — simulates reader.read(). */
const feed = (decoder, text, chunkSize) => {
  const frames = []
  for (let i = 0; i < text.length; i += chunkSize) {
    frames.push(...decoder.push(text.slice(i, i + chunkSize)))
  }
  return frames.map((frame) => frame.data)
}

const frame = (payload) => `data: ${payload}\n\n`

test('P0/1: every frame is delivered once — no duplication at any chunk size', () => {
  const deltas = ['هلا فيك! كيفك!', ' كيف أقدر أساعدك اليوم؟؟']
  const stream = deltas.map((d) => frame(JSON.stringify({ choices: [{ delta: { content: d } }] }))).join('')
  for (const chunkSize of [1, 2, 3, 5, 7, 13, 40, 1000]) {
    const events = feed(new SseDecoder(), stream, chunkSize)
    const contents = events.map((data) => JSON.parse(data).choices[0].delta.content)
    assert.deepEqual(contents, deltas, `chunkSize=${chunkSize}: each delta exactly once, in order`)
  }
})

test('P0/1: JSON split across chunks is rebuilt without loss or duplication', () => {
  const stream = [
    frame('{"choices":[{"delta":{"content":"أنا Gemo"}}]}'),
    frame('{"choices":[{"delta":{"content":"، مساعد ذكي"}}]}'),
    ': keep-alive comment from upstream\n\n',
    frame('{"choices":[{"delta":{"content":" ومساحة عمل"}}]}'),
    'data: [DONE]\n\n',
  ].join('')
  const events = feed(new SseDecoder(), stream, 3)
  const text = events
    .map((data) => (data === '[DONE]' ? '' : JSON.parse(data).choices[0].delta.content))
    .join('')
  assert.equal(text, 'أنا Gemo، مساعد ذكي ومساحة عمل')
  assert.equal(events.at(-1), '[DONE]')
})

test('SSE spec: multi-line data joins with \\n', () => {
  const events = new SseDecoder().push('data: {"a":\ndata: 1}\n\n')
  assert.deepEqual(events.map((f) => f.data), ['{"a":\n1}'])
})

test('SSE spec: CRLF and lone CR across chunk boundaries', () => {
  const body = 'data: a\r\n\r\ndata: b\r\rdata: [DONE]\r\r'
  for (const chunkSize of [1, 2, 4, 9]) {
    const events = feed(new SseDecoder(), body, chunkSize)
    assert.deepEqual(events, ['a', 'b', '[DONE]'], `chunkSize=${chunkSize}`)
  }
})

test('split CRLF across two chunks: no phantom event and no loss', () => {
  const decoder = new SseDecoder()
  assert.deepEqual(decoder.push('data: hello\r').map((f) => f.data), [], 'line is not complete yet')
  assert.deepEqual(decoder.push('\n\r\ndata: [DONE]\r\n\r\n').map((f) => f.data), ['hello', '[DONE]'])
})

test('clean EOF dispatches the pending event one final time (SSE spec)', () => {
  const decoder = new SseDecoder()
  assert.deepEqual(decoder.push(frame('x')).map((f) => f.data), ['x'])
  const second = new SseDecoder()
  assert.deepEqual(second.push('data: y'), [], 'no dispatch before the event separator')
  assert.deepEqual(second.end().map((f) => f.data), ['y'], 'EOF dispatches the pending event')
  assert.deepEqual(second.end(), [], 'decoder is empty after the end')
})

test('abrupt EOF drops the half line — it was never an event', () => {
  const decoder = new SseDecoder()
  decoder.push('data: A\n')
  decoder.push('data: {"truncat')
  assert.deepEqual(decoder.endAbrupt().map((f) => f.data), ['A'])
})

test('provider keep-alive comments are not forwarded', () => {
  const events = new SseDecoder().push(': ping\n\n: another\n\ndata: k\n\n')
  assert.deepEqual(events.map((f) => f.data), ['k'])
})

test('carry limit keeps memory bounded on a stream without line breaks', () => {
  const decoder = new SseDecoder()
  const events = decoder.push('data: ' + 'x'.repeat(9 * 1024 * 1024))
  assert.deepEqual(events, [], 'no event before a line completes')
  const after = decoder.push('\n\n')
  assert.ok(Array.isArray(after) && after.length <= 1, 'the safety valve works — no hang, no growth')
})

// ---------------------------------------------------------------------------
// Source checks: roots removed and shared decoder used
// ---------------------------------------------------------------------------

const workerChat = () => read('worker/src/chat.ts')
const proxyRegion = () => {
  const src = workerChat()
  const start = src.indexOf('const proxyGemoStream')
  const end = src.indexOf('Usage scan for a non-streaming completion body', start)
  assert.ok(start > 0 && end > start, 'proxyGemoStream exists in worker/src/chat.ts')
  return src.slice(start, end)
}

test('old edge SSE reframer is deleted; the Worker uses the shared engine decoder', () => {
  assert.equal(existsSync(resolve(root, 'worker/src/sseReframe.ts')), false, 'worker/src/sseReframe.ts is deleted')
  const src = workerChat()
  assert.ok(src.includes("from '../../src/engine/sse'"), 'the Worker imports src/engine/sse.ts')
  assert.ok(src.includes('new SseDecoder()'), 'the shared decoder is used')
  // v2.12: the per-round scanner (streamRound) owns the decoding; every byte
  // of every round still passes through the shared decoder.
  assert.ok(src.includes('decoder.push('), 'all upstream bytes pass through the shared decoder')
  assert.ok(src.indexOf('const streamRound') > 0, 'the per-round scanner exists')
})

test('P0/1 root removed: no raw byte write inside proxyGemoStream', () => {
  const proxy = proxyRegion()
  assert.ok(!proxy.includes('await writer.write(value)'), 'no raw writer.write(value)')
  assert.ok(!proxy.includes('TextDecoder'), 'decoding is owned by the shared SSE decoder')
})

test('P0/2 root removed: [DONE] is never invented in finally', () => {
  const proxy = proxyRegion()
  const finallyStart = proxy.indexOf('} finally {')
  assert.ok(finallyStart > 0, 'the block has a finally')
  const finallyBlock = proxy.slice(finallyStart)
  // v2.12: the only [DONE] write in finally is the held-back flush of a REAL
  // provider [DONE] (a lone [DONE] held during recovery, released exactly
  // once at the honest close). It is gated on state.heldDone — a marker that
  // can only be set by an actually received [DONE] frame — so nothing is
  // ever fabricated.
  const doneWrites = finallyBlock.split('data: [DONE]').length - 1
  assert.equal(doneWrites, 1, 'exactly one data: [DONE] write in finally (the held flush)')
  assert.ok(finallyBlock.includes('state.heldDone'), 'the finally flush is gated on the real held [DONE]')
  assert.ok(
    finallyBlock.includes('state.heldDone && !reachedCompletion'),
    'the held [DONE] is only flushed when the stream did not complete',
  )
  // v2.12: [DONE] handling lives in the per-round scanner (streamRound),
  // above the proxy region — check the whole module for the same invariant.
  assert.ok(workerChat().includes("data === '[DONE]'"), 'a real [DONE] from the provider is passed through')
})

test('content-type gate: a 200 without text/event-stream is classified as an honest error', () => {
  const src = workerChat()
  assert.ok(src.includes("contentType.includes('text/event-stream')"), 'streaming only passes for real SSE')
  assert.ok(
    src.includes('effectiveErrorStatus(upstreamResponse.status, text)'),
    'a 200 JSON body is classified by its semantic status',
  )
})

test('forwarded frame carries the requested public model name (v3.0 multi-model)', () => {
  assert.ok(workerChat().includes('translateModelFrame(data, publicModelId)'))
  assert.ok(workerChat().includes('publicModelId: options.publicModelId ?? DEFAULT_MODEL_ID'))
})

test('translateModelFrame: a delta without model passes through untouched', () => {
  const delta = '{"choices":[{"delta":{"content":"هلا"}}]}'
  assert.equal(translateModelFrame(delta, 'Gemo-2.7'), delta)
  assert.equal(translateModelFrame('[DONE]', 'Gemo-2.7'), '[DONE]')
  assert.equal(translateModelFrame('not json at all', 'Gemo-2.7'), 'not json at all')
  const named = JSON.stringify({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'x' } }] })
  assert.deepEqual(JSON.parse(translateModelFrame(named, 'Gemo-2.7')), {
    model: 'Gemo-2.7',
    choices: [{ delta: { content: 'x' } }],
  })
  assert.equal(translateModelFrame(named, 'Gemo-2.7').includes('deepseek'), false)
  const already = '{"model":"Gemo-2.7","choices":[]}'
  assert.equal(translateModelFrame(already, 'Gemo-2.7'), already)
})
