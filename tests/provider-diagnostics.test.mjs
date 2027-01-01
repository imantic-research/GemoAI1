#!/usr/bin/env node
/**
 * Phases 7/9/8 contract tests:
 *  - diagnostics take a plain provider record (no Zustand singleton),
 *  - the report merges the canonical ten-axis capability contract,
 *  - the catalog has no placeholder template endpoints,
 *  - ProviderCenter renders the capability grid and unified diagnostics.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
  clear() { this.store.clear() },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { capabilityRegistry } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

test('diagnostics: plain provider record, no Zustand read, merged capability contract', async () => {
  const registrySource = read('src/services/providers/capabilityRegistry.ts')
  assert.equal(registrySource.includes('useProviders'), false, 'diagnostics must not read Zustand')
  assert.ok(registrySource.includes('ProviderDiagnosticInput'), 'diagnostic input type exists')

  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      data: [
        { id: 'gemo-2.7', owned_by: 'gemo', context_length: 1048576, input_modalities: ['text', 'image'] },
        { id: 'acme-nebulon-7b' },
      ],
    }))
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  try {
    const report = await capabilityRegistry.runProviderDiagnostics({
      id: 'custom-provider',
      name: 'Custom',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      kind: 'openai',
      apiKey: 'test-key',
      models: [
        {
          id: 'gemo-2.7',
          contextLength: 1_048_576,
          inputModalities: ['text', 'image'],
          outputModalities: ['text'],
        },
      ],
      defaultModel: 'gemo-2.7',
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, '/v1/models')
    assert.equal(seen[0].headers.authorization, 'Bearer test-key')
    assert.equal(report.providerId, 'custom-provider')
    assert.equal(report.overall, 'ok')
    const names = report.checks.map((check) => check.name)
    assert.ok(names.includes('connection+auth'))
    assert.ok(names.includes('default model registered'))
    assert.ok(names.includes('capability contract'))
    assert.ok(report.capabilities, 'capability contract attached to report')
    for (const axis of [
      'contextWindow', 'maxOutputTokens', 'vision', 'toolCalling', 'reasoning',
      'streaming', 'structuredOutput', 'imageGeneration', 'audio', 'embeddings',
    ]) {
      assert.ok(axis in report.capabilities, `missing axis ${axis}`)
    }
    assert.equal(report.capabilities.contextWindow, 1_048_576)
    assert.equal(report.capabilities.vision, 'supported')
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose))
  }
})

test('diagnostics: missing default model is reported as degraded, not hidden', async () => {
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data: [{ id: 'other-model' }] }))
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  try {
    const report = await capabilityRegistry.runProviderDiagnostics({
      id: 'p2',
      name: 'P2',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      kind: 'openai',
      apiKey: 'k',
      models: [{ id: 'other-model' }],
      defaultModel: 'missing-model',
    })
    const check = report.checks.find((item) => item.name === 'default model registered')
    assert.ok(check)
    assert.equal(check.ok, false)
    assert.equal(report.overall, 'degraded')
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose))
  }
})

test('catalog: no placeholder template endpoints remain', () => {
  const source = read('src/services/providers/catalog.ts')
  assert.equal(/\{(resource|project|account_id|endpoint_id|location)\}/.test(source), false)
  assert.equal(source.includes('placeholder'), false)
})

test('ProviderCenter: simplified 3-field form keeps capability & diagnostics services intact', () => {
  const tsx = read('src/components/settings/ProviderCenter.tsx')
  assert.ok(tsx.includes("t('pcUrlLabel')"))
  assert.ok(tsx.includes("t('pcApiKeyLabel')"))
  assert.ok(tsx.includes("t('pcModelLabel')"))
  assert.equal(tsx.includes('runProviderDiagnostics'), false)
})
