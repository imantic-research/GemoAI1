#!/usr/bin/env node
/**
 * Provider Core contract tests.
 *
 * Covers the rebuilt provider core:
 *  - protocol + auth resolution (OpenAI-compatible vs Anthropic Messages),
 *  - the ten-axis model capability contract (no guessing, no shared defaults),
 *  - protocol-aware probe requests (reachability + vision),
 *  - one storage-key namespace with legacy read migration.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const protocol = await loadUnit('src/services/providers/core/protocol')
const registry = await loadUnit('src/services/providers/core/registry')
const capabilities = await loadUnit('src/services/providers/core/modelCapabilities')
const probe = await loadUnit('src/services/providers/core/probe')
const storageKeys = await loadUnit('src/services/providers/storageKeys')
const providerRecord = await loadUnit('src/services/providers/providerRecord')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('protocol: anthropic hosts resolve to anthropic-messages + x-api-key auth', () => {
  assert.equal(protocol.isAnthropicHost('https://api.anthropic.com/v1'), true)
  assert.equal(protocol.isAnthropicHost('https://api.openai.com/v1'), false)
  assert.equal(protocol.resolveProviderProtocol({ baseUrl: 'https://api.anthropic.com/v1' }), 'anthropic-messages')
  assert.equal(protocol.resolveProviderProtocol({ baseUrl: 'https://api.openai.com/v1' }), 'openai-chat')
  assert.equal(protocol.providerKindFor('https://api.anthropic.com/v1', 'openai'), 'anthropic')
  assert.equal(protocol.providerKindFor('https://api.openai.com/v1', 'openai'), 'openai')

  assert.deepEqual(protocol.providerAuthHeaders('openai-chat', 'k'), { Authorization: 'Bearer k' })
  assert.deepEqual(protocol.providerAuthHeaders('anthropic-messages', 'k'), {
    'x-api-key': 'k',
    'anthropic-version': '2023-06-01',
  })
  assert.deepEqual(protocol.providerAuthHeaders('openai-chat', ''), {}, 'no empty auth header')

  assert.equal(protocol.providerEndpoint('https://api.openai.com/v1/', 'openai-chat', 'chat'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(protocol.providerEndpoint('https://api.anthropic.com/v1/', 'anthropic-messages', 'chat'), 'https://api.anthropic.com/v1/messages')
  assert.equal(protocol.providerEndpoint('https://api.anthropic.com/v1', 'anthropic-messages', 'models'), 'https://api.anthropic.com/v1/models')
})

test('capabilities: every axis exists and the default Gemo model uses the registry definition', () => {
  const { capabilities: caps, evidence } = capabilities.resolveModelCapabilities({
    model: { id: registry.GEMO_DEFAULT_MODEL_ID, contextLength: 1_050_000, outputModalities: ['text'], inputModalities: ['text', 'image'] },
    reasoning: 'supported',
  })
  for (const axis of [
    'contextWindow', 'maxOutputTokens', 'vision', 'toolCalling', 'reasoning',
    'streaming', 'structuredOutput', 'imageGeneration', 'audio', 'embeddings',
  ]) {
    assert.ok(axis in caps, `missing capability axis: ${axis}`)
    assert.ok(axis in evidence, `missing capability evidence: ${axis}`)
  }
  assert.equal(caps.contextWindow, 1_050_000)
  assert.equal(caps.maxOutputTokens, 128_000, 'the documented Coarena output cap rides along')
  assert.equal(caps.vision, 'supported')
  assert.equal(caps.reasoning, 'supported')
  assert.equal(caps.toolCalling, 'supported')
  assert.equal(caps.imageGeneration, 'unsupported')
})

test('capabilities: unknown models stay unknown (no shared defaults)', () => {
  const { capabilities: caps, evidence } = capabilities.resolveModelCapabilities({
    model: { id: 'acme-nebulon-7b' },
  })
  assert.equal(caps.contextWindow, null)
  assert.equal(caps.maxOutputTokens, null)
  assert.equal(caps.vision, 'unknown')
  assert.equal(caps.toolCalling, 'unknown')
  assert.equal(caps.reasoning, 'unknown')
  assert.equal(caps.imageGeneration, 'unknown')
  assert.equal(caps.audio, 'unknown')
  assert.equal(caps.embeddings, 'unknown')
  assert.equal(caps.streaming, 'supported', 'streaming defaults to supported only when not declared false')
  assert.equal(evidence.vision, 'none')
})

test('capabilities: provider metadata drives modalities; known facts drive tool calling', () => {
  const { capabilities: caps } = capabilities.resolveModelCapabilities({
    model: {
      // A non-registered id with a known tool-calling fact — the metadata
      // path must drive modalities (registered Gemo ids short-circuit above).
      id: 'kimi-k3.1-pro',
      contextLength: 1_000_000,
      maxOutputTokens: 32_768,
      inputModalities: ['text', 'image', 'audio'],
      outputModalities: ['text', 'audio', 'embedding'],
      streaming: false,
    },
    reasoning: 'supported',
  })
  assert.equal(caps.vision, 'supported')
  assert.equal(caps.audio, 'supported')
  assert.equal(caps.embeddings, 'supported')
  assert.equal(caps.streaming, 'unsupported')
  assert.equal(caps.toolCalling, 'supported')
  assert.equal(caps.contextWindow, 1_000_000)
  assert.equal(caps.maxOutputTokens, 32_768)

  const imageModel = capabilities.resolveModelCapabilities({
    model: { id: 'some-image-model', outputModalities: ['image'] },
  })
  assert.equal(imageModel.capabilities.imageGeneration, 'supported')
  assert.equal(imageModel.capabilities.audio, 'unsupported')
  const refusedTools = capabilities.resolveModelCapabilities({
    model: { id: 'sage-a1.5-taiyi' },
  })
  assert.equal(refusedTools.capabilities.toolCalling, 'unsupported')
})

test('probe: requests follow the provider protocol and auth style', () => {
  const openai = probe.buildReachabilityProbe(
    { baseUrl: 'https://api.example.com/v1', apiKey: 'k' },
    { model: 'm', offWire: { thinking: { type: 'disabled' } } }
  )
  assert.equal(openai.url, 'https://api.example.com/v1/chat/completions')
  assert.equal(openai.headers.Authorization, 'Bearer k')
  assert.equal(openai.headers['x-api-key'], undefined)
  assert.equal(openai.body.max_tokens, 1)
  assert.deepEqual(openai.body.thinking, { type: 'disabled' })

  const anthropic = probe.buildReachabilityProbe(
    { baseUrl: 'https://api.anthropic.com/v1', apiKey: 'k', kind: 'anthropic' },
    { model: 'claude-opus-4-6', offWire: { thinking: { type: 'disabled' } } }
  )
  assert.equal(anthropic.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(anthropic.headers['x-api-key'], 'k')
  assert.equal(anthropic.headers['anthropic-version'], '2023-06-01')
  assert.equal(anthropic.headers.Authorization, undefined)
  assert.equal(anthropic.body.max_tokens, 1)
  assert.ok(Array.isArray(anthropic.body.messages))

  const visionOpenai = probe.buildVisionProbe(
    { baseUrl: 'https://api.example.com/v1', apiKey: 'k' },
    { modelId: 'm', imageBase64: 'AAAA', text: 'describe' }
  )
  assert.equal(visionOpenai.body.messages[0].content[1].type, 'image_url')

  const visionAnthropic = probe.buildVisionProbe(
    { baseUrl: 'https://api.anthropic.com/v1', apiKey: 'k' },
    { modelId: 'claude-opus-4-6', imageBase64: 'AAAA', text: 'describe' }
  )
  assert.equal(visionAnthropic.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(visionAnthropic.headers['x-api-key'], 'k')
  assert.equal(visionAnthropic.body.messages[0].content[0].type, 'image')
  assert.equal(visionAnthropic.body.messages[0].content[0].source.media_type, 'image/png')
})

const providerFixture = (overrides = {}) => ({
  id: 'provider-one',
  name: 'Custom',
  baseUrl: 'https://api.example.com/v1',
  kind: 'openai',
  builtIn: false,
  apiKey: null,
  createdAt: 1,
  models: [],
  modelsFetchedAt: null,
  defaultModel: null,
  ...overrides,
})

const modelFixture = (id, overrides = {}) => ({
  id,
  name: id,
  ownedBy: null,
  ready: true,
  contextLength: null,
  maxOutputTokens: null,
  inputModalities: ['text'],
  outputModalities: ['text'],
  streaming: true,
  pricing: { prompt: null, cachedPrompt: null, completion: null },
  rateLimitPerMinute: null,
  ...overrides,
})

test('provider records: custom endpoints discard OpenRouter-only model data', () => {
  const normalized = providerRecord.normalizeProviderRecord(
    providerFixture({
      name: 'OpenRouter',
      baseUrl: 'api.example.com/v1/',
      defaultModel: 'openrouter/auto',
      models: [modelFixture('openrouter/auto'), modelFixture('custom-model')],
    })
  )
  assert.equal(normalized.baseUrl, 'https://api.example.com/v1')
  assert.equal(normalized.name, 'api.example.com')
  assert.deepEqual(normalized.models.map((model) => model.id), ['custom-model'])
  assert.equal(normalized.defaultModel, 'custom-model')

  const openRouter = providerRecord.normalizeProviderRecord(
    providerFixture({
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      defaultModel: 'openrouter/auto',
      models: [modelFixture('openrouter/auto')],
    })
  )
  assert.equal(openRouter.baseUrl, 'https://openrouter.ai/api/v1')
  assert.deepEqual(openRouter.models.map((model) => model.id), ['openrouter/auto'])
  assert.equal(openRouter.defaultModel, 'openrouter/auto')
})

test('provider records: duplicate endpoints merge into the preferred provider', () => {
  const first = providerFixture({
    id: 'first',
    name: 'First',
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'first-key',
    models: [modelFixture('first-model')],
    defaultModel: 'first-model',
  })
  const preferred = providerFixture({
    id: 'preferred',
    name: 'Preferred',
    baseUrl: 'api.example.com/v1',
    apiKey: null,
    models: [modelFixture('preferred-model')],
    modelsFetchedAt: 123,
    defaultModel: null,
  })
  const other = providerFixture({ id: 'other', baseUrl: 'https://other.example.com/v1' })
  const deduped = providerRecord.dedupeProviders([first, preferred, other], 'preferred')
  assert.equal(deduped.length, 2)
  const merged = deduped.find((provider) => provider.id === 'preferred')
  assert.ok(merged)
  assert.equal(merged.apiKey, 'first-key')
  assert.equal(merged.defaultModel, 'first-model')
  assert.equal(merged.modelsFetchedAt, 123)
  assert.deepEqual(merged.models.map((model) => model.id), ['preferred-model', 'first-model'])
  assert.ok(deduped.some((provider) => provider.id === 'other'))
})

test('ProviderCenter: custom provider is the default and model ID has one input', () => {
  const tsx = read('src/components/settings/ProviderCenter.tsx')
  assert.ok(tsx.includes("const initialEntryId = initialEntry ? initialEntry.id : CUSTOM_ID"))
  assert.ok(!tsx.includes("initialEntryId = initialEntry ? initialEntry.id : editing ? CUSTOM_ID : 'openrouter'"))
  assert.ok(!tsx.includes('customModel'))
  assert.ok(!tsx.includes('pcCustomModelLabel'))
  assert.ok(tsx.includes('ModelCombobox'), 'the model field is a real combobox (datalist was invisible)')
  assert.ok(tsx.includes('role="combobox"') && tsx.includes('role="listbox"'), 'the model list opens as an accessible listbox')
  assert.ok(!tsx.includes('<datalist'), 'the broken datalist selector is gone')
  assert.ok(tsx.includes('pcModelEmpty'), 'an empty model list explains how to load models')
  assert.ok(tsx.includes("setEntryId(CUSTOM_ID)"))
  const en = read('src/i18n/en.ts')
  assert.ok(en.includes("pcProviderCustom: 'Custom provider'"))
  assert.ok(!en.includes('pcCustomModelLabel'))
})

test('storage keys: one provider namespace; legacy keys only for read migration', () => {
  assert.equal(storageKeys.PROVIDER_KEYS.providers, 'gemo:provider:list')
  assert.equal(storageKeys.PROVIDER_KEYS.activeProvider, 'gemo:provider:active')
  assert.ok(storageKeys.PROVIDER_KEYS.capabilityCache(2).startsWith('gemo:provider:'))
  assert.equal(storageKeys.LEGACY_PROVIDER_KEYS.providers, 'chat-demo:providers')
  assert.equal(typeof storageKeys.readStorageWithLegacy, 'function')
  const original = globalThis.localStorage
  globalThis.localStorage = {
    getItem: (key) => (key === 'gemo:provider:list' ? null : key === 'chat-demo:providers' ? 'legacy' : null),
  }
  try {
    assert.equal(storageKeys.readStorageWithLegacy('gemo:provider:list', 'chat-demo:providers'), 'legacy')
  } finally {
    globalThis.localStorage = original
  }
})
