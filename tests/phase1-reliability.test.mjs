#!/usr/bin/env node
/**
 * Phase 1 — Stream & Provider Reliability (strict tests).
 *
 * Covers:
 *  - shared 429 cooldown across requests; background fail-fast during cooldown
 *  - transient 502/503/504 and network-error retries; 500 never retried
 *  - background requests: single attempt, blocked while a main turn is active
 *  - non-stream client abort cancels the upstream body read (499)
 *  - SSE pass-through: coalesced frames, preserved content, one [DONE]
 *  - background work gate: serialized lane, waits for main turn, aborted by a new turn
 *  - background request marker on the transport
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const upstream = await loadUnit('worker/src/upstream')
const chat = await loadUnit('worker/src/chat')
const backgroundWork = await loadUnit('src/services/chat/backgroundWork')
const requestPriority = await loadUnit('src/services/api/requestPriority')

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms))

const deadline = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ])

const startServer = async (handler) => {
  const server = http.createServer(handler)
  await new Promise((resolveReady, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveReady)
  })
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

const sseFrame = (payload) =>
  `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`

const makeDb = () => {
  const runs = []
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          statement.values = values
          return statement
        },
        async run() {
          runs.push({ sql, values: statement.values })
          return { success: true, meta: { changes: 1 } }
        },
        async first() {
          return null
        },
        async all() {
          return { results: [] }
        },
      }
      return statement
    },
    async batch(statements) {
      return statements.map(() => ({ success: true }))
    },
  }
  return { db, runs }
}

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

const makeEnv = (db, baseUrl) => ({
  DB: db,
  FIREBASE_API_KEY: 'fb-key',
  FIREBASE_PROJECT_ID: 'gemo-test',
  GEMO_BASE_URL: baseUrl,
  GEMO_API_KEY: 'gemo-test-key',
  GEMO_VERSION: '2.24.0',
})

const withFirebaseStub = async (fn) => {
  const realFetch = globalThis.fetch
  const nonFirebase = []
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.startsWith('https://identitytoolkit.googleapis.com/')) {
      return new Response(
        JSON.stringify({ users: [{ localId: 'u1', email: 'u@gemo.example', displayName: 'U' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    nonFirebase.push(url)
    return realFetch(input, init)
  }
  try {
    return await fn({ nonFirebase })
  } finally {
    globalThis.fetch = realFetch
  }
}

const chatRequest = (body, init = {}) =>
  new Request('https://gemo.example/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer worker-test-token', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  })

/* ------------------------------------------------------------------------- */
/* Upstream retry / cooldown / priority                                      */
/* ------------------------------------------------------------------------- */

test('upstream: 502/503/504 are retried, 500 is not', async () => {
  for (const status of [502, 503, 504]) {
    let calls = 0
    const sleeps = []
    const outcome = await upstream.fetchUpstreamWithRetry(
      'https://provider.example/v1/chat/completions',
      { method: 'POST' },
      {
        fetcher: async () => {
          calls += 1
          return calls === 1
            ? new Response('busy', { status })
            : new Response('{}', { status: 200 })
        },
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      }
    )
    assert.equal(calls, 2, `status ${status} retried once`)
    assert.equal(outcome.response.status, 200)
    assert.equal(sleeps.length, 1)
  }
  assert.equal(upstream.isRetryableUpstreamStatus(500), false)
  assert.equal(upstream.isRetryableUpstreamStatus(429), true)
  let calls = 0
  const outcome = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      fetcher: async () => {
        calls += 1
        return new Response('fault', { status: 500 })
      },
      sleep: async () => {
        throw new Error('500 must never sleep/retry')
      },
    }
  )
  assert.equal(calls, 1)
  assert.equal(outcome.response.status, 500)
})

test('upstream: a network rejection is retried, then succeeds or rethrows honestly', async () => {
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      fetcher: async () => {
        calls += 1
        if (calls === 1) throw new TypeError('fetch failed')
        return new Response('{}', { status: 200 })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }
  )
  assert.equal(calls, 2)
  assert.equal(outcome.response.status, 200)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] >= 800 && sleeps[0] <= 1200)

  let failedCalls = 0
  await assert.rejects(
    upstream.fetchUpstreamWithRetry(
      'https://provider.example/v1/chat/completions',
      { method: 'POST' },
      {
        maxAttempts: 2,
        fetcher: async () => {
          failedCalls += 1
          throw new TypeError('network down')
        },
        sleep: async () => {},
      }
    ),
    /network down/
  )
  assert.equal(failedCalls, 2)
})

test('upstream: a 429 sets the shared cooldown, and the next request waits for it', async () => {
  upstream.resetProviderCooldown()
  let clock = 10_000
  const observedDuringSleep = []
  let calls = 0
  const outcome = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      coordinateCooldown: true,
      now: () => clock,
      sleep: async (ms) => {
        observedDuringSleep.push(upstream.providerCooldownRemainingMs(clock))
        clock += ms
      },
      fetcher: async () => {
        calls += 1
        return calls === 1
          ? new Response('rate limited', { status: 429, headers: { 'Retry-After': '3' } })
          : new Response('{}', { status: 200 })
      },
    }
  )
  assert.equal(outcome.response.status, 200)
  assert.equal(observedDuringSleep[0], 3_000, 'Retry-After 3s is visible as a shared cooldown')

  // A second request arriving while the cooldown is still active waits before fetching.
  let clock2 = 20_000
  const sleeps2 = []
  let calls2 = 0
  upstream.resetProviderCooldown()
  upstream.noteProviderCooldown(clock2 + 5_000)
  const second = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      coordinateCooldown: true,
      now: () => clock2,
      sleep: async (ms) => {
        sleeps2.push(ms)
        clock2 += ms
      },
      fetcher: async () => {
        calls2 += 1
        return new Response('{}', { status: 200 })
      },
    }
  )
  assert.equal(calls2, 1)
  assert.deepEqual(sleeps2, [5_000])
  assert.equal(second.waitedMs, 5_000)
  upstream.resetProviderCooldown()
})

test('upstream: background request fails fast during cooldown without calling the provider', async () => {
  upstream.resetProviderCooldown()
  let clock = 50_000
  let calls = 0
  upstream.noteProviderCooldown(clock + 5_000)
  const outcome = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      maxAttempts: 1,
      skipDuringCooldown: true,
      now: () => clock,
      sleep: async () => {
        throw new Error('must not sleep')
      },
      fetcher: async () => {
        calls += 1
        return new Response('{}', { status: 200 })
      },
    }
  )
  assert.equal(calls, 0, 'provider is not called during cooldown')
  assert.equal(outcome.response.status, 429)
  assert.equal(outcome.response.headers.get('Retry-After'), '5')
  assert.equal(outcome.attempts, 0)
  upstream.resetProviderCooldown()
})

test('upstream: background maxAttempts=1 never retries a 429', async () => {
  upstream.resetProviderCooldown()
  let calls = 0
  const sleeps = []
  const outcome = await upstream.fetchUpstreamWithRetry(
    'https://provider.example/v1/chat/completions',
    { method: 'POST' },
    {
      maxAttempts: 1,
      skipDuringCooldown: true,
      fetcher: async () => {
        calls += 1
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '4' } })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }
  )
  assert.equal(calls, 1)
  assert.equal(sleeps.length, 0)
  assert.equal(outcome.response.status, 429)
  assert.equal(outcome.attempts, 1)
})

/* ------------------------------------------------------------------------- */
/* Worker: cancellation, priority, SSE pass-through                          */
/* ------------------------------------------------------------------------- */

test('worker chat: client abort during a non-stream body cancels upstream and returns 499', async () => {
  let markClosed
  const upstreamClosed = new Promise((resolveClosed) => {
    markClosed = resolveClosed
  })
  const srv = await startServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"choices":[{"message":{"content":"partial')
      res.on('close', () => markClosed())
    })
  })
  try {
    const { db } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx } = makeCtx()
    const controller = new AbortController()
    await withFirebaseStub(async () => {
      const pending = chat.handleChatCompletions(
        chatRequest({ messages: [{ role: 'user', content: 'hi' }] }, { signal: controller.signal }),
        env,
        ctx
      )
      await delay(60)
      controller.abort(new Error('client cancelled'))
      const response = await deadline(pending, 2_000, 'aborted non-stream response')
      assert.equal(response.status, 499)
      const body = await response.json()
      assert.equal(body.error.type, 'cancelled')
    })
    await deadline(upstreamClosed, 2_000, 'upstream closed after client abort')
    assert.equal(chat.activeMainTurnsForUser('u1'), 0, 'main turn released after abort')
  } finally {
    await srv.close()
  }
})

test('worker chat: background work is blocked while a main turn is active, then allowed', async () => {
  let upstreamCalls = 0
  const srv = await startServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      upstreamCalls += 1
      const payload = JSON.parse(raw)
      if (payload.stream === true) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'hi' } }] }))
        // Hold the main stream open until the client aborts.
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            model: 'deepseek-v4.1-flash-1017',
            choices: [{ message: { role: 'assistant', content: 'background ok' } }],
            usage: { prompt_tokens: 3, completion_tokens: 2 },
          })
        )
      }
    })
  })
  try {
    const { db } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx, settle } = makeCtx()
    const controller = new AbortController()
    await withFirebaseStub(async () => {
      const mainResponse = await chat.handleChatCompletions(
        chatRequest(
          { stream: true, messages: [{ role: 'user', content: 'main' }] },
          { signal: controller.signal }
        ),
        env,
        ctx
      )
      assert.equal(mainResponse.status, 200)
      const reader = mainResponse.body.getReader()
      const first = await deadline(reader.read(), 2_000, 'first main chunk')
      assert.ok(new TextDecoder().decode(first.value).includes('"content":"hi"'))
      assert.equal(chat.activeMainTurnsForUser('u1'), 1, 'main turn is active')

      const blocked = await chat.handleChatCompletions(
        chatRequest(
          { messages: [{ role: 'user', content: 'title' }] },
          { headers: { Authorization: 'Bearer worker-test-token', 'Content-Type': 'application/json', 'x-gemo-background': '1' } }
        ),
        env,
        ctx
      )
      assert.equal(blocked.status, 429, 'background request is deferred while main is active')
      assert.equal(blocked.headers.get('Retry-After'), '2')
      const blockedBody = await blocked.json()
      assert.equal(blockedBody.error.type, 'provider_rate_limited')
      assert.equal(upstreamCalls, 1, 'background request made no upstream call')

      controller.abort()
      for (;;) {
        const next = await deadline(reader.read(), 2_000, 'main stream end')
        if (next.done) break
      }
      await deadline(settle(), 2_000, 'main accounting settle')
      assert.equal(chat.activeMainTurnsForUser('u1'), 0, 'main turn released')

      const allowed = await chat.handleChatCompletions(
        chatRequest(
          { messages: [{ role: 'user', content: 'title' }] },
          { headers: { Authorization: 'Bearer worker-test-token', 'Content-Type': 'application/json', 'x-gemo-background': '1' } }
        ),
        env,
        ctx
      )
      assert.equal(allowed.status, 200)
      const allowedBody = await allowed.json()
      assert.equal(allowedBody.choices[0].message.content, 'background ok')
      assert.equal(upstreamCalls, 2, 'background request reached upstream after the main turn')
      await settle()
    })
  } finally {
    await srv.close()
  }
})

test('worker stream: one upstream read of many frames becomes one coalesced client chunk with intact content', async () => {
  const frames = [
    sseFrame({
      model: 'deepseek-v4.1-flash-1017',
      choices: [{ delta: { content: 'A "quoted" \\ line\n' } }],
    }),
    sseFrame({ choices: [{ delta: { content: 'مرحبا' } }] }),
    sseFrame({
      model: 'deepseek-v4.1-flash-1017',
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    }),
    sseFrame('[DONE]'),
  ].join('')
  const bytes = new TextEncoder().encode(frames)
  const upstreamResponse = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }
  )
  const { ctx, settle } = makeCtx()
  const completions = []
  const response = chat.proxyGemoStream(upstreamResponse, ctx, async (usage) => {
    completions.push(usage)
  })
  const reader = response.body.getReader()
  const first = await deadline(reader.read(), 2_000, 'first coalesced chunk')
  assert.equal(first.done, false)
  const chunkText = new TextDecoder().decode(first.value)
  assert.ok(chunkText.includes('"content":"A \\"quoted\\" \\\\ line\\n"'), 'escaped content is intact')
  assert.ok(chunkText.includes('مرحبا'), 'second frame is in the same coalesced chunk')
  assert.ok(chunkText.includes('"model":"DeepSeek-V4.1-Flash-1017"'), 'model is unified to the default public id')
  assert.equal((chunkText.match(/data: \[DONE\]/g) ?? []).length, 1, 'exactly one [DONE]')
  assert.ok(chunkText.includes('"finish_reason":"stop"'))
  const second = await deadline(reader.read(), 2_000, 'stream end')
  assert.equal(second.done, true, 'one upstream read produced one client chunk')
  await deadline(settle(), 2_000, 'settle')
  assert.deepEqual(completions, [{ prompt: 4, completion: 2 }])
})

/* ------------------------------------------------------------------------- */
/* Client background gate + marker                                           */
/* ------------------------------------------------------------------------- */

test('background gate: a background task waits for the active main turn', async () => {
  const main = backgroundWork.beginMainTurn()
  let ran = false
  const task = backgroundWork.runBackgroundTask(main.signal, async () => {
    ran = true
    return 'done'
  })
  await delay(15)
  assert.equal(ran, false, 'task must not run during the main turn')
  main.end()
  assert.equal(await task, 'done')
  assert.equal(ran, true)
})

test('background gate: tasks run one at a time in a single lane', async () => {
  const signal = backgroundWork.beginTurnBackground()
  const events = []
  let releaseFirst
  const firstGate = new Promise((resolveGate) => {
    releaseFirst = resolveGate
  })
  const first = backgroundWork.runBackgroundTask(signal, async () => {
    events.push('a-start')
    await firstGate
    events.push('a-end')
    return 'A'
  })
  await delay(10)
  const second = backgroundWork.runBackgroundTask(signal, async () => {
    events.push('b-start')
    return 'B'
  })
  await delay(15)
  assert.deepEqual(events, ['a-start'], 'the second background task waits for the first')
  releaseFirst()
  assert.equal(await first, 'A')
  assert.equal(await second, 'B')
  assert.deepEqual(events, ['a-start', 'a-end', 'b-start'])
})

test('background gate: a new main turn aborts queued and in-flight background signals', async () => {
  const main1 = backgroundWork.beginMainTurn()
  const queued = backgroundWork.runBackgroundTask(main1.signal, async () => 'never')
  const firstSignal = main1.signal
  main1.end()
  const main2 = backgroundWork.beginMainTurn()
  assert.equal(firstSignal.aborted, true, 'new main turn aborts the old background signal')
  assert.equal(await queued, null, 'aborted background task is refused')
  assert.notEqual(backgroundWork.currentBackgroundSignal(), firstSignal)
  main2.end()
})

test('background gate: an already-aborted signal never runs the task', async () => {
  const controller = new AbortController()
  controller.abort()
  let ran = false
  const result = await backgroundWork.runBackgroundTask(controller.signal, async () => {
    ran = true
    return 1
  })
  assert.equal(result, null)
  assert.equal(ran, false)
})

test('request priority: marked background signals add the worker header, normal calls do not', () => {
  const openai = read('src/services/api/openai.ts')
  assert.ok(openai.includes("'x-gemo-background': '1'"), 'transport attaches the background header')
  assert.ok(openai.includes('isBackgroundSignal(signal)'), 'header is gated by the marked signal')

  const controller = new AbortController()
  assert.equal(requestPriority.isBackgroundSignal(controller.signal), false)
  const marked = requestPriority.markBackgroundSignal(controller.signal)
  assert.equal(marked, controller.signal)
  assert.equal(requestPriority.isBackgroundSignal(marked), true)

  const patient = read('src/services/api/patientComplete.ts')
  assert.ok(patient.includes('markBackgroundSignal(controller.signal)'), 'patient calls are marked')
  assert.ok(patient.includes('runBackgroundTask('), 'patient calls use the background lane')
  assert.ok(
    patient.includes('completeText(context, request, signal)'),
    'the exact request call shape is preserved'
  )
  const workerChat = read('worker/src/chat.ts')
  assert.ok(workerChat.includes("request.headers.get('x-gemo-background') === '1'"))
  assert.ok(workerChat.includes('activeMainTurnsForUser'), 'worker guards active main turns')
})
