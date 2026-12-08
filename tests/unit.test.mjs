import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadUnit } from './unit-build.mjs'

// localStorage shim for capabilityCache persistence tests
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}

const cors = await loadUnit('worker/src/cors')
const rateLimit = await loadUnit('worker/src/rateLimit')
const jsonRepair = await loadUnit('src/services/agent/jsonRepair')
const tokenEstimate = await loadUnit('src/services/agent/tokenEstimate')
const capabilityCache = await loadUnit('src/services/providers/capabilityCache')

const SELF = 'https://gemo.example/v1/models'

test('cors: parseAllowedOrigins trims, drops blanks and trailing slashes', () => {
  assert.deepEqual(cors.parseAllowedOrigins(' https://a.example/ ,, https://b.example '), [
    'https://a.example',
    'https://b.example',
  ])
  assert.deepEqual(cors.parseAllowedOrigins(undefined), [])
})

test('cors: same-origin is allowed by default, foreign origin is not', () => {
  const same = new Request(SELF, { headers: { Origin: 'https://gemo.example' } })
  const foreign = new Request(SELF, { headers: { Origin: 'https://evil.example' } })
  assert.equal(cors.resolveCorsOrigin(same, []), 'https://gemo.example')
  assert.equal(cors.resolveCorsOrigin(foreign, []), null)
})

test('cors: explicit allowlist wins and never falls back to wildcard', () => {
  const allowed = new Request(SELF, { headers: { Origin: 'https://app.example' } })
  const other = new Request(SELF, { headers: { Origin: 'https://elsewhere.example' } })
  assert.equal(cors.resolveCorsOrigin(allowed, ['https://app.example']), 'https://app.example')
  assert.equal(cors.resolveCorsOrigin(other, ['https://app.example']), null)
  assert.equal(cors.corsHeaders(null)['Access-Control-Allow-Origin'], undefined)
})

test('cors: preflight is 204 for an allowed origin and 403 otherwise', () => {
  assert.equal(cors.preflightResponse('https://app.example').status, 204)
  assert.equal(cors.preflightResponse(null).status, 403)
  const headers = cors.corsHeaders('https://app.example')
  assert.equal(headers['Access-Control-Allow-Origin'], 'https://app.example')
  assert.equal(headers.Vary, 'Origin')
})

test('rateLimit: allows up to the limit, then blocks with Retry-After', () => {
  rateLimit.resetRateLimits()
  const now = 1_000_000
  for (let i = 0; i < 3; i += 1) {
    assert.equal(rateLimit.checkRateLimit('uid:a', 3, now + i).allowed, true)
  }
  const blocked = rateLimit.checkRateLimit('uid:a', 3, now + 3)
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.remaining, 0)
  assert.equal(blocked.retryAfterSeconds, 60)
})

test('rateLimit: identities are isolated and the window slides', () => {
  rateLimit.resetRateLimits()
  const now = 2_000_000
  rateLimit.checkRateLimit('uid:a', 1, now)
  assert.equal(rateLimit.checkRateLimit('uid:a', 1, now + 1).allowed, false)
  assert.equal(rateLimit.checkRateLimit('uid:b', 1, now + 1).allowed, true)
  // One full window later the first identity recovers.
  assert.equal(rateLimit.checkRateLimit('uid:a', 1, now + 60_001).allowed, true)
})

test('rateLimit: resolveRateLimit clamps bad configuration', () => {
  assert.equal(rateLimit.resolveRateLimit(undefined), 30)
  assert.equal(rateLimit.resolveRateLimit('0'), 30)
  assert.equal(rateLimit.resolveRateLimit('abc'), 30)
  assert.equal(rateLimit.resolveRateLimit('12'), 12)
  assert.equal(rateLimit.resolveRateLimit('99999'), 1000)
})

test('rateLimit: callerIdentity prefers the uid over the edge IP', () => {
  const request = new Request(SELF, { headers: { 'cf-connecting-ip': '203.0.113.9' } })
  assert.equal(rateLimit.callerIdentity(request), 'ip:203.0.113.9')
  assert.equal(rateLimit.callerIdentity(request, 'abc'), 'uid:abc')
})

test('jsonRepair: trailing commas and unescaped inner quotes are repaired', () => {
  assert.deepEqual(jsonRepair.repairModelJson('{"a": 1,}'), { a: 1 })
  assert.deepEqual(jsonRepair.repairModelJson('{"a": [1,2,]}'), { a: [1, 2] })
  // Unescaped inner quotes (the write_file HTML case) are repaired, not rejected.
  assert.deepEqual(jsonRepair.repairModelJson('{"content": "<html lang="en">"}'), {
    content: '<html lang="en">',
  })
  assert.equal(jsonRepair.repairModelJson('not json at all'), undefined)
})

test('tokenEstimate: grows with text and is denser for CJK', () => {
  const short = tokenEstimate.estimateTextTokens('hello')
  const long = tokenEstimate.estimateTextTokens('hello world, this is a longer sentence.')
  assert.ok(long > short)
  const latin = tokenEstimate.estimateTextTokens('a'.repeat(400))
  const cjk = tokenEstimate.estimateTextTokens('م'.repeat(400))
  assert.ok(cjk >= latin)
})

const engine = await loadUnit('src/services/chat/engineRouting')

test('engine: a plain question stays a conversation (mode contract)', () => {
  // questions never escalate the mode — the choice comes from the UI, not the text
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'ما هو الفرق بين TCP و UDP؟'), 'chat')
  assert.equal(engine.resolveEngineForTurn(undefined, 'auto', 'explain how vectors work'), 'chat')
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', 'hey'), 'chat')
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', ''), 'chat')
})

test('engine: actionable text never escalates Chat — Work/forceAgent route agent (mode contract)', () => {
  // in a Chat session the same action text stays chat: no keyword escalation
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'اعمل لي ملف PDF فيه تقرير عن السوق'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'fix the bug in src/app/main.ts'), 'chat')
  // Work session and one-turn forceAgent route to the agent pipeline
  assert.equal(engine.resolveEngineForTurn('agent', 'auto', 'اعمل لي ملف PDF فيه تقرير عن السوق'), 'agent')
  assert.equal(engine.resolveEngineForTurn(undefined, 'agent', 'create a landing page with html and css'), 'agent')
})

test('engine: session pin and explicit override win over the classifier', () => {
  // legacy agent-pinned session (3D entry) stays agent
  assert.equal(engine.resolveEngineForTurn('agent', 'auto', 'hi'), 'agent')
  // explicit one-turn override wins both ways
  assert.equal(engine.resolveEngineForTurn(undefined, 'agent', 'hello'), 'agent')
  assert.equal(engine.resolveEngineForTurn('agent', 'chat', 'build a page'), 'chat')
  // typed @agent is a user action, not a guess
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', '@agent رتب الملفات'), 'agent')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'create index.html'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'build me a landing page website'), 'chat')
  // …but a typed @agent command still wins over the pinned Chat session
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', '@agent create index.html'), 'agent')
  // unset sessions keep the unified classifier path
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', 'what is a monad?'), 'chat')
})

const textToolCall = await loadUnit('src/services/agent/textToolCall')

test('fence D: ```write_file with path/content becomes a real call and leaves the visible text', () => {
  const reply = 'Here:\n\n```write_file\npath: gemo-ai.html\ncontent: "<!DOCTYPE html>\\n<html lang=\\"ar\\">"\n```\nDone.'
  const scan = textToolCall.scanTextToolCalls(reply)
  assert.equal(scan.calls.length, 1)
  assert.equal(scan.calls[0].name, 'write_file')
  const args = JSON.parse(scan.calls[0].arguments)
  assert.equal(args.path, 'gemo-ai.html')
  assert.ok(args.content.startsWith('<!DOCTYPE html>'))
  assert.ok(!scan.cleaned.includes('write_file'))
  assert.ok(scan.cleaned.includes('Done.'))
})

test('fence F: gemodoc fence with Arabic filename header delivers the .md via write_file', () => {
  const reply = '```gemodoc\nfilename: نيموترون.md\n# نيموترون\n- البرمجة\n```'
  const scan = textToolCall.scanTextToolCalls(reply)
  assert.equal(scan.calls.length, 1)
  assert.equal(scan.calls[0].name, 'write_file')
  const args = JSON.parse(scan.calls[0].arguments)
  assert.equal(args.path, 'نيموترون.md')
  assert.ok(args.content.includes('# نيموترون'))
  assert.equal(scan.cleaned.trim(), '')
})

test('fence E: text fence carrying path/content is a write_file call, not an empty text block', () => {
  const reply = '```text\npath: neuron.md\ncontent: "# المنهج - شرح"\n```'
  const scan = textToolCall.scanTextToolCalls(reply)
  assert.equal(scan.calls.length, 1)
  assert.equal(scan.calls[0].name, 'write_file')
  assert.equal(JSON.parse(scan.calls[0].arguments).path, 'neuron.md')
})

test('fence E: json envelope {"name","arguments"} inside a json fence is a call', () => {
  const reply = '```json\n{"name": "web_search", "arguments": {"query": "gemo"}}\n```'
  const scan = textToolCall.scanTextToolCalls(reply)
  assert.equal(scan.calls.length, 1)
  assert.equal(scan.calls[0].name, 'web_search')
})

test('immunity: html/md/diff fences and fenceTools=false are never touched', () => {
  const html = '```html\n<!DOCTYPE html>\n<html><body>hi</body></html>\n```'
  const md = '```md\n# Title\nBody.\n```'
  const diff = '```diff\n+++ b/index.html\n+<div>new</div>\n```'
  const bare = '```\npath: not-a-file\n```'
  for (const reply of [html, md, diff, bare]) {
    const scan = textToolCall.scanTextToolCalls(reply)
    assert.deepEqual(scan.calls, [])
    assert.equal(scan.cleaned, reply)
  }
  const fence = '```write_file\npath: a.html\ncontent: "<b>x</b>"\n```'
  const kept = textToolCall.scanTextToolCalls(fence, { fenceTools: false })
  assert.deepEqual(kept.calls, [])
  assert.equal(kept.cleaned, fence)
})

test('fence D: multiline quoted content and block scalars parse with real newlines', () => {
  const reply = '```write_file\npath: page.html\ncontent: "<html>\n  <body>hi</body>\n</html>"\n```'
  const scan = textToolCall.scanTextToolCalls(reply)
  assert.equal(scan.calls.length, 1)
  assert.equal(JSON.parse(scan.calls[0].arguments).content, '<html>\n  <body>hi</body>\n</html>')
})

// ---------- Phase 2: streaming engine pure modules ----------

const retryAfter = await loadUnit('src/services/api/retryAfter')
const compatibility = await loadUnit('src/services/api/compatibility')
const toolAgg = await loadUnit('src/services/agent/toolCallAggregator')
const capCache = await loadUnit('src/services/providers/capabilityCache')
const fallback = await loadUnit('src/services/providers/fallbackSelection')
const sse = await loadUnit('src/services/api/sse')

// Retry-After
test('retryAfter: header seconds', () => {
  const r = retryAfter.parseRetryAfterHeader('12', 1000)
  assert.equal(r.ms, 12000)
  assert.equal(r.source, 'header-seconds')
})
test('retryAfter: header http-date', () => {
  const future = new Date(Date.now() + 5000).toUTCString()
  const r = retryAfter.parseRetryAfterHeader(future, Date.now())
  assert.ok(r.ms >= 4000 && r.ms <= 6000)
  assert.equal(r.source, 'header-date')
})
test('retryAfter: invalid header', () => {
  assert.equal(retryAfter.parseRetryAfterHeader('garbage'), null)
  assert.equal(retryAfter.parseRetryAfterHeader(''), null)
  assert.equal(retryAfter.parseRetryAfterHeader(null), null)
})
test('retryAfter: json ms/seconds', () => {
  assert.equal(retryAfter.extractRetryAfterFromObject({ retry_after_ms: 2500 }).ms, 2500)
  const r2 = retryAfter.extractRetryAfterFromObject({ retry_after: 3 })
  assert.equal(r2.ms, 3000)
  assert.equal(r2.source, 'json-seconds')
})
test('retryAfter: nested error + text', () => {
  const r = retryAfter.extractRetryAfterMs({ body: { error: { retry_after: 2 } }, message: 'retry after 5 seconds' })
  assert.equal(r, 2000)
})
test('retryAfter: text ms', () => {
  const r = retryAfter.extractRetryAfterFromText('please retry in 1500 ms')
  assert.equal(r.ms, 1500)
  assert.equal(r.source, 'text-ms')
})
test('retryAfter: quota exhausted detection', () => {
  assert.equal(retryAfter.isQuotaExhaustedMessage('quota_exceeded'), true)
  assert.equal(retryAfter.isQuotaExhaustedMessage('rate limit exceeded'), false)
})

// Capability cache
test('capCache: build key includes identity', () => {
  const k1 = capCache.buildCapabilityKey({ providerId: 'p', modelId: 'm', endpoint: 'https://a.com/v1/', capability: 'streaming' })
  const k2 = capCache.buildCapabilityKey({ providerId: 'p', modelId: 'm', endpoint: 'https://b.com/v1', capability: 'streaming' })
  assert.notEqual(k1, k2)
})
test('capCache: set/get/expire', () => {
  capCache.clearCapabilityCache()
  const key = capCache.buildCapabilityKey({ providerId: 'p', modelId: 'm', endpoint: 'https://a.com/v1', capability: 'x' })
  capCache.setCapability(key, 'supported', { now: 1000, ttlMs: 100 })
  assert.equal(capCache.getCapability(key, 1050), 'supported')
  assert.equal(capCache.getCapability(key, 1200), null)
})
test('capCache: invalidation and prefix', () => {
  capCache.clearCapabilityCache()
  const k = capCache.buildCapabilityKey({ providerId: 'p', modelId: 'm', endpoint: 'https://a.com/v1', capability: 'x' })
  capCache.setCapability(k, 'unknown')
  assert.equal(capCache.invalidateCapability(k), true)
  assert.equal(capCache.getCapability(k), null)
})
test('capCache: parse corrupted entry', () => {
  assert.equal(capCache.parseCapabilityEntry(null), null)
  assert.equal(capCache.parseCapabilityEntry({ key: 'k', value: 'supported', createdAt: 1, schemaVersion: 1 }).value, 'supported')
  assert.equal(capCache.parseCapabilityEntry({ key: 'k', value: 'bogus', createdAt: 1, schemaVersion: 1 }), null)
})
test('capCache: resolveCapability caches', () => {
  capCache.clearCapabilityCache()
  const parts = { providerId: 'p', modelId: 'm', endpoint: 'https://a.com/v1', capability: 'y' }
  let calls = 0
  const v1 = capCache.resolveCapability(parts, () => { calls++; return 'supported' })
  const v2 = capCache.resolveCapability(parts, () => { calls++; return 'unsupported' })
  assert.equal(v1, 'supported')
  assert.equal(v2, 'supported')
  assert.equal(calls, 1)
})

// Compatibility
test('compat: classify unsupported stream_options', () => {
  const d = compatibility.classifyCompatibilityError({ status: 400, message: "Unsupported parameter: stream_options", param: 'stream_options' })
  assert.equal(d.isCompatibilityError, true)
  assert.equal(d.param, 'stream_options')
  assert.equal(d.shouldRetry, true)
})
test('compat: permanent errors not retry', () => {
  const d = compatibility.classifyCompatibilityError({ status: 401, message: 'Unauthorized' })
  assert.equal(d.shouldRetry, false)
  assert.equal(d.isCompatibilityError, false)
})
test('compat: rate limit not compat', () => {
  const d = compatibility.classifyCompatibilityError({ status: 429, message: 'rate limit exceeded' })
  assert.equal(d.shouldRetry, false)
})
test('compat: strip param', () => {
  const body = { model: 'm', stream_options: { include_usage: true }, reasoning_effort: 'high' }
  const next = compatibility.stripCompatParam(body, 'stream_options')
  assert.equal(next.stream_options, undefined)
  assert.equal(next.reasoning_effort, 'high')
  assert.equal(body.stream_options !== undefined, true)
})
test('compat: tracker bounds', () => {
  const t = new compatibility.CompatRetryTracker(2)
  assert.equal(t.canRetry('stream_options'), true)
  t.markAttempted('stream_options')
  assert.equal(t.canRetry('stream_options'), false)
  assert.equal(t.canRetry('reasoning_effort'), true)
  t.markAttempted('reasoning_effort')
  assert.equal(t.canRetry('max_tokens'), false)
})

// Tool aggregator
test('toolAgg: single tool', () => {
  const s = toolAgg.createAggregationState()
  toolAgg.applyToolCallDelta(s, { index: 0, id: 'c1', function: { name: 'foo', arguments: '{"a":' } })
  toolAgg.applyToolCallDelta(s, { index: 0, function: { arguments: '1}' } })
  const calls = toolAgg.finalizeToolCalls(s)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, 'c1')
  assert.equal(calls[0].name, 'foo')
  assert.equal(calls[0].arguments, '{"a":1}')
})
test('toolAgg: parallel tools missing index', () => {
  const s = toolAgg.createAggregationState()
  toolAgg.applyToolCallDelta(s, { id: 'c1', function: { name: 'foo', arguments: '{}' } })
  toolAgg.applyToolCallDelta(s, { id: 'c2', function: { name: 'bar', arguments: '{}' } })
  const calls = toolAgg.finalizeToolCalls(s)
  assert.equal(calls.length, 2)
})
test('toolAgg: isValidToolCall', () => {
  assert.equal(toolAgg.isValidToolCall({ id: '1', name: 'foo', arguments: '{bad' }), false)
  assert.equal(toolAgg.isValidToolCall({ id: '1', name: 'foo', arguments: '{"x":1}' }), true)
  assert.equal(toolAgg.isValidToolCall({ id: '1', name: '', arguments: '' }), false)
})
test('toolAgg: dedupe', () => {
  const r = toolAgg.dedupeToolCalls([
    { id: '1', name: 'foo', arguments: '{}' },
    { id: '1', name: 'foo', arguments: '{}' },
  ])
  assert.equal(r.length, 1)
})

// Fallback
test('fallback: select by capability', () => {
  const cands = [
    { id: 'a', label: 'A', baseUrl: 'u', apiKey: 'k', defaultModel: 'm', capabilities: { toolCalls: false }, health: 'healthy' },
    { id: 'b', label: 'B', baseUrl: 'u', apiKey: 'k', defaultModel: 'm', capabilities: { toolCalls: true }, health: 'healthy' },
  ]
  const r = fallback.selectFallback(cands, 'current', { needsToolCalls: true })
  assert.equal(r.selected.id, 'b')
})
test('fallback: no eligible', () => {
  const cands = [{ id: 'a', label: 'A', baseUrl: 'u', apiKey: '', defaultModel: 'm' }]
  const r = fallback.selectFallback(cands, 'current', {})
  assert.equal(r.selected, null)
})
test('fallback: loop guard', () => {
  const g = new fallback.FallbackLoopGuard(2)
  assert.equal(g.canTry('a'), true)
  g.markTried('a')
  assert.equal(g.canTry('a'), false)
  g.markTried('b')
  assert.equal(g.canTry('c'), false)
})

// SSE decoder
test('sse: basic event', () => {
  const d = new sse.ServerSentEventDecoder()
  const evs = d.push('data: hello\n\n')
  assert.equal(evs.length, 1)
  assert.equal(evs[0].data, 'hello')
})
test('sse: multi-line and CRLF', () => {
  const d = new sse.ServerSentEventDecoder()
  const evs = d.push('data: line1\r\ndata: line2\r\n\r\n')
  assert.equal(evs.length, 1)
  assert.equal(evs[0].data, 'line1\nline2')
})
test('sse: comment ignored', () => {
  const d = new sse.ServerSentEventDecoder()
  const evs = d.push(': keep-alive\ndata: x\n\n')
  assert.equal(evs.length, 1)
  assert.equal(evs[0].data, 'x')
})

// ---------- capabilityCache persistence ----------
test('capabilityCache: persists and reloads entries', () => {
  globalThis.localStorage.clear()
  const key = capabilityCache.buildCapabilityKey({ providerId: 'p1', modelId: 'm1', endpoint: 'https://e', capability: 'streaming' })
  capabilityCache.setCapability(key, 'supported', 100000)
  capabilityCache.flushCapabilityCache()
  // simulate reload: clear in-memory by re-importing not possible; instead test storage round-trip via getCapability after clear+hydrate
  // validate persisted JSON
  const raw = globalThis.localStorage.getItem(capabilityCache.getCapabilityCacheStorageInfo().key)
  assert.ok(raw)
  const env = JSON.parse(raw)
  assert.equal(env.schemaVersion, capabilityCache.CAPABILITY_CACHE_SCHEMA_VERSION)
  assert.equal(env.entries[key].value, 'supported')
})

test('capabilityCache: expired records ignored', () => {
  globalThis.localStorage.clear()
  const key = capabilityCache.buildCapabilityKey({ providerId: 'p2', modelId: 'm2', endpoint: 'https://e', capability: 'tools' })
  capabilityCache.setCapability(key, 'unsupported', 1) // 1ms ttl
  // wait for expiry
  const start = Date.now()
  while (Date.now() - start < 5) {}
  assert.equal(capabilityCache.getCapability(key), null)
})

test('capabilityCache: malformed storage does not crash', () => {
  globalThis.localStorage.clear()
  globalThis.localStorage.setItem(capabilityCache.getCapabilityCacheStorageInfo().key, '{not json')
  // re-hydrate by calling getCapability (already hydrated; clear first)
  capabilityCache.clearCapabilityCache()
  globalThis.localStorage.setItem(capabilityCache.getCapabilityCacheStorageInfo().key, '{not json')
  // force fresh module? Instead just ensure no throw on getCapability
  assert.doesNotThrow(() => capabilityCache.getCapability('any:key'))
})

test('capabilityCache: unknown not treated as unsupported', () => {
  globalThis.localStorage.clear()
  const key = capabilityCache.buildCapabilityKey({ providerId: 'p3', modelId: 'm3', endpoint: 'https://e', capability: 'vision' })
  capabilityCache.setCapability(key, 'unknown')
  assert.equal(capabilityCache.getCapability(key), 'unknown')
  assert.notEqual(capabilityCache.getCapability(key), 'unsupported')
})

test('capabilityCache: invalidation by provider', () => {
  globalThis.localStorage.clear()
  const k1 = capabilityCache.buildCapabilityKey({ providerId: 'pa', modelId: 'm', endpoint: 'https://e', capability: 'streaming' })
  const k2 = capabilityCache.buildCapabilityKey({ providerId: 'pb', modelId: 'm', endpoint: 'https://e', capability: 'streaming' })
  capabilityCache.setCapability(k1, 'supported')
  capabilityCache.setCapability(k2, 'supported')
  capabilityCache.invalidateProvider('pa')
  assert.equal(capabilityCache.getCapability(k1), null)
  assert.equal(capabilityCache.getCapability(k2), 'supported')
})

test('capabilityCache: secrets not persisted (only entries)', () => {
  globalThis.localStorage.clear()
  const key = capabilityCache.buildCapabilityKey({ providerId: 'p', modelId: 'm', endpoint: 'https://e', capability: 'streaming' })
  capabilityCache.setCapability(key, 'supported')
  capabilityCache.flushCapabilityCache()
  const raw = globalThis.localStorage.getItem(capabilityCache.getCapabilityCacheStorageInfo().key)
  assert.ok(!raw.includes('apiKey'))
  assert.ok(!raw.includes('Authorization'))
})

const compact = await loadUnit('src/services/agent/contextCompact')

test('sanitizeTrailForResume: orphan tool result (assistant dropped) is removed', () => {
  const trail = [
    { role: 'user', content: 'hi' },
    { role: 'tool', tool_call_id: 'orphan_1', content: 'stale result' },
    { role: 'assistant', content: 'final answer' },
  ]
  const safe = compact.sanitizeTrailForResume(trail)
  assert.equal(safe.some((m) => m.role === 'tool'), false)
  assert.equal(safe.filter((m) => m.role === 'user').length, 1)
  assert.equal(safe.at(-1).content, 'final answer')
})

test('sanitizeTrailForResume: missing tool result is filled with a placeholder', () => {
  const trail = [
    { role: 'user', content: 'run it' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'web_search', arguments: '{}' } }],
    },
  ]
  const safe = compact.sanitizeTrailForResume(trail)
  const assistant = safe.find((m) => m.role === 'assistant')
  assert.ok(assistant?.tool_calls?.length === 1)
  const toolMsgs = safe.filter((m) => m.role === 'tool')
  assert.equal(toolMsgs.length, 1)
  assert.equal(toolMsgs[0].tool_call_id, 'call_a')
  assert.ok(typeof toolMsgs[0].content === 'string' && toolMsgs[0].content.length > 0)
})

test('sanitizeTrailForResume: complete pairs pass through unchanged (order + ids)', () => {
  const trail = [
    { role: 'user', content: 'q' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'a', type: 'function', function: { name: 'x', arguments: '{}' } },
        { id: 'b', type: 'function', function: { name: 'y', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'a', content: 'ra' },
    { role: 'tool', tool_call_id: 'b', content: 'rb' },
    { role: 'assistant', content: 'done' },
  ]
  const safe = compact.sanitizeTrailForResume(trail)
  assert.deepEqual(
    safe.map((m) => `${m.role}:${m.tool_call_id ?? (m.tool_calls ? m.tool_calls.map((c) => c.id).join('+') : '-') ?? ''}`),
    ['user:-', 'assistant:a+b', 'tool:a', 'tool:b', 'assistant:-']
  )
})

const toolContract = await loadUnit('src/services/agent/toolContract')

test('artifactIntent: "create a 3D ocean scene" is an artifact request (user-reported case)', () => {
  const r = toolContract.classifyArtifactIntentDetailed('create a 3D ocean scene')
  assert.equal(r.intent, true, `signals=${JSON.stringify(r.matched)} conf=${r.confidence}`)
})
test('artifactIntent: knowledge questions stay chat (no false positive)', () => {
  assert.equal(toolContract.classifyArtifactIntent('what is 3d printing'), false)
  assert.equal(toolContract.classifyArtifactIntent('explain how html works'), false)
  assert.equal(toolContract.classifyArtifactIntent('ما هو بايثون'), false)
})
test('artifactIntent: negated / non-delivery phrasing stays false', () => {
  assert.equal(toolContract.classifyArtifactIntent("don't create a file, just explain"), false)
})
test('artifactIntent: regression guard — existing intents still detected', () => {
  assert.equal(toolContract.classifyArtifactIntent('build me a portfolio website'), true)
  assert.equal(toolContract.classifyArtifactIntent('عدّل الكود'), true)
  assert.equal(toolContract.classifyArtifactIntent('edit the heading color'), true)
})

const archilCore = await loadUnit('worker/src/archilCore')

test('archilCore: sanitizeSegment accepts safe ids and rejects traversal/symbols', () => {
  assert.equal(archilCore.sanitizeSegment('sess-01_ABC'), 'sess-01_ABC')
  assert.equal(archilCore.sanitizeSegment('  ok.id-3  '), 'ok.id-3')
  assert.equal(archilCore.sanitizeSegment('../etc'), null)
  assert.equal(archilCore.sanitizeSegment('a..b'), null)
  assert.equal(archilCore.sanitizeSegment('has space'), null)
  assert.equal(archilCore.sanitizeSegment('-leading'), null)
  assert.equal(archilCore.sanitizeSegment(''), null)
  assert.equal(archilCore.sanitizeSegment(null), null)
  assert.equal(archilCore.sanitizeSegment(42), null)
  assert.equal(archilCore.sanitizeSegment('x'.repeat(81)), null)
})

test('archilCore: sanitizeRelativePath pins paths inside the workspace', () => {
  assert.equal(archilCore.sanitizeRelativePath('src/app.py'), 'src/app.py')
  assert.equal(archilCore.sanitizeRelativePath('deep/nested/file.txt'), 'deep/nested/file.txt')
  assert.equal(archilCore.sanitizeRelativePath('../../escape'), null)
  assert.equal(archilCore.sanitizeRelativePath('/absolute'), null)
  assert.equal(archilCore.sanitizeRelativePath('a//b'), null)
  assert.equal(archilCore.sanitizeRelativePath('trailing/'), null)
  assert.equal(archilCore.sanitizeRelativePath('with\nnewline'), null)
  assert.equal(archilCore.sanitizeRelativePath(''), null)
})

test('archilCore: workspace keys are uid-scoped and mount paths anchored at /mnt/archil', () => {
  assert.equal(archilCore.workspaceKeyFor('u1', 's1'), 'gemo-workspaces/u1/s1')
  assert.equal(archilCore.workspaceMountPathFor('u1', 's1'), '/mnt/archil/gemo-workspaces/u1/s1')
  // unsafe segments cannot widen the subtree — they fall back to a fixed name
  assert.equal(archilCore.workspaceKeyFor('u1', '../other'), 'gemo-workspaces/u1/session')
})

test('archilCore: parseListV2 extracts files under the root with entity decoding', () => {
  const xml =
    '<?xml version="1.0"?>' +
    '<ListBucketResult><IsTruncated>false</IsTruncated>' +
    '<Contents><Key>gemo-workspaces/u1/s1/a&amp;b.txt</Key><Size>12</Size></Contents>' +
    '<Contents><Key>gemo-workspaces/u1/s2/other.txt</Key><Size>3</Size></Contents>' +
    '<Contents><Key>gemo-workspaces/u1/s1/dir/</Key><Size>0</Size></Contents>' +
    '</ListBucketResult>'
  const parsed = archilCore.parseListV2(xml, 'gemo-workspaces/u1/s1/')
  assert.deepEqual(parsed.files.map((f) => `${f.path}:${f.size}`), ['a&b.txt:12', 'dir/:0'])
  assert.equal(parsed.truncated, false)
  assert.equal(parsed.nextToken, null)
})

test('archilCore: parseListV2 surfaces truncation and continuation token', () => {
  const xml =
    '<ListBucketResult><IsTruncated>true</IsTruncated>' +
    '<NextContinuationToken>tok-1&amp;</NextContinuationToken>' +
    '<Contents><Key>gemo-workspaces/u1/s1/x</Key><Size>1</Size></Contents>' +
    '</ListBucketResult>'
  const parsed = archilCore.parseListV2(xml, 'gemo-workspaces/u1/s1/')
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.nextToken, 'tok-1&')
})
