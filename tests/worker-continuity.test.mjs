#!/usr/bin/env node
/**
 * v2.12 — Worker seamless continuity tests.
 *
 * Root fixed here: the Cloudflare→provider path drops long SSE streams at
 * random points (measured live: 3/5 cut mid-answer). The worker now recovers
 * transparently: when the upstream ends without finish_reason and without
 * [DONE] while the client is connected, it re-opens the upstream with the
 * partial answer as context and keeps streaming into the SAME client response.
 *
 * All guarantees that must NOT regress:
 *  - [DONE] / finish_reason are never invented;
 *  - a completed round is never continued;
 *  - a tool-call drop is closed honestly (no unsafe JSON continuation);
 *  - the seam strips the repeated tail at the join, and never un-emits text;
 *  - a held lone [DONE] is flushed exactly once at the honest close;
 *  - usage accounting runs exactly once, summed across recovery rounds.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const chat = await loadUnit('worker/src/chat')

const deadline = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ])

const startServer = async (handler) => {
  const server = http.createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

const sseFrame = (payload) => `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`

const makeCtx = () => {
  const pending = []
  return {
    ctx: {
      waitUntil(promise) {
        pending.push(Promise.resolve(promise).catch(() => undefined))
      },
      passThroughOnException() {},
    },
    settle: () => Promise.all(pending),
  }
}

/** Read one client response fully and return the decoded SSE text. */
const readAll = async (response) => {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out += decoder.decode(value, { stream: true })
  }
  return out
}

/** Collect the visible text of every content delta in a client SSE transcript. */
const visibleText = (transcript) => {
  let text = ''
  for (const line of transcript.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    try {
      const chunk = JSON.parse(data)
      if (typeof chunk.choices?.[0]?.delta?.content === 'string') {
        text += chunk.choices[0].delta.content
      }
    } catch {
      /* ignore */
    }
  }
  return text
}

const fakeUpstream = (frames) =>
  new Response(frames, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })

test('continuity: a mid-stream drop is recovered seamlessly into one client stream', async () => {
  // Round 1: partial answer, then the connection dies (no finish, no [DONE]).
  const round1 = fakeUpstream([
    sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'First part of ' } }] }),
    sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'the answer.' } }] }),
  ].join(''))
  // Round 2: continuation completes with finish_reason + [DONE].
  const round2 = fakeUpstream([
    sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: ' Second part.' } }] }),
    sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: {}, finish_reason: 'stop' }] }),
    sseFrame('[DONE]'),
  ].join(''))

  const reopenedWith = []
  const { ctx, settle } = makeCtx()
  const completions = []
  const response = chat.proxyGemoStream(
    round1,
    ctx,
    async (usage) => {
      completions.push(usage)
    },
    {
      originalMessages: [{ role: 'user', content: 'write an essay' }],
      reopen: async (messages) => {
        reopenedWith.push(messages)
        return round2
      },
    },
  )
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')

  // One seamless text: the partial plus the continuation.
  assert.equal(visibleText(transcript), 'First part of the answer. Second part.')
  // Ends with the real [DONE] exactly once and a finish frame.
  assert.equal(transcript.includes('data: [DONE]'), true)
  assert.equal((transcript.match(/data: \[DONE\]/g) ?? []).length, 1)
  assert.equal(transcript.includes('"finish_reason":"stop"') || transcript.includes('"finish_reason": "stop"'), true)
  // The recovery round carried the partial text and the strict instruction.
  assert.equal(reopenedWith.length, 1)
  const messages = reopenedWith[0]
  assert.equal(messages[0].role, 'user')
  assert.equal(messages[1].role, 'assistant')
  assert.equal(messages[1].content, 'First part of the answer.')
  assert.equal(messages[2].role, 'user')
  assert.equal(
    typeof messages[2].content === 'string' && messages[2].content.includes('Continue your previous answer'),
    true,
  )
  // Accounting ran exactly once.
  assert.equal(completions.length, 1)
  // The honest recovery marker is visible as an SSE comment.
  assert.equal(transcript.includes(': gemo-continuity round=2'), true)
})

test('continuity: a failed reopen closes honestly — partial kept, no invented completion', async () => {
  const round1 = fakeUpstream(
    [sseFrame({ choices: [{ delta: { content: 'Partial only.' } }] })].join(''),
  )
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => null,
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(visibleText(transcript), 'Partial only.')
  assert.equal(transcript.includes('data: [DONE]'), false, 'no fabricated [DONE]')
  assert.equal(transcript.includes('finish_reason'), false, 'no fabricated finish_reason')
})

test('continuity: a non-OK reopen response also closes honestly', async () => {
  const round1 = fakeUpstream([sseFrame({ choices: [{ delta: { content: 'Partial.' } }] })].join(''))
  const failing = new Response('upstream error', { status: 500, headers: { 'Content-Type': 'text/plain' } })
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => failing,
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(visibleText(transcript), 'Partial.')
  assert.equal(transcript.includes('data: [DONE]'), false)
})

test('continuity: a drop while tool frames streamed never reopens (unsafe JSON)', async () => {
  const round1 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'I will call a tool.' } }] }),
      sseFrame({
        choices: [
          { delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'web', arguments: '{"q' } }] } },
        ],
      }),
    ].join(''),
  )
  let reopenCalls = 0
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => {
      reopenCalls += 1
      throw new Error('reopen must not be called')
    },
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(reopenCalls, 0)
  assert.equal(transcript.includes('data: [DONE]'), false)
  assert.equal(visibleText(transcript), 'I will call a tool.')
})

test('continuity: the seam strips a repeated tail at the join and never drops new text', async () => {
  // Round 1 ends mid-sentence: "...the answer." and round 2 wrongly restarts
  // with "the answer." again before continuing — the seam must strip it.
  const round1 = fakeUpstream([sseFrame({ choices: [{ delta: { content: 'The result is the answer.' } }] })].join(''))
  const round2 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'the answer.' } }] }),
      sseFrame({ choices: [{ delta: { content: ' Continue here.' } }] }),
      sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => round2,
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(visibleText(transcript), 'The result is the answer. Continue here.')
})

test('continuity: a diverging continuation is delivered in full after hold-back', async () => {
  const round1 = fakeUpstream([sseFrame({ choices: [{ delta: { content: 'Alpha beta gamma.' } }] })].join(''))
  // The new text shares a short pending prefix with the tail, then diverges.
  const round2 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'gamma' } }] }),
      sseFrame({ choices: [{ delta: { content: ' delta continues now.' } }] }),
      sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => round2,
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  // Exact 1:1 with the client seam contract: "gamma" is held while it is a
  // pending overlap, then the whole raw round is released once it diverges —
  // hold-back never deletes real new text, only an exact suffix match strips.
  assert.equal(visibleText(transcript), 'Alpha beta gamma.gamma delta continues now.')
})

test('continuity: a lone [DONE] without finish_reason is held, recovered, and flushed once at the end', async () => {
  const round1 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'Half.' } }] }),
      // Lone [DONE]: no finish_reason — a truncation marker, not completion.
      sseFrame('[DONE]'),
    ].join(''),
  )
  const round2 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: ' Other half.' } }] }),
      sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => round2,
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(visibleText(transcript), 'Half. Other half.')
  assert.equal((transcript.match(/data: \[DONE\]/g) ?? []).length, 1, 'exactly one [DONE]')
})

test('continuity: a zero-progress drop retries the original request once, then closes honestly', async () => {
  // Round 1: headers then EOF with zero frames delivered.
  const round1 = fakeUpstream('')
  let reopenCalls = 0
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'original question' }],
    reopen: async (messages) => {
      reopenCalls += 1
      // The zero-progress retry replays the ORIGINAL messages (no assistant partial).
      assert.equal(messages.length, 1)
      assert.equal(messages[0].content, 'original question')
      // Second reopen (if any) must not happen after a second zero-progress
      // round: the budget for plain retries is one.
      return fakeUpstream('')
    },
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(reopenCalls, 1, 'exactly one plain retry')
  assert.equal(transcript.includes('data: [DONE]'), false)
})

test('continuity: a drop during the thinking phase continues from the partial reasoning', async () => {
  const round1 = fakeUpstream(
    [sseFrame({ choices: [{ delta: { reasoning_content: 'thinking about ' } }] })].join(''),
  )
  const reopenedWith = []
  const round2 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { reasoning_content: 'more.' } }] }),
      sseFrame({ choices: [{ delta: { content: 'The answer.' } }] }),
      sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async (messages) => {
      reopenedWith.push(messages)
      return round2
    },
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(visibleText(transcript), 'The answer.')
  const messages = reopenedWith[0]
  assert.equal(messages[1].role, 'assistant')
  assert.equal(messages[1].content, '')
  assert.equal(messages[1].reasoning_content, 'thinking about ')
  assert.equal(messages[2].role, 'user')
})

test('continuity: usage from every round is summed once for accounting', async () => {
  const round1 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'Part one. ' } }] }),
      sseFrame({ usage: { prompt_tokens: 5, completion_tokens: 7 }, choices: [{ delta: {} }] }),
    ].join(''),
  )
  const round2 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'Part two.' } }] }),
      sseFrame({ usage: { prompt_tokens: 9, completion_tokens: 11 }, choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  const { ctx, settle } = makeCtx()
  const completions = []
  const response = chat.proxyGemoStream(
    round1,
    ctx,
    async (usage) => {
      completions.push(usage)
    },
    { originalMessages: [{ role: 'user', content: 'q' }], reopen: async () => round2 },
  )
  await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.deepEqual(completions, [{ prompt: 14, completion: 18 }])
})

test('continuity: an idle upstream that already delivered text is recovered, not dropped', async () => {
  // Real socket: writes a partial, then goes silent forever.
  const srv = await startServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(sseFrame({ choices: [{ delta: { content: 'Before the silence.' } }] }))
    // never ends, never times out server-side
  })
  try {
    const upstreamResponse = await fetch(`${srv.url}/`)
    const { ctx, settle } = makeCtx()
    const round2 = fakeUpstream(
      [
        sseFrame({ choices: [{ delta: { content: ' After the silence.' } }] }),
        sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        sseFrame('[DONE]'),
      ].join(''),
    )
    const response = chat.proxyGemoStream(upstreamResponse, ctx, async () => {}, {
      idleTimeoutMs: 120,
      originalMessages: [{ role: 'user', content: 'q' }],
      reopen: async () => round2,
    })
    const transcript = await deadline(readAll(response), 5_000, 'idle recovery')
    await deadline(settle(), 5_000, 'waitUntil')
    assert.equal(visibleText(transcript), 'Before the silence. After the silence.')
    assert.equal((transcript.match(/data: \[DONE\]/g) ?? []).length, 1)
  } finally {
    await srv.close()
  }
})

test('continuity: a completed round is never continued (regression guard)', async () => {
  const round1 = fakeUpstream(
    [
      sseFrame({ choices: [{ delta: { content: 'Complete.' } }] }),
      sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseFrame('[DONE]'),
    ].join(''),
  )
  let reopenCalls = 0
  const { ctx, settle } = makeCtx()
  const response = chat.proxyGemoStream(round1, ctx, async () => {}, {
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => {
      reopenCalls += 1
      throw new Error('reopen must not be called for a completed stream')
    },
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(reopenCalls, 0)
  assert.equal((transcript.match(/data: \[DONE\]/g) ?? []).length, 1)
  assert.equal(visibleText(transcript), 'Complete.')
})

test('continuity: an upstream READER ERROR (socket destroyed mid-answer) is a recoverable drop, not a client loss', async () => {
  // Regression for the live v2.12.0 finding: the real drop manifests as a
  // reader.read() rejection (TCP reset), and the first engine build wrongly
  // classified every catch as "client gone" and never recovered.
  const srv = await startServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(sseFrame({ choices: [{ delta: { content: 'Before the socket ' } }] }))
    res.write(sseFrame({ choices: [{ delta: { content: 'is destroyed.' } }] }))
    // Let the bytes leave the server first, then destroy the TCP socket
    // mid-stream: no finish, no [DONE] — a hard reset.
    setTimeout(() => res.socket?.destroy(), 40)
  })
  try {
    const upstreamResponse = await fetch(`${srv.url}/`)
    const { ctx, settle } = makeCtx()
    const round2 = fakeUpstream(
      [
        sseFrame({ choices: [{ delta: { content: ' Recovered continuation.' } }] }),
        sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        sseFrame('[DONE]'),
      ].join(''),
    )
    const response = chat.proxyGemoStream(upstreamResponse, ctx, async () => {}, {
      originalMessages: [{ role: 'user', content: 'q' }],
      reopen: async () => round2,
    })
    const transcript = await deadline(readAll(response), 5_000, 'reader-error recovery')
    await deadline(settle(), 5_000, 'waitUntil')
    assert.equal(visibleText(transcript), 'Before the socket is destroyed. Recovered continuation.')
    assert.equal((transcript.match(/data: \[DONE\]/g) ?? []).length, 1)
    assert.equal(transcript.includes(': gemo-continuity round=2'), true)
  } finally {
    await srv.close()
  }
})

test('continuity: recovery budget is bounded — honest close after maxRounds', async () => {
  const dropAfterDrop = () =>
    fakeUpstream([sseFrame({ choices: [{ delta: { content: 'x' } }] })].join(''))
  const { ctx, settle } = makeCtx()
  let reopenCalls = 0
  const response = chat.proxyGemoStream(dropAfterDrop(), ctx, async () => {}, {
    maxRounds: 2,
    originalMessages: [{ role: 'user', content: 'q' }],
    reopen: async () => {
      reopenCalls += 1
      return dropAfterDrop()
    },
  })
  const transcript = await deadline(readAll(response), 5_000, 'client stream')
  await deadline(settle(), 5_000, 'waitUntil')
  assert.equal(reopenCalls, 1, 'maxRounds=2 → exactly one recovery round')
  assert.equal(transcript.includes('data: [DONE]'), false)
})
