#!/usr/bin/env node
/**
 * Live check of the rebuilt Provider Core path with a real provider key.
 *
 * Required env:
 *   GEMO_API_KEY   provider key (never printed, never written to disk)
 * Optional env:
 *   GEMO_BASE_URL  default https://discovery-api.intern-ai.org.cn/v1
 *   GEMO_MODEL     default deepseek-v4.1-flash-1017
 *
 * Exercises:
 *   - runProviderDiagnostics (no Zustand; plain provider record),
 *   - the canonical ten-axis capability contract on the live model,
 *   - protocol/auth headers on the wire (Bearer for OpenAI-compatible).
 */
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const KEY = process.env.GEMO_API_KEY ?? ''
const BASE_URL = (process.env.GEMO_BASE_URL ?? 'https://discovery-api.intern-ai.org.cn/v1').replace(/\/+$/, '')
const MODEL = process.env.GEMO_MODEL ?? 'deepseek-v4.1-flash-1017'

if (!KEY) {
  console.error('GEMO_API_KEY is not set.')
  process.exit(2)
}

process.chdir(root)
const { capabilityRegistry } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const results = []
const report = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail ?? ''}`)
}

try {
  const diagnostics = await capabilityRegistry.runProviderDiagnostics({
    id: 'live-core',
    name: 'Live Core',
    baseUrl: BASE_URL,
    kind: 'openai',
    apiKey: KEY,
    models: undefined,
    defaultModel: MODEL,
  })
  for (const check of diagnostics.checks) {
    report(`diagnostics.${check.name}`, check.ok, check.detail)
  }
  assert.ok(diagnostics.capabilities, 'capability contract attached')
  const caps = diagnostics.capabilities
  for (const axis of [
    'contextWindow', 'maxOutputTokens', 'vision', 'toolCalling', 'reasoning',
    'streaming', 'structuredOutput', 'imageGeneration', 'audio', 'embeddings',
  ]) {
    assert.ok(axis in caps, `missing axis ${axis}`)
  }
  report(
    'capabilities.ten-axes',
    true,
    `toolCalling=${caps.toolCalling} reasoning=${caps.reasoning} streaming=${caps.streaming} structuredOutput=${caps.structuredOutput} image=${caps.imageGeneration} audio=${caps.audio} embeddings=${caps.embeddings}`
  )
  assert.equal(caps.toolCalling, 'supported', 'validated model tools fact')
} catch (error) {
  report('diagnostics', false, String(error?.message ?? error))
}

try {
  const modelCaps = capabilityRegistry.getModelCapabilities(
    { id: 'live-core', kind: 'openai', baseUrl: BASE_URL },
    { id: MODEL, inputModalities: ['text'], outputModalities: ['text'] }
  )
  assert.equal(modelCaps.capabilities.toolCalling, 'supported')
  report('capabilities.report', true, `engine=${modelCaps.familyMatch ?? 'known-fact'} disable=${modelCaps.thinkingDisable}`)
} catch (error) {
  report('capabilities.report', false, String(error?.message ?? error))
}

const failed = results.filter((item) => !item.ok)
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length === 0 ? 0 : 1)
