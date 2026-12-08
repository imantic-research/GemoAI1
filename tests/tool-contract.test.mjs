#!/usr/bin/env node
// Tool Execution Contract tests — v0.6.3 (Round 4)
// العقد: محرك تنفيذ واحد (agent/toolExecution.ts) يستهلكه منفّذ البث
// (stream/tools.ts) والوكيل الفرعي (subagent.ts)؛ طبقة الحواجز النصية
// (textToolCall) عرض/تحليل فقط ولا تنفّذ شيئاً؛ قوائم الأدوات لكل مود من
// resolveToolListForMode كنقطة تخصيص وحيدة.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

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
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const { toolExecution, toolDiscovery } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

test('محرك التنفيذ الموحّد يصدّر السياسة المُصلَّبة (مهلة + إعادة محاولة عابرة)', () => {
  assert.equal(typeof toolExecution.executeHardened, 'function')
  assert.equal(typeof toolExecution.executeHardenedPlugin, 'function')
})

test('engine.ts لم يعد يصرّف سياسة التنفيذ (انتقلت لمحرك واحد)', () => {
  const engineSrc = read('src/services/chat/store/engine.ts')
  assert.equal(engineSrc.includes('executeHardened'), false)
  assert.equal(engineSrc.includes('TRANSIENT_RETRY_TOOLS'), false)
  assert.equal(engineSrc.includes('fenceLimitMs'), false)
})

test('منفّذ البث الوحيد: stream/* لا يستدعي executeAgentTool خاماً إطلاقاً', () => {
  const streamDir = resolve(root, 'src/services/chat/store/stream')
  for (const f of ['index.ts', 'context.ts', 'research.ts', 'tools.ts']) {
    const src = readFileSync(resolve(streamDir, f), 'utf8')
    assert.equal(src.includes('executeAgentTool('), false, `${f}: raw executor leaked into streaming`)
  }
  // stream/tools.ts هو من يستهلك المحرك الموحّد
  assert.equal(read('src/services/chat/store/stream/tools.ts').includes("from '../../../agent/toolExecution.js'"), true)
})

test('الوكيل الفرعي يستخدم نفس السياسة المُصلَّبة (لا تنفيذ خام)', () => {
  const subagentSrc = read('src/services/agent/subagent.ts')
  assert.equal(subagentSrc.includes('executeHardened('), true)
  assert.equal(subagentSrc.includes('executeAgentTool('), false)
})

test('طبقة الحواجز النصية عرض/تحليل فقط (لا تنفيذ ولا مهلة)', () => {
  const textToolCallSrc = read('src/services/agent/textToolCall.ts')
  assert.equal(textToolCallSrc.includes('executeAgentTool'), false)
  assert.equal(textToolCallSrc.includes('runWithTimeoutFence'), false)
  assert.equal(textToolCallSrc.includes('executeHardened'), false)
})

test('resolveToolListForMode: Chat يحصل على نواته (+ أدوات التسليم عند التفعيل)', () => {
  const chat = toolDiscovery.resolveToolListForMode('chat')
  assert.deepEqual(chat.builtin, toolDiscovery.CHAT_CORE_TOOLS)
  const chatWithWrite = toolDiscovery.resolveToolListForMode('chat', { includeWriteTools: true })
  assert.deepEqual(chatWithWrite.builtin, [...toolDiscovery.CHAT_CORE_TOOLS, ...toolDiscovery.CHAT_DELIVERY_TOOLS])
})

test('resolveToolListForMode: Work/Agent يحصل على قائمة النطاق ولا يبدّل المود', () => {
  const agent = toolDiscovery.resolveToolListForMode('agent', { domain: 'coding' })
  assert.ok(agent.builtin.length > 0)
  assert.deepEqual(toolDiscovery.resolveToolListForMode('agent', { domain: 'research' }).builtin.length > 0, true)
  // افتراضي النطاق: general
  assert.deepEqual(toolDiscovery.resolveToolListForMode('agent').builtin, toolDiscovery.resolveToolListForMode('agent', { domain: 'general' }).builtin)
})

test('بوابة: الباني يستخدم نقطة التخصيص الوحيدة (لا اختيار قوائم موازٍ)', () => {
  const discoverySrc = read('src/services/agent/toolDiscovery.ts')
  assert.equal(discoverySrc.includes('resolveToolListForMode(chatMode'), true)
  assert.equal((discoverySrc.match(/CHAT_CORE_TOOLS : DOMAIN_CORE/g) ?? []).length, 0)
})
