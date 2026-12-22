import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadUnit } from './unit-build.mjs'

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

// localStorage shim for capabilityCache persistence tests
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}

const cors = await loadUnit('worker/src/cors')
const jsonRepair = await loadUnit('src/services/tools/jsonRepair')
const tokenEstimate = await loadUnit('src/services/tools/tokenEstimate')
const attachments = await loadUnit('src/services/attachments')
const filePreview = await loadUnit('src/components/files/filePreviewState')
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

test('upstream stripOutputCaps: كل حقول سقف المخرجات تُجرد — «بلا حدود»', async () => {
  // v2.9.1 (request-lifecycle) — اختبار الانحدار للجذر: لا يصل المزوّد أي
  // سقف مخرجات من عندنا. (الوحدة: worker/src/upstream — عدّاد الـrate limit
  // القديم حُذف مع اختباراته.)
  const upstream = await loadUnit('worker/src/upstream')
  const stripped = upstream.stripOutputCaps({
    model: 'gemo-2.7',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 32768,
    max_completion_tokens: 4096,
    max_output_tokens: 8192,
    stream: true,
    temperature: 0.7,
  })
  assert.equal(stripped.max_tokens, undefined)
  assert.equal(stripped.max_completion_tokens, undefined)
  assert.equal(stripped.max_output_tokens, undefined)
  assert.equal(stripped.model, 'gemo-2.7')
  assert.equal(stripped.temperature, 0.7)
  assert.equal(stripped.stream, true)
  // الجسم الأصلي لا يُمس
  const original = { max_tokens: 1 }
  upstream.stripOutputCaps(original)
  assert.equal(original.max_tokens, 1)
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

test('attachments: known image extensions take precedence over generic browser MIME types', () => {
  const file = (name, type = '') => ({ name, type })
  assert.equal(attachments.resolveMimeType(file('photo.avif', 'application/octet-stream')), 'image/avif')
  assert.equal(attachments.resolveMimeType(file('vector.svg', 'text/plain')), 'image/svg+xml')
  assert.equal(attachments.resolveMimeType(file('photo.tiff')), 'image/tiff')
  assert.equal(attachments.resolveMimeType(file('notes.txt', 'text/plain')), 'text/plain')
  assert.equal(attachments.isImage(attachments.resolveMimeType(file('photo.apng'))), true)
})

test('attachments: preview recognizes the same image formats as the composer', () => {
  assert.equal(filePreview.detectPreviewKind('photo.apng'), 'image')
  assert.equal(filePreview.detectPreviewKind('photo.tiff'), 'image')
  assert.equal(filePreview.detectPreviewKind('vector.svgz', 'image/svg+xml'), 'image')
  assert.equal(filePreview.detectPreviewKind('notes.txt', 'text/plain'), 'text')
  assert.equal(filePreview.detectPreviewKind('model.glb'), 'unsupported')
  assert.equal(filePreview.detectPreviewKind('model.obj'), 'unsupported')
})

const promptCompose = await loadUnit('src/services/policy/prompt/compose')
const userContext = await loadUnit('src/services/instructions/userContext')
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
    slides: true,
    customInstructions: 'CUSTOM-INSTRUCTIONS-MARKER',
    budgetTokens: 1500,
  })
  assert.ok(text.includes('<core_identity>'))
  assert.ok(text.includes('<response_policy>'))
  assert.ok(text.includes('<safety_policy>'))
  assert.ok(text.includes('CUSTOM-INSTRUCTIONS-MARKER'), 'custom instructions must never be dropped')
  assert.ok(report.dropped.length > 0, 'optional modules should be dropped to meet the budget')
  assert.equal(report.budgetTokens, 1500)
})

test('prompt: account context is essential and independent of custom instructions', () => {
  const context = userContext.formatUserContext(
    { displayName: 'Ada Lovelace', email: 'ada@example.com' },
    'Fallback name',
  )
  assert.ok(context.includes('Account name: Ada Lovelace'))
  assert.ok(context.includes('Account email: ada@example.com'))
  const { text, report } = promptCompose.composeSystemPrompt({
    lean: true,
    userContext: context,
    budgetTokens: 20000,
  })
  assert.ok(text.includes('Ada Lovelace'))
  assert.ok(text.includes('ada@example.com'))
  assert.ok(report.included.includes('USER_CONTEXT'))
  assert.ok(!report.dropped.includes('USER_CONTEXT'))
  assert.ok(userContext.formatUserContext(null, 'Local Name').includes('Preferred name: Local Name'))
  assert.equal(userContext.formatUserContext(null, null), null)
})

test('prompt: lean turns ship only the load-bearing modules', () => {
  const { report } = promptCompose.composeSystemPrompt({ lean: true })
  assert.ok(report.included.includes('CORE_IDENTITY'))
  // v2.20 — the question-card schema is load-bearing on short turns too.
  assert.ok(report.included.includes('INTERACTIVE_CARDS'))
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
