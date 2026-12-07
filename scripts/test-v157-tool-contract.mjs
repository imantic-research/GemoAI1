#!/usr/bin/env node
/**
 * v1.57.0 — عقد نتيجة الأداة الموحّد v2：{ok, summary, artifact, ms, tokens}
 *
 * يضمن أن *كل* أداة معلنة في TOOL_SPECS (builtin + plugin + mcp + subagent delegate)
 * تمر بنفس المظروف عبر القمع الوحيد في stream.ts:
 *   toUnifiedResult → serializeForModel → سطر JSON واحد {ok, summary, artifact, ms, tokens}
 *
 * الفحوصات:
 *   1. كل اسم أداة من TOOL_SPECS ينتج مظروفًا صالحًا (نجاح وفشل) عبر المسار الحقيقي.
 *   2. القمع الوحيد في stream.ts ما زال يستخدم capToolOutput + serializeForModel
 *      (لا مسار جانبي يخرج عن العقد).
 *   3. أزمنة التنفيذ الحقيقية (durationMs) تدخل المظروف (ms)، والحقل tokens يُقاس
 *      بنفس وحدة تقريب المحرك.
 *   4. artifact يلتقط الملف المُسلَّم، وcapToolOutput يظل خط الأمان الأخير.
 *
 * تشغيل: node scripts/test-v157-tool-contract.mjs
 */
import { readFileSync } from 'node:fs'
import { buildAndGet } from './unit-build.mjs'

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
}
// scripts/unit-build.mjs 转译链里有 ambient 声明的 __API_ORIGIN__（api/client.ts 依赖）——
// Node 直跑必须前置注入（与 test-tools.mjs 同一 shim 约定）。
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const { toolResult, tools } = await buildAndGet()
const { toUnifiedResult, serializeForModel, toToolEnvelopeV2, capToolOutput } = toolResult

// ---------- 1. كل الأسماء المعلنة في TOOL_SPECS (المصدر الرسمي) ----------
const toolNames = Object.keys(tools.TOOL_SPECS)
check(
  'TOOL_SPECS: official inventory',
  toolNames.length >= 50,
  `${toolNames.length} tools declared`
)

// ---------- 2. كل أداة تُنتج مظروفًا v2 صالحًا (نجاح + فشل) ----------
const envelopeKeys = ['ok', 'summary', 'artifact', 'ms', 'tokens']
const badSuccess = []
const badFailure = []
for (const name of toolNames) {
  const success = toUnifiedResult(
    { ok: true, summary: `${name} done`, output: 'stdout payload', fileBlock: null, imageBlocks: null, authRequest: null },
    { tool: name, durationMs: 1234, origin: 'builtin' }
  )
  let successEnv = null
  try {
    successEnv = JSON.parse(serializeForModel(success).split('\n')[1])
  } catch {
    badSuccess.push(name)
    continue
  }
  const successOk =
    successEnv.ok === true &&
    successEnv.summary === `${name} done` &&
    successEnv.artifact === null &&
    successEnv.ms === 1234 &&
    typeof successEnv.tokens === 'number' &&
    successEnv.tokens > 0 &&
    envelopeKeys.every((key) => key in successEnv)
  if (!successOk) badSuccess.push(name)

  const failure = toUnifiedResult(
    { ok: false, summary: `${name} failed`, output: 'boom', reason: 'network_error', fileBlock: null, imageBlocks: null, authRequest: null },
    { tool: name, durationMs: 50, origin: 'builtin' }
  )
  let failureEnv = null
  try {
    failureEnv = JSON.parse(serializeForModel(failure).split('\n')[1])
  } catch {
    badFailure.push(name)
    continue
  }
  const failureOk =
    failureEnv.ok === false &&
    failureEnv.ms === 50 &&
    typeof failureEnv.tokens === 'number' &&
    failureEnv.tokens > 0 &&
    envelopeKeys.every((key) => key in failureEnv)
  if (!failureOk) badFailure.push(name)
}
check(
  'v2 envelope: success path valid for every declared tool',
  badSuccess.length === 0,
  badSuccess.slice(0, 5).join(', ') || `${toolNames.length} tools`
)
check(
  'v2 envelope: failure path valid for every declared tool',
  badFailure.length === 0,
  badFailure.slice(0, 5).join(', ') || `${toolNames.length} tools`
)

// ---------- 3. القمع الوحيد في stream.ts لم يتغير ----------
const streamSource = readFileSync(new URL('../src/services/chat/store/stream.ts', import.meta.url).pathname, 'utf8')
check(
  'funnel: stream.ts single path through capToolOutput(serializeForModel(unified))',
  streamSource.includes('capToolOutput(name, serializeForModel(unified))')
)
check(
  'funnel: durationMs (real ms) feeds the unified envelope',
  streamSource.includes('durationMs: Date.now() - execStartedAt')
)

// ---------- 4. artifact يلتقط الملف المُسلَّم ----------
const delivered = toUnifiedResult(
  {
    ok: true,
    summary: 'wrote file',
    output: 'ok',
    fileBlock: { name: 'index.html', language: 'html', content: '<h1/>' },
    imageBlocks: null,
    authRequest: null,
  },
  { tool: 'write_file', durationMs: 20, origin: 'builtin' }
)
check(
  'v2 envelope: delivered file becomes artifact name',
  toToolEnvelopeV2(delivered, 'ok').artifact === 'index.html'
)

// ---------- 5. capToolOutput يظل خط الأمان الأخير ----------
const capped = capToolOutput('read_project_file', 'x'.repeat(40000))
check(
  'budget: oversized read output is honestly truncated',
  capped.length < 40000 && capped.includes('truncated')
)

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
