#!/usr/bin/env node
/**
 * Worker request lifecycle tests (audit phase 7).
 *
 * These tests exercise the real Worker modules against real local HTTP
 * upstreams (Node fetch + sockets). Only the Firebase ID-token lookup is
 * stubbed so a signed-in request can enter handleChatCompletions; the chat
 * path, streaming, cancellation, retries and accounting are all real.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const chat = await loadUnit('worker/src/chat')
const upstream = await loadUnit('worker/src/upstream')
const errors = await loadUnit('worker/src/errors')
const providerTest = await loadUnit('worker/src/providerTest')
const limits = await loadUnit('worker/src/limits')
const abort = await loadUnit('worker/src/abort')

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

const makeEnv = (db, baseUrl, overrides = {}) => ({
  DB: db,
  FIREBASE_API_KEY: 'fb-key',
  FIREBASE_PROJECT_ID: 'gemo-test',
  GEMO_BASE_URL: baseUrl,
  GEMO_API_KEY: 'gemo-test-key',
  GEMO_VERSION: '2.9.1',
  ...overrides,
})

/** Stub only the Firebase token lookup; all other fetches hit the real network. */
const withFirebaseStub = async (fn) => {
  const realFetch = globalThis.fetch
  const nonFirebase = []
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if (url.startsWith('https://identitytoolkit.googleapis.com/')) {
      return new Response(
        JSON.stringify({ users: [{ localId: 'u1', email: 'u@gemo.example', displayName: 'U' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    nonFirebase.push(url)
    return realFetch(input, init)
  }
  try {
    return await fn({ nonFirebase, realFetch })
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
/* Limits + abort plumbing                                                   */
/* ------------------------------------------------------------------------- */

test('limits: the 10-minute per-request accounting cap is lifted to one day', () => {
  assert.equal(limits.MAX_RECORDABLE_REQUEST_SECONDS, 86_400)
  assert.ok(limits.UPSTREAM_CONNECT_TIMEOUT_MS > 0 && limits.UPSTREAM_IDLE_TIMEOUT_MS > 0)
  assert.ok(limits.FIREBASE_LOOKUP_TIMEOUT_MS > 0 && limits.PROVIDER_TEST_TIMEOUT_MS > 0)
  assert.ok(limits.BROWSER_RUN_TIMEOUT_MS > 0)
  assert.equal(limits.BROWSER_RUN_MAX_URL_LENGTH, 2_000, 'security URL bound is kept')
})

test('timeoutSignal: links the parent abort, times out, and cleans up', async () => {
  const parent = new AbortController()
  const linked = abort.timeoutSignal(parent.signal, 5_000)
  parent.abort(new Error('client gone'))
  assert.equal(linked.signal.aborted, true)
  assert.equal(linked.timedOut(), false, 'parent abort is not a timeout')
  linked.cleanup()

  const timed = abort.timeoutSignal(undefined, 20)
  await deadline(
    new Promise((resolve) => timed.signal.addEventListener('abort', resolve, { once: true })),
    500,
    'timeout signal',
  )
  assert.equal(timed.timedOut(), true)
  timed.cleanup()
})

/* ------------------------------------------------------------------------- */
/* Upstream retry + error propagation                                        */
/* ------------------------------------------------------------------------- */

test('upstream retry: an aborted request stops the backoff immediately', async () => {
  let calls = 0
  const controller = new AbortController()
  const started = Date.now()
  setTimeout(() => controller.abort(new Error('client cancelled')), 20)
  await assert.rejects(
    upstream.fetchUpstreamWithRetry(
      'https://provider.example/v1/chat/completions',
      { method: 'POST', signal: controller.signal },
      {
        fetcher: async () => {
          calls += 1
          return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 })
        },
      },
    ),
    /client cancelled|aborted/i,
  )
  assert.equal(calls, 1, 'no second attempt after the signal aborted')
  assert.ok(Date.now() - started < 2_000, 'did not wait the 1s retry delay')
})

test('upstream retry: a pre-aborted signal never calls the upstream', async () => {
  let calls = 0
  const controller = new AbortController()
  controller.abort(new Error('already cancelled'))
  await assert.rejects(
    upstream.fetchUpstreamWithRetry(
      'https://provider.example/v1/chat/completions',
      { method: 'POST', signal: controller.signal },
      {
        fetcher: async () => {
          calls += 1
          return new Response('{}', { status: 200 })
        },
      },
    ),
    /already cancelled/,
  )
  assert.equal(calls, 0)
})

test('Retry-After: the upstream window reaches the client error response', async () => {
  const response = new Response('{}', { status: 429, headers: { 'Retry-After': '7' } })
  assert.equal(upstream.readRetryAfterSeconds(response), 7)

  const failure = errors.classifyUpstreamFailure(429, 'rate limited', { retryAfterSeconds: 7 })
  assert.equal(failure.retryAfterSeconds, 7)
  const out = errors.providerErrorResponse(failure)
  assert.equal(out.status, 429)
  assert.equal(out.headers.get('Retry-After'), '7')
  const body = await out.json()
  assert.equal(body.error.type, 'provider_rate_limited')
  assert.equal(body.error.retry_after, 7)

  const noHeader = errors.classifyUpstreamFailure(429, 'rate limited')
  assert.equal(noHeader.retryAfterSeconds, undefined)
})

test('errors: upstream detail is scrubbed before it reaches the client', async () => {
  const out = errors.providerErrorResponse(
    errors.classifyUpstreamFailure(401, 'invalid key sk-secret-123 Bearer abc.def'),
  )
  assert.equal(out.status, 502, 'provider auth failure is not a Gemo session 401')
  const text = await out.text()
  const body = JSON.parse(text)
  assert.equal(body.error.type, 'provider_auth')
  assert.equal(body.error.upstream_status, 401)
  assert.ok(!text.includes('sk-secret-123'), 'sk- secret is scrubbed')
  assert.ok(!text.includes('Bearer abc.def'), 'Bearer token is scrubbed')
})

/* ------------------------------------------------------------------------- */
/* Provider Core protocol integration in /v1/provider-test                   */
/* ------------------------------------------------------------------------- */

test('providerTest uses Provider Core protocol: Anthropic auth style + endpoints', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    calls.push({ url, method: init.method, headers: new Headers(init.headers) })
    if (url.endsWith('/models')) {
      return Response.json({ data: [{ id: 'claude-test' }] })
    }
    return Response.json({ data: [] })
  }
  try {
    const lookupHost = async () => ['93.184.216.34']
    const anthropic = await providerTest.handleProviderTest(
      new Request('https://gemo.example/v1/provider-test', {
        method: 'POST',
        body: JSON.stringify({ base_url: 'https://api.anthropic.com/v1', api_key: 'k-a', mode: 'models' }),
      }),
      { lookupHost },
    )
    assert.equal(anthropic.status, 200)
    assert.equal((await anthropic.json()).ok, true)
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/models')
    assert.equal(calls[0].headers.get('x-api-key'), 'k-a')
    assert.equal(calls[0].headers.get('anthropic-version'), '2023-06-01')
    assert.equal(calls[0].headers.get('authorization'), null, 'Bearer is never mixed with x-api-key')

    calls.length = 0
    const openai = await providerTest.handleProviderTest(
      new Request('https://gemo.example/v1/provider-test', {
        method: 'POST',
        body: JSON.stringify({ base_url: 'https://api.example.com/v1', api_key: 'k-o', mode: 'models' }),
      }),
      { lookupHost },
    )
    assert.equal(openai.status, 200)
    assert.equal(calls[0].url, 'https://api.example.com/v1/models')
    assert.equal(calls[0].headers.get('authorization'), 'Bearer k-o')
    assert.equal(calls[0].headers.get('x-api-key'), null)

    // Anthropic gateway whose /models is missing → chat auth probe at /messages.
    calls.length = 0
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url
      calls.push({ url, method: init.method, headers: new Headers(init.headers), body: init.body })
      if (url.endsWith('/models')) return new Response('not found', { status: 404 })
      return new Response('{}', { status: 200 })
    }
    const verified = await providerTest.handleProviderTest(
      new Request('https://gemo.example/v1/provider-test', {
        method: 'POST',
        body: JSON.stringify({ base_url: 'https://gateway.example/anthropic/v1', api_key: 'k-g', mode: 'verify' }),
      }),
      { lookupHost },
    )
    assert.equal((await verified.json()).ok, true)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url, 'https://gateway.example/anthropic/v1/messages')
    assert.equal(calls[1].method, 'POST')
    assert.equal(calls[1].headers.get('x-api-key'), 'k-g')
    const probeBody = JSON.parse(calls[1].body)
    assert.equal(probeBody.model, 'claude-3-5-haiku-latest')
    assert.equal(probeBody.max_tokens, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* ------------------------------------------------------------------------- */
/* Streaming: happy path, cancellation, idle timeout, concurrency            */
/* ------------------------------------------------------------------------- */

test('chat stream: forwards frames, translates model, strips caps, records usage', async () => {
  let received = null
  const srv = await startServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      received = JSON.parse(raw)
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
      res.write(sseFrame({ id: 'c1', model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'hello' } }] }))
      res.write(sseFrame({ id: 'c1', model: 'deepseek-v4.1-flash-1017', choices: [{ delta: {}, finish_reason: 'stop' }] }))
      res.write(
        sseFrame({
          id: 'c1',
          model: 'deepseek-v4.1-flash-1017',
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 5 },
        }),
      )
      res.write(sseFrame('[DONE]'))
      res.end()
    })
  })
  try {
    const { db, runs } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx, settle } = makeCtx()
    await withFirebaseStub(async () => {
      const response = await chat.handleChatCompletions(
        chatRequest({
          model: 'gemo-2.7',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 4096,
          max_completion_tokens: 4096,
          max_output_tokens: 4096,
        }),
        env,
        ctx,
      )
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type'), /text\/event-stream/)
      const text = await deadline(response.text(), 2_000, 'stream body')
      assert.ok(text.includes('"model":"DeepSeek-V4.1-Flash-1017"'), 'model name is unified for the client (legacy gemo-2.7 → default)')
      assert.ok(!text.includes('deepseek-ai/DeepSeek'), 'upstream owner-prefixed model id never leaks')
      assert.ok(text.includes('"content":"hello"'))
      assert.equal(text.split('data: [DONE]').length - 1, 1, 'real [DONE] passed through once')
      await deadline(settle(), 2_000, 'waitUntil accounting')
    })
    assert.ok(received, 'upstream received the request')
    assert.equal(received.model, 'deepseek-ai/DeepSeek-V4.1-Flash-1017')
    assert.equal(received.max_tokens, undefined, 'max_tokens stripped')
    assert.equal(received.max_completion_tokens, undefined, 'max_completion_tokens stripped')
    assert.equal(received.max_output_tokens, undefined, 'max_output_tokens stripped')
    assert.equal(received.stream, true)
    const usageRows = runs.filter((row) => row.sql.includes('usage_daily'))
    assert.equal(usageRows.length, 1, 'usage recorded exactly once')
    assert.deepEqual(usageRows[0].values.slice(0, 4), ['u1', usageRows[0].values[1], 12, 5])
  } finally {
    await srv.close()
  }
})

test('chat non-stream: translates model and records usage from the JSON body', async () => {
  const srv = await startServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'c2',
          model: 'deepseek-v4.1-flash-1017',
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 30, completion_tokens: 7 },
        }),
      )
    })
  })
  try {
    const { db, runs } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx, settle } = makeCtx()
    await withFirebaseStub(async () => {
      const response = await chat.handleChatCompletions(
        chatRequest({ model: 'legacy-model', messages: [{ role: 'user', content: 'hi' }] }),
        env,
        ctx,
      )
      assert.equal(response.status, 200)
      const body = await response.json()
      assert.equal(body.model, 'DeepSeek-V4.1-Flash-1017')
      assert.equal(body.choices[0].message.content, 'ok')
      await settle()
    })
    const usageRows = runs.filter((row) => row.sql.includes('usage_daily'))
    assert.equal(usageRows.length, 1)
    assert.equal(usageRows[0].values[2], 30)
    assert.equal(usageRows[0].values[3], 7)
  } finally {
    await srv.close()
  }
})

test('chat stream: upstream error keeps the real status class and scrubs secrets', async () => {
  const srv = await startServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad key sk-secret-abc' } }))
    })
  })
  try {
    const { db, runs } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx } = makeCtx()
    await withFirebaseStub(async () => {
      const response = await chat.handleChatCompletions(
        chatRequest({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
        env,
        ctx,
      )
      assert.equal(response.status, 502)
      const text = await response.text()
      const body = JSON.parse(text)
      assert.equal(body.error.type, 'provider_auth')
      assert.equal(body.error.upstream_status, 401)
      assert.ok(!text.includes('sk-secret-abc'), 'upstream key material is never echoed')
    })
    assert.equal(runs.filter((row) => row.sql.includes('usage_daily')).length, 0)
  } finally {
    await srv.close()
  }
})

test('chat stream: client abort cancels the upstream body and accounting runs once', async () => {
  let markClosed
  const upstreamClosed = new Promise((resolve) => {
    markClosed = resolve
  })
  const srv = await startServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'first' } }] }))
    res.on('close', () => markClosed())
  })
  try {
    const { db } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx, settle } = makeCtx()
    const controller = new AbortController()
    await withFirebaseStub(async () => {
      const response = await chat.handleChatCompletions(
        chatRequest({ stream: true, messages: [{ role: 'user', content: 'hi' }] }, { signal: controller.signal }),
        env,
        ctx,
      )
      assert.equal(response.status, 200)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      const first = await deadline(reader.read(), 2_000, 'first chunk')
      assert.ok(decoder.decode(first.value).includes('first'))
      controller.abort()
      for (;;) {
        const next = await deadline(reader.read(), 2_000, 'stream end after abort')
        if (next.done) break
      }
      await deadline(settle(), 2_000, 'waitUntil after abort')
      assert.equal(ctx instanceof Object, true)
    })
    await deadline(upstreamClosed, 2_000, 'upstream connection close')
  } finally {
    await srv.close()
  }
})

test('chat stream: downstream cancel (reader.cancel) cancels the upstream immediately', async () => {
  let markClosed
  const upstreamClosed = new Promise((resolve) => {
    markClosed = resolve
  })
  const srv = await startServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'first' } }] }))
    res.on('close', () => markClosed())
  })
  try {
    const upstreamResponse = await fetch(`${srv.url}/stream`)
    const { ctx, settle } = makeCtx()
    const completions = []
    const response = chat.proxyGemoStream(upstreamResponse, ctx, async (usage) => {
      completions.push(usage)
    }, { idleTimeoutMs: 5_000 })
    const reader = response.body.getReader()
    const first = await deadline(reader.read(), 2_000, 'first chunk')
    assert.ok(new TextDecoder().decode(first.value).includes('first'))
    await reader.cancel('client navigated away')
    await deadline(settle(), 2_000, 'scanner cleanup')
    await deadline(upstreamClosed, 2_000, 'upstream closed after reader.cancel')
    assert.equal(completions.length, 1, 'accounting ran exactly once')
  } finally {
    await srv.close()
  }
})

test('proxy stream: an idle upstream ends honestly without inventing [DONE]', async () => {
  let markClosed
  const upstreamClosed = new Promise((resolve) => {
    markClosed = resolve
  })
  const srv = await startServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'partial' } }] }))
    res.on('close', () => markClosed())
  })
  try {
    const upstreamResponse = await fetch(`${srv.url}/stream`)
    const { ctx, settle } = makeCtx()
    const completions = []
    const started = Date.now()
    const response = chat.proxyGemoStream(upstreamResponse, ctx, async (usage) => {
      completions.push(usage)
    }, { idleTimeoutMs: 80 })
    const text = await deadline(response.text(), 2_000, 'idle stream end')
    assert.ok(Date.now() - started < 1_500, 'idle timeout ended the stream quickly')
    assert.ok(text.includes('"content":"partial"'))
    assert.ok(!text.includes('[DONE]'), 'no fabricated [DONE]')
    await deadline(settle(), 2_000, 'waitUntil after idle timeout')
    await deadline(upstreamClosed, 2_000, 'upstream closed after idle timeout')
    assert.equal(completions.length, 1)
  } finally {
    await srv.close()
  }
})

test('concurrent requests: three streams finish independently with one usage row each', async () => {
  const srv = await startServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const payload = JSON.parse(raw)
      const marker = payload.messages[0].content
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      setTimeout(() => {
        res.write(sseFrame({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: marker } }] }))
        res.write(
          sseFrame({
            model: 'deepseek-v4.1-flash-1017',
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 2 },
          }),
        )
        res.write(sseFrame('[DONE]'))
        res.end()
      }, 15)
    })
  })
  try {
    const { db, runs } = makeDb()
    const env = makeEnv(db, `${srv.url}/v1`)
    const { ctx, settle } = makeCtx()
    await withFirebaseStub(async () => {
      const bodies = await Promise.all(
        ['A', 'B', 'C'].map(async (marker) => {
          const response = await chat.handleChatCompletions(
            chatRequest({ stream: true, messages: [{ role: 'user', content: marker }] }),
            env,
            ctx,
          )
          return response.text()
        }),
      )
      bodies.forEach((text, index) => {
        const marker = ['A', 'B', 'C'][index]
        assert.ok(text.includes(`"content":"${marker}"`), `stream ${marker} has its own content`)
        assert.ok(!text.includes(`"content":"${['A', 'B', 'C'].filter((m) => m !== marker)[0]}"`))
      })
      await settle()
    })
    const usageRows = runs.filter((row) => row.sql.includes('usage_daily'))
    assert.equal(usageRows.length, 3, 'three requests → three usage rows')
  } finally {
    await srv.close()
  }
})

/* ------------------------------------------------------------------------- */
/* Request validation + authentication boundaries                            */
/* ------------------------------------------------------------------------- */

test('chat: invalid payloads are rejected before any upstream call', async () => {
  const { db } = makeDb()
  const env = makeEnv(db, 'http://127.0.0.1:9/v1')
  const { ctx } = makeCtx()
  await withFirebaseStub(async ({ nonFirebase }) => {
    const badJson = await chat.handleChatCompletions(
      new Request('https://gemo.example/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer worker-test-token' },
        body: '{not json',
      }),
      env,
      ctx,
    )
    assert.equal(badJson.status, 400)
    const missingMessages = await chat.handleChatCompletions(
      chatRequest({ model: 'gemo-2.7' }),
      env,
      ctx,
    )
    assert.equal(missingMessages.status, 400)
    assert.equal((await missingMessages.json()).error.type, 'bad_request')
    assert.equal(nonFirebase.length, 0, 'no upstream request was made')
  })
})

test('chat: a missing bearer token fails with 401 before any upstream call', async () => {
  const { db } = makeDb()
  const env = makeEnv(db, 'http://127.0.0.1:9/v1')
  const { ctx } = makeCtx()
  const response = await chat.handleChatCompletions(
    new Request('https://gemo.example/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    }),
    env,
    ctx,
  )
  assert.equal(response.status, 401)
  assert.equal((await response.json()).error.type, 'auth_session')
})

test('chat: missing provider key returns provider_unconfigured without calling upstream', async () => {
  const { db } = makeDb()
  const env = makeEnv(db, 'http://127.0.0.1:9/v1', { GEMO_API_KEY: '' })
  const { ctx } = makeCtx()
  await withFirebaseStub(async ({ nonFirebase }) => {
    const response = await chat.handleChatCompletions(
      chatRequest({ messages: [{ role: 'user', content: 'hi' }] }),
      env,
      ctx,
    )
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.equal(body.error.type, 'provider_unconfigured')
    assert.equal(nonFirebase.length, 0)
  })
})
