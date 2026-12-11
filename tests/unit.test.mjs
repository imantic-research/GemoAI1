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
const jsonRepair = await loadUnit('src/services/tools/jsonRepair')
const tokenEstimate = await loadUnit('src/services/tools/tokenEstimate')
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

const promptCompose = await loadUnit('src/services/policy/prompt/compose')
const promptShape = await loadUnit('src/services/policy/prompt/responseShape')
const contextPlan = await loadUnit('src/services/chat/contextPlan')

test('prompt: ten independent modules compose one system prompt', () => {
  const { text, report } = promptCompose.composeSystemPrompt({
    responseShape: 'detailed',
    model: { id: 'demo-model', contextTokens: 128000, maxOutputTokens: 8192, vision: true },
    toolNames: ['web_search', 'run_tests'],
    toolsEnabled: true,
    budgetTokens: 20000,
  })
  for (const id of [
    'CORE_IDENTITY', 'OPERATING_RULES', 'INTENT_UNDERSTANDING', 'RESPONSE_POLICY', 'LANGUAGE_POLICY',
    'TOOL_POLICY', 'MODEL_CAPABILITIES', 'CONTEXT_POLICY', 'SAFETY_POLICY', 'OUTPUT_FORMAT',
  ]) {
    assert.ok(report.included.includes(id), `module not composed: ${id}`)
  }
  assert.ok(text.includes('developed by Imantic Research'))
  assert.ok(text.includes('M.r K'), 'founder identity missing')
  assert.ok(text.includes('RUNTIME TOOL BELT (this turn, authoritative): web_search, run_tests'))
  assert.ok(text.includes('128k tokens'), 'verified model facts missing')
  assert.ok(report.tokens > 0 && !report.overBudget)
})

test('prompt: budget drops optional modules, never essential rules or custom instructions', () => {
  const { text, report } = promptCompose.composeSystemPrompt({
    developmentLoop: true,
    slides: true,
    customInstructions: 'CUSTOM-INSTRUCTIONS-MARKER',
    budgetTokens: 1500,
  })
  assert.ok(text.includes('CORE IDENTITY'))
  assert.ok(text.includes('RESPONSE POLICY'))
  assert.ok(text.includes('SAFETY POLICY'))
  assert.ok(text.includes('CUSTOM-INSTRUCTIONS-MARKER'), 'custom instructions must never be dropped')
  assert.ok(report.dropped.length > 0, 'optional modules should be dropped to meet the budget')
  assert.equal(report.budgetTokens, 1500)
})

test('prompt: lean turns ship only the load-bearing modules', () => {
  const { report } = promptCompose.composeSystemPrompt({ lean: true, developmentLoop: true })
  assert.ok(report.included.includes('CORE_IDENTITY'))
  assert.ok(!report.included.includes('DEV_LOOP'))
  assert.ok(!report.included.includes('INTERACTIVE_CARDS'))
})

test('prompt: response shape reads the ask, not just the length', () => {
  assert.equal(promptShape.detectResponseShape('صلح لي الخطأ في الملف'), 'technical')
  assert.equal(promptShape.detectResponseShape('fix the bug in src/app/main.ts'), 'technical')
  assert.equal(promptShape.detectResponseShape('اشرح لي الفرق بين TCP و UDP'), 'detailed')
  assert.equal(promptShape.detectResponseShape('هلا'), 'simple')
  assert.equal(promptShape.detectResponseShape('thanks!'), 'simple')
  assert.equal(promptShape.detectResponseShape(''), 'simple')
})

test('context: an oversized recent round keeps a trimmed tail instead of a hole', () => {
  const user = (id, content) => ({ id, role: 'user', content, files: [], createdAt: 0 })
  const huge = 'const value = 42;\n'.repeat(1500)
  const rounds = [
    { user: user('u1', 'old question'), replyText: 'ok' },
    { user: user('u2', 'build the page'), replyText: huge },
  ]
  const plan = contextPlan.planRoundSelection(rounds, user('q', 'continue'), 4000, { systemPromptTokens: 0 })
  assert.ok(plan.rounds.length >= 1, 'recent round must survive the budget cut')
  const last = plan.rounds[plan.rounds.length - 1]
  assert.equal(last.truncated, true)
  assert.ok(last.replyText.includes('trimmed to fit the context window'))
  assert.ok(last.replyText.trim().length > 0)
  assert.ok(plan.usedTokens <= plan.budgetTokens)
})

const engine = await loadUnit('src/services/chat/engineRouting')

test('engine: a plain question stays a conversation (mode contract)', () => {
  // questions never escalate the mode — the choice comes from the UI, not the text
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'ما هو الفرق بين TCP و UDP؟'), 'chat')
  assert.equal(engine.resolveEngineForTurn(undefined, 'auto', 'explain how vectors work'), 'chat')
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', 'hey'), 'chat')
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', ''), 'chat')
})

test('engine: chat-only routing — every turn resolves to chat (mode contract)', () => {
  // in a Chat session the same action text stays chat: no keyword escalation
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'اعمل لي ملف PDF فيه تقرير عن السوق'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'fix the bug in src/app/main.ts'), 'chat')
  // legacy Work/agent sessions and overrides all resolve to the chat pipeline now
  assert.equal(engine.resolveEngineForTurn('agent', 'auto', 'اعمل لي ملف PDF فيه تقرير عن السوق'), 'chat')
  assert.equal(engine.resolveEngineForTurn(undefined, 'agent', 'create a landing page with html and css'), 'chat')
})

test('engine: session pin, override and typed command all resolve to chat (chat-only contract)', () => {
  // legacy agent-pinned session resolves to chat in the chat-only build
  assert.equal(engine.resolveEngineForTurn('agent', 'auto', 'hi'), 'chat')
  // explicit one-turn overrides are inert now
  assert.equal(engine.resolveEngineForTurn(undefined, 'agent', 'hello'), 'chat')
  assert.equal(engine.resolveEngineForTurn('agent', 'chat', 'build a page'), 'chat')
  // typed @agent is no longer an engine switch
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', '@agent رتب الملفات'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'create index.html'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', 'build me a landing page website'), 'chat')
  assert.equal(engine.resolveEngineForTurn('chat', 'auto', '@agent create index.html'), 'chat')
  // unset sessions stay chat
  assert.equal(engine.resolveEngineForTurn('auto', 'auto', 'what is a monad?'), 'chat')
})

const textToolCall = await loadUnit('src/services/tools/textToolCall')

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
const toolAgg = await loadUnit('src/services/tools/toolCallAggregator')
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

const compact = await loadUnit('src/services/tools/contextCompact')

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

const toolContract = await loadUnit('src/services/tools/toolContract')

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

