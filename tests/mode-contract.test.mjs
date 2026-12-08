#!/usr/bin/env node
// Mode Contract tests — v0.6.3 (Round 3)
// العقد: اختيار الواجهة (Chat | Work) هو مصدر المود الوحيد؛ لا ترقية ولا تراجع
// داخلي في أي مرحلة. Work في الواجهة = 'agent' في نموذج البيانات (محرك Work).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// Browser globals the compiled services expect at module scope.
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
const { engineRouting } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
const { resolveEngineForTurn } = engineRouting

// نص طلب بناء ثقيل: المصنف النصي القديم كان يرقّيه إلى Agent — العقد يمنع ذلك
const AGENTISH_TEXT = 'create build deploy a full website with react components and a database'
const CHATISH_TEXT = 'who invented the telephone?'

test('Work في الواجهة (forceAgent) → Agent runtime ويبقى كذلك', () => {
  assert.equal(resolveEngineForTurn('chat', 'agent', CHATISH_TEXT), 'agent')
  assert.equal(resolveEngineForTurn(undefined, 'agent', CHATISH_TEXT), 'agent')
})

test('Chat الصريح (override) → Chat runtime', () => {
  assert.equal(resolveEngineForTurn('auto', 'chat', AGENTISH_TEXT), 'chat')
})

test('أمر المستخدم الصريح @agent يفرض الوكيل لهذه الجولة فقط (اختيار معلَن لا استنتاج)', () => {
  assert.equal(resolveEngineForTurn('chat', 'auto', '@agent fix the parser'), 'agent')
  assert.equal(resolveEngineForTurn('chat', 'auto', '@tools list files'), 'agent')
})

test('جلسة Work (session mode agent) لا تتراجع إلى Chat لأي نص', () => {
  assert.equal(resolveEngineForTurn('agent', 'auto', CHATISH_TEXT), 'agent')
  assert.equal(resolveEngineForTurn('agent', 'auto', 'what is 2+2?'), 'agent')
})

test('جلسة Chat لا تُرقّى إلى Agent حتى مع أفعال بناء ثقيلة (لا مصنف نصي)', () => {
  assert.equal(resolveEngineForTurn('chat', 'auto', AGENTISH_TEXT), 'chat')
  assert.equal(resolveEngineForTurn('chat', 'auto', 'اعمل لي موقع كامل وانشره'), 'chat')
  assert.equal(resolveEngineForTurn('chat', 'auto', '帮我创建一个网站'), 'chat')
})

test('من لم يختر شيئاً (auto/undefined) → Chat افتراضياً بلا أي استنتاج داخلي', () => {
  assert.equal(resolveEngineForTurn('auto', 'auto', AGENTISH_TEXT), 'chat')
  assert.equal(resolveEngineForTurn(undefined, 'auto', AGENTISH_TEXT), 'chat')
  assert.equal(resolveEngineForTurn(undefined, 'auto', ''), 'chat')
})

// ---- بوابات التوصيل في المصادر (البوابة الهيكلية) — قراران لا ثالث لهما ----
const contextSrc = readFileSync(resolve(root, 'src/services/chat/store/stream/context.ts'), 'utf8')
const routingSrc = readFileSync(resolve(root, 'src/services/chat/engineRouting.ts'), 'utf8')

test('بوابة: القرار يُتخذ مرة واحدة فقط في context.ts (TurnState مصدر واحد)', () => {
  const callSites = contextSrc.match(/resolveEngineForTurn\(/g) ?? []
  assert.equal(callSites.length, 1, `expected exactly 1 decision site, got ${callSites.length}`)
})

test('بوابة: لا إعادة تصنيف للمود داخل أي ملف بث (قرار واحد في context.ts فقط)', () => {
  const streamDir = resolve(root, 'src/services/chat/store/stream')
  const files = ['index.ts', 'context.ts', 'research.ts', 'tools.ts']
  let totalDecisionSites = 0
  for (const f of files) {
    const src = readFileSync(resolve(streamDir, f), 'utf8')
    const sites = (src.match(/resolveEngineForTurn\(/g) ?? []).length
    totalDecisionSites += sites
    if (f !== 'context.ts') {
      assert.equal(sites, 0, `${f}: mode decision leaked into streaming stage`)
    }
  }
  assert.equal(totalDecisionSites, 1, `expected exactly 1 decision site, got ${totalDecisionSites}`)
})

test('بوابة: المصنف النصي للكلمات محذوف من الجذر (classifyEngineIntent لم يعد موجوداً)', () => {
  assert.equal(routingSrc.includes('classifyEngineIntent'), false)
  assert.equal(routingSrc.includes('ACTION_VERB'), false)
  assert.equal(routingSrc.includes("return classifyEngineIntent"), false)
  // الافتراضي: Chat — لا استنتاج
  assert.equal(routingSrc.includes("return 'chat'"), true)
})

test('بوابة: routeEvent يبث قرار TurnState نفسه (لا قرار موازٍ)', () => {
  assert.equal(contextSrc.includes('cognitiveBus.publish(routeEvent({ mode: ctx.engineDecision'), true)
})
