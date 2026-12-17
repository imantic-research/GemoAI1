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
    const tag = id.toLowerCase()
    assert.ok(text.includes(`<${tag}>`) && text.includes(`</${tag}>`), `module XML tag missing in text: ${id}`)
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

test('جسر-التصحيح: كود الجسر الميت أُزيل من وحدة السياسة (لا تصديرات يتيمة)', () => {
  assert.equal(responsePolicy.buildClaimCorrectionMessages, undefined, 'بناء رسائل التصحيح لم يبق له مستدعٍ')
  assert.equal(responsePolicy.isClaimCorrectionAcceptable, undefined, 'فحص القبول لم يبق له مستدعٍ')
  assert.equal(typeof responsePolicy.detectFalseClaims, 'function', 'الكشف الحي باقٍ ويُعرض تحذيراً')
})

test('جسر-التصحيح: لا جولة نموذج صامتة بعد اكتمال الرد (إعدادات الجسر أُزيلت)', async () => {
  const settings = await loadUnit('src/services/tools/engineSettings')
  const state = settings.getEngineSettings()
  assert.equal(state.claimCorrection, undefined, 'the hidden correction round setting is gone')
  assert.equal(state.maxAutoFixRounds, undefined, 'the auto-fix round budget is gone')
})

test('جسر-التصحيح: البث لا يحوي مسميات البوابة المحظورة (عقد الشات فقط)', () => {
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamSrc.includes('selfCheck'), false, 'selfCheck must stay gone from the stream')
  assert.equal(streamSrc.includes('qualityGate'), false, 'qualityGate must stay gone from the stream')
  assert.equal(
    streamSrc.includes('maybeCorrectFalseClaims'),
    false,
    'no hidden correction model round may run after the reply completes'
  )
  assert.ok(streamSrc.includes('detectFalseClaims'), 'claim flags are still detected and shown')
})
