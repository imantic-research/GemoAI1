#!/usr/bin/env node
/**
 * عقد ترقية نظام البرومبت (prompt-upgrade contract).
 *
 * يغطي:
 *  1) الوحدات الجديدة (REASONING_DISCIPLINE / EFFORT_CALIBRATION /
 *     DOMAIN_CALIBRATION / SELF_CORRECTION) موجودة، تُركَّب في البناء
 *     الكامل، والثلاث الصدقية تبقى في البناء النحيل.
 *  2) البنود الجديدة في OPERATING_RULES وTOOL_POLICY بصياغتها الحاملة.
 *  3) جسر التصحيح: بناء رسائل التصحيح + شروط قبول/رفض الناتج (فحوص نقية).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { loadUnit } from './unit-build.mjs'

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
const read = (path) => readFileSync(resolve(root, path), 'utf8')

const compose = await loadUnit('src/services/policy/prompt/compose')
const responsePolicy = await loadUnit('src/services/policy/responsePolicy')

test('برومبت-ترقية: الوحدات الأربع الجديدة تُركَّب في البناء الكامل', () => {
  const { report, text } = compose.composeSystemPrompt({
    responseShape: 'detailed',
    toolNames: [],
    toolsEnabled: true,
  })
  for (const id of ['REASONING_DISCIPLINE', 'EFFORT_CALIBRATION', 'DOMAIN_CALIBRATION', 'SELF_CORRECTION']) {
    assert.ok(report.included.includes(id), `module not composed: ${id}`)
    assert.ok(text.includes(id.replace('_', ' ')), `module header missing in text: ${id}`)
  }
  assert.ok(!report.overBudget, 'default budget must still hold the full build')
})

test('برومبت-ترقية: النحيل يبقي وحدات الصدق ويستغني عن معايرة النطاقات', () => {
  const { report } = compose.composeSystemPrompt({ lean: true })
  for (const id of ['REASONING_DISCIPLINE', 'EFFORT_CALIBRATION', 'SELF_CORRECTION']) {
    assert.ok(report.included.includes(id), `lean build lost honesty-critical module: ${id}`)
  }
  assert.ok(!report.included.includes('DOMAIN_CALIBRATION'), 'lean build should not carry domain calibration')
})

test('برومبت-ترقية: بنود الصوتين ومعايرة الصياغة وتصحيح المسار موجودة نصيًا', () => {
  const src = read('src/services/policy/prompt/modules.ts')
  for (const marker of [
    'Two voices, one reply',
    'Calibrated language in practice',
    'the better approach is actually X, because Y',
    'weigh the real trade-off for this request',
    'Do not reach for a tool when reliable knowledge already answers',
    'Effort scales down without accuracy scaling down',
    'a plausible-looking snippet that fails to run is a defect, not an answer',
  ]) {
    assert.ok(src.includes(marker), `new rule marker missing: ${marker}`)
  }
})

test('برومبت-ترقية: كل وحدة موثّقة بسطر المشكلة التي تحلها', () => {
  const src = read('src/services/policy/prompt/modules.ts')
  for (const id of [
    'REASONING_DISCIPLINE', 'EFFORT_CALIBRATION', 'DOMAIN_CALIBRATION', 'SELF_CORRECTION',
    'VERIFY_BEFORE_SEND', 'TOOL_POLICY', 'KNOWLEDGE_BOUNDARY', 'SAFETY_POLICY', 'OUTPUT_FORMAT',
  ]) {
    const at = src.indexOf(`export const ${id}`)
    assert.ok(at > 0, `module missing: ${id}`)
    const before = src.slice(Math.max(0, at - 220), at)
    assert.ok(before.includes('/**'), `module lacks problem comment: ${id}`)
  }
})

test('جسر-التصحيح: بناء رسائل التصحيح يشمل كل اعلام الرصد والنص الأصلي', () => {
  const cases = [
    {
      reply: 'I have tested the integration and all tests pass.',
      phrase: 'claims actions were performed',
    },
    {
      reply: 'Here is the file report.docx for your review.',
      phrase: 'file delivery is claimed',
    },
    {
      reply: 'I have found this source: https://example.com/a',
      phrase: 'links are presented as live search results',
    },
  ]
  for (const { reply, phrase } of cases) {
    const flags = responsePolicy.detectFalseClaims(reply, { executedTools: [], deliveredFiles: 0 })
    assert.ok(flags.length > 0, `expected at least one flag for: ${reply}`)
    const messages = responsePolicy.buildClaimCorrectionMessages(reply, flags)
    assert.equal(messages.length, 2)
    assert.equal(messages[0].role, 'system')
    assert.equal(messages[1].role, 'user')
    assert.ok(messages[0].content.includes(phrase), `flag reason missing: ${phrase}`)
    assert.ok(messages[1].content.includes(reply), 'original reply must be embedded')
    assert.ok(messages[0].content.includes('Output ONLY the corrected reply'), 'directive must bound output')
  }
})

test('جسر-التصحيح: فحص القبول يقبل إصلاحًا صادقًا ويرفض النواتج المعيبة', () => {
  const evidence = { executedTools: [], deliveredFiles: 0 }
  const original = 'I have tested the integration and all tests pass.\n\nThe module is ready.'
  const flags = responsePolicy.detectFalseClaims(original, evidence)
  assert.ok(flags.length > 0)

  // قبول: الادعاء استُبدل بصدقٍ، البقية كما هي
  const honest = 'I did not run any tests this turn.\n\nThe module is ready.'
  assert.equal(
    responsePolicy.isClaimCorrectionAcceptable(original, honest, evidence, flags.length).acceptable,
    true
  )

  const reject = (corrected, label) => {
    const verdict = responsePolicy.isClaimCorrectionAcceptable(original, corrected, evidence, flags.length)
    assert.equal(verdict.acceptable, false, `must reject: ${label}`)
  }
  reject('', 'empty')
  reject(original, 'unchanged')
  reject('Sure, here is the corrected reply: all tests pass.', 'meta preamble')
  reject('ok', 'length gutting')
  reject('I did not run any tests this turn and the module is ready.'.repeat(40), 'length blow-up')
  // الادعاء باقٍ في الناتج → لا يقلل الرصد → رفض
  reject('I have verified everything thoroughly this turn and it all works.', 'still flagged')
})

test('جسر-التصحيح: لا يُقبل ناتج يُفقد سياق كود مسلّمًا في الأصل', () => {
  const evidence = { executedTools: [], deliveredFiles: 0 }
  const original = 'Here is the file:\n```ts index.ts\nexport const x = 1\n```\nI have tested it.'
  const flags = responsePolicy.detectFalseClaims(original, evidence)
  assert.ok(flags.length > 0)
  const lostFence = 'Here is the file (content omitted). I did not run any tests this turn.'
  const verdict = responsePolicy.isClaimCorrectionAcceptable(original, lostFence, evidence, flags.length)
  assert.equal(verdict.acceptable, false, 'fences must not vanish in a correction')
  assert.equal(verdict.reason, 'fences')
})

test('جسر-التصحيح: إعداد claimCorrection مفعّل افتراضيًا ويقرأ من المخزن', async () => {
  const settings = await loadUnit('src/services/tools/engineSettings')
  const state = settings.getEngineSettings()
  assert.equal(state.claimCorrection, true, 'claim correction must default on')
  assert.ok(state.maxAutoFixRounds >= 1, 'auto-fix rounds must allow at least one round')
})

test('جسر-التصحيح: البث لا يحوي مسميات البوابة المحظورة (عقد الشات فقط)', () => {
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamSrc.includes('selfCheck'), false, 'selfCheck must stay gone from the stream')
  assert.equal(streamSrc.includes('qualityGate'), false, 'qualityGate must stay gone from the stream')
  assert.ok(streamSrc.includes('claimCorrection'), 'the bridge must be gated by claimCorrection')
})
