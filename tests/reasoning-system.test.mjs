#!/usr/bin/env node
/**
 * Unified Reasoning System tests.
 *
 * Covers: the model capability resolver, one Reasoning Controller plan per
 * request, native per-provider wire transforms (OpenAI, Anthropic, DeepSeek,
 * GLM, Kimi, Qwen, OpenAI-compatible), real stream parsing (OpenAI aliases and
 * Anthropic thinking blocks + signatures + tools), and the timeline/view
 * guarantees that completed reasoning and activities are never hidden.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

const {
  capabilities,
  reasoning,
  reasoningAdapters,
  reasoningRejection,
  activity,
  view,
  capabilityRegistry,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()
const { loadEngine, loadMapper } = await import('./engine-build.mjs')
const engine = await loadEngine()
const { createEngineEventMapper } = await loadMapper()

const model = (id, extra = {}) => ({ id, outputModalities: ['text'], ...extra })

/* -------------------------------------------------------------------------- */
/* Model capability resolver                                                  */
/* -------------------------------------------------------------------------- */

test('capabilities: OpenAI 2025+ families — real off switch and effort subsets', () => {
  const g5 = capabilities.resolveReasoningCapabilities({ model: model('gpt-5') })
  assert.equal(g5.supportsThinking, true)
  assert.equal(g5.canDisable, false, 'GPT-5 has no native off switch')
  assert.deepEqual([...g5.efforts], ['minimal', 'low', 'medium', 'high'])
  assert.ok(g5.constraint)

  const g51 = capabilities.resolveReasoningCapabilities({ model: model('gpt-5.1') })
  assert.equal(g51.canDisable, true)
  assert.equal(g51.offStrategy, 'none-effort')
  assert.deepEqual([...g51.efforts], ['low', 'medium', 'high'])

  const g52 = capabilities.resolveReasoningCapabilities({ model: model('gpt-5.2') })
  assert.ok(g52.efforts.includes('xhigh'), 'GPT-5.2 accepts xhigh')
  assert.equal(g52.offStrategy, 'none-effort')

  const o3 = capabilities.resolveReasoningCapabilities({ model: model('o3') })
  assert.equal(o3.canDisable, false)
  assert.equal(o3.alwaysThinks, true)
  assert.deepEqual([...o3.efforts], ['low', 'medium', 'high'])
})

test('capabilities: Claude 2025+ — manual budget vs adaptive thinking, signatures required', () => {
  const c45 = capabilities.resolveReasoningCapabilities({ model: model('claude-sonnet-4-5') })
  assert.equal(c45.protocol, 'anthropic-messages')
  assert.equal(c45.dialect, 'anthropic')
  assert.equal(c45.adaptiveThinking, false)
  assert.equal(c45.supportsBudget, true)
  assert.equal(c45.canDisable, true)
  assert.ok(c45.fields.includes('signature'))

  const c46 = capabilities.resolveReasoningCapabilities({ model: model('claude-opus-4-6') })
  assert.equal(c46.adaptiveThinking, true)
  assert.ok(c46.efforts.includes('max'))
  assert.ok(!c46.efforts.includes('xhigh'), '4.6 exposes max, not xhigh')

  const c47 = capabilities.resolveReasoningCapabilities({ model: model('claude-opus-4-7') })
  assert.ok(c47.efforts.includes('xhigh'))

  const old = capabilities.resolveReasoningCapabilities({ model: model('claude-3-opus') })
  assert.equal(old.supportsThinking, false)
  const old35 = capabilities.resolveReasoningCapabilities({ model: model('claude-3-5-sonnet') })
  assert.equal(old35.supportsThinking, false)
})

test('capabilities: requested deployment families + unknown models get no automatic effort', () => {
  const atria = capabilities.resolveReasoningCapabilities({ model: model('atria-dawn') })
  assert.deepEqual([...atria.efforts], ['minimal', 'low', 'medium', 'high'])

  // Live-verified on discovery-api (2026-12-16): low/high/xhigh/max accepted,
  // medium and minimal rejected with 400.
  const ds = capabilities.resolveReasoningCapabilities({ model: model('deepseek-v4.1-flash-1017') })
  assert.equal(ds.dialect, 'deepseek')
  assert.deepEqual([...ds.efforts], ['low', 'high', 'xhigh', 'max'])
  assert.equal(ds.canDisable, true)
  assert.equal(ds.offStrategy, 'thinking-disabled')

  const gemo = capabilities.resolveReasoningCapabilities({ model: model('gemo-2.7') })
  assert.deepEqual([...gemo.efforts], ['low', 'high', 'xhigh', 'max'], 'Gemo-2.7 runs deepseek-v4.1-flash-1017')

  const glm = capabilities.resolveReasoningCapabilities({ model: model('glm-5.3') })
  assert.equal(glm.dialect, 'zai')
  assert.equal(glm.offStrategy, 'thinking-disabled')
  assert.equal(glm.source, 'registry', 'glm-5.3 follows the family rule only')
  assert.deepEqual([...glm.efforts], ['low', 'high', 'max'])

  const kimi = capabilities.resolveReasoningCapabilities({ model: model('kimi-k3.1-pro') })
  assert.equal(kimi.canDisable, false)
  assert.ok(kimi.constraint)

  const qwen = capabilities.resolveReasoningCapabilities({ model: model('qwen3.8-27b') })
  assert.equal(qwen.dialect, 'alibaba')
  assert.equal(qwen.offStrategy, 'enable-thinking-false')

  const unknown = capabilities.resolveReasoningCapabilities({ model: model('acme-nebulon-7b') })
  assert.equal(unknown.supportsThinking, false)
  assert.deepEqual([...unknown.efforts], [], 'unknown model must not get reasoning effort')
})

test('capability report mirrors the single resolver instead of a second matrix', () => {
  const provider = { id: 'official-intern-ai', kind: 'openai', baseUrl: 'https://discovery-api.intern-ai.org.cn/v1' }
  const report = capabilityRegistry.getModelCapabilities(provider, { id: 'deepseek-v4.1-flash-1017' })
  assert.equal(report.reasoning, 'supported')
  assert.deepEqual(report.reasoningEfforts, ['low', 'high', 'xhigh', 'max'])
  assert.equal(report.thinkingDisable, 'thinking: { type: "disabled" }')
  assert.equal(capabilityRegistry.modelSupportsThinking(provider, { id: 'deepseek-v4.1-flash-1017' }), true)

  const unknown = capabilityRegistry.getModelCapabilities(provider, { id: 'acme-nebulon-7b' })
  assert.equal(unknown.reasoning, 'unknown', 'unknown models are not granted reasoning')
  assert.deepEqual(unknown.reasoningEfforts, [])

  const alwaysOn = capabilityRegistry.getModelCapabilities(provider, { id: 'kimi-k3.1-pro' })
  assert.match(alwaysOn.thinkingDisable, /no off switch/)

  const viaGateway = capabilityRegistry.getModelCapabilities(
    { id: 'openrouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
    { id: 'claude-opus-4-6' }
  )
  assert.equal(viaGateway.reasoning, 'supported')
  assert.equal(viaGateway.thinkingDisable, 'omit reasoning fields (provider default is non-thinking)')
})

test('capabilities: supportsThinking is independent from having an effort list', () => {
  const claude37 = capabilities.resolveReasoningCapabilities({ model: model('claude-3-7-sonnet') })
  assert.equal(claude37.supportsThinking, true)
  assert.equal(claude37.efforts.length, 0, 'manual-budget Claude exposes switch, not effort stops')
  const provider = { id: 'p', kind: 'openai', baseUrl: 'https://api.example.test/v1' }
  assert.equal(capabilities.supportsThinking(provider, model('claude-3-7-sonnet')), true)
  assert.equal(capabilities.supportsThinking(provider, model('unknown-model-xyz')), false)
  assert.equal(
    capabilities.canDisableThinking('p', model('kimi-k3.1-pro')),
    false,
    'always-on model reports no off switch'
  )
})

test('capabilities: learned server receipts refine per provider+model', () => {
  globalThis.localStorage.clear()
  const p = 'prov-learn', m = 'gpt-5.1'
  assert.ok(capabilities.getSupportedEfforts(p, model(m)).includes('high'))
  capabilities.markEffortValueUnsupported(p, m, 'high')
  assert.ok(!capabilities.getSupportedEfforts(p, model(m)).includes('high'), 'learned value rejection applied')
  assert.ok(capabilities.getSupportedEfforts(p, model(m)).includes('low'))
  capabilities.markEffortUnsupported(p, m)
  assert.deepEqual(capabilities.getSupportedEfforts(p, model(m)), [], 'learned param rejection applied')
  capabilities.markEffortParamSupported(p, m)
  assert.ok(capabilities.getSupportedEfforts(p, model(m)).length > 0, 'learning repairs the coarse poison')
})

/* -------------------------------------------------------------------------- */
/* Reasoning Controller: one plan -> exact provider wire fields               */
/* -------------------------------------------------------------------------- */

test('controller: Off means Off when the model has a native off switch', () => {
  const g51 = reasoning.planReasoning({ requested: false, effort: 'high', providerId: 'p', model: model('gpt-5.1') })
  assert.equal(g51.active, false)
  assert.equal(g51.forced, false)
  assert.equal(g51.budgetReserve, false)
  assert.deepEqual(g51.wire, { reasoning_effort: 'none' }, 'OpenAI 5.1 native off value')

  const on = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('gpt-5.1') })
  assert.equal(on.active, true)
  assert.equal(on.effort, 'high')
  assert.equal(on.budgetReserve, true)
  assert.deepEqual(on.wire, { reasoning_effort: 'high' })
})

test('controller: a reasoning-only model surfaces the constraint instead of pretending Off', () => {
  const off = reasoning.planReasoning({ requested: false, effort: 'high', providerId: 'p', model: model('o3') })
  assert.equal(off.active, true, 'o3 still reasons')
  assert.equal(off.forced, true)
  assert.equal(off.budgetReserve, true, 'tokens are still spent on reasoning')
  assert.equal(off.effort, undefined, 'Off never silently sends a higher explicit level')
  assert.deepEqual(off.wire, {})
  assert.ok(off.constraint)
})

test('controller: Anthropic — disabled off, adaptive effort, manual budget below max_tokens', () => {
  const off = reasoning.planReasoning({ requested: false, providerId: 'p', model: model('claude-opus-4-6') })
  assert.deepEqual(off.wire, { thinking: { type: 'disabled' } })
  assert.equal(off.budgetReserve, false)

  const adaptive = reasoning.planReasoning({
    requested: true,
    effort: 'high',
    providerId: 'p',
    model: model('claude-opus-4-6', { maxOutputTokens: 32000 }),
  })
  assert.equal(adaptive.mode, 'adaptive')
  assert.deepEqual(adaptive.wire, {
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high' },
  })

  const manual = reasoning.planReasoning({
    requested: true,
    effort: 'high',
    providerId: 'p',
    model: model('claude-sonnet-4-5', { maxOutputTokens: 10000 }),
  })
  assert.equal(manual.mode, 'budget')
  assert.ok(manual.budgetTokens >= 1024)
  assert.ok(manual.budgetTokens < 10000, 'budget_tokens must stay below max_tokens')
  assert.equal(manual.wire.thinking.type, 'enabled')
  assert.equal(manual.wire.thinking.budget_tokens, manual.budgetTokens)
})

test('controller: DeepSeek, GLM, Kimi, Qwen wire fields and forced constraints', () => {
  const dsOff = reasoning.planReasoning({ requested: false, providerId: 'p', model: model('deepseek-v4.1-flash-1017') })
  assert.deepEqual(dsOff.wire, { thinking: { type: 'disabled' } })
  const dsOn = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('deepseek-v4.1-flash-1017') })
  assert.deepEqual(dsOn.wire, { reasoning_effort: 'high' })
  for (const level of ['xhigh', 'max']) {
    const plan = reasoning.planReasoning({ requested: true, effort: level, providerId: 'p', model: model('deepseek-v4.1-flash-1017') })
    assert.deepEqual(plan.wire, { reasoning_effort: level }, `${level} is sent as-is`)
  }
  const dsMedium = reasoning.planReasoning({ requested: true, effort: 'medium', providerId: 'p', model: model('deepseek-v4.1-flash-1017') })
  assert.deepEqual(dsMedium.wire, {}, 'unsupported effort is never sent; falls back to Auto')
  assert.equal(dsMedium.active, true, 'unknown effort never disables reasoning')

  const glmOff = reasoning.planReasoning({ requested: false, providerId: 'p', model: model('glm-5.3') })
  assert.deepEqual(glmOff.wire, { thinking: { type: 'disabled' } })
  const glmOn = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('glm-5.3') })
  assert.deepEqual(glmOn.wire, { reasoning_effort: 'high' })
  const glmLow = reasoning.planReasoning({ requested: true, effort: 'low', providerId: 'p', model: model('glm-5.3') })
  assert.deepEqual(glmLow.wire, { reasoning_effort: 'low' })
  const glmMax = reasoning.planReasoning({ requested: true, effort: 'max', providerId: 'p', model: model('glm-5.3') })
  assert.deepEqual(glmMax.wire, { reasoning_effort: 'max' })
  const glmUnsupported = reasoning.planReasoning({ requested: true, effort: 'medium', providerId: 'p', model: model('glm-5.3') })
  assert.deepEqual(glmUnsupported.wire, {}, 'effort outside the rule list is never sent')

  const kimiOff = reasoning.planReasoning({ requested: false, providerId: 'p', model: model('kimi-k3.1-pro') })
  assert.equal(kimiOff.forced, true)
  assert.equal(kimiOff.active, true)
  assert.ok(kimiOff.constraint)
  const kimiOn = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('kimi-k3.1-pro') })
  assert.deepEqual(kimiOn.wire, { reasoning_effort: 'high' })

  const qwenOff = reasoning.planReasoning({ requested: false, providerId: 'p', model: model('qwen3.8-27b') })
  assert.deepEqual(qwenOff.wire, { enable_thinking: false })
  const qwenOn = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('qwen3.8-27b') })
  assert.deepEqual(qwenOn.wire, { enable_thinking: true, reasoning_effort: 'high' })

  const atria = reasoning.planReasoning({ requested: true, providerId: 'p', model: model('atria-dawn') })
  assert.equal(atria.active, true)
  assert.equal(atria.mode, 'auto')
  assert.deepEqual(atria.wire, {}, 'Auto on compatible providers sends no field')
})

test('controller: rejected off field falls back honestly and never turns thinking on silently', () => {
  const p = 'prov-off-fallback'
  const m = 'deepseek-v4.1-flash-1017'
  const first = reasoning.planReasoning({ requested: false, providerId: p, model: model(m) })
  assert.equal(first.active, false)
  assert.deepEqual(first.wire, { thinking: { type: 'disabled' } })

  // Primary off field rejected: DeepSeek has a second real off switch.
  capabilities.markReasoningParamUnsupported(p, m, 'thinking')
  const ds = capabilities.resolveReasoningCapabilities({ providerId: p, model: model(m) })
  assert.equal(ds.offStrategy, 'none-effort')
  assert.equal(ds.canDisable, true, 'the second off switch keeps Off real')
  const second = reasoning.planReasoning({ requested: false, providerId: p, model: model(m) })
  assert.equal(second.active, false)
  assert.deepEqual(second.wire, { reasoning_effort: 'none' })

  // Both off fields rejected: report no off switch; never omit silently.
  capabilities.markEffortValueUnsupported(p, m, 'none')
  const ds2 = capabilities.resolveReasoningCapabilities({ providerId: p, model: model(m) })
  assert.equal(ds2.canDisable, false)
  assert.equal(ds2.alwaysThinks, true)
  assert.equal(ds2.offStrategy, 'unsupported')
  assert.ok(ds2.constraint)
  const third = reasoning.planReasoning({ requested: false, providerId: p, model: model(m) })
  assert.equal(third.active, true)
  assert.equal(third.forced, true)
  assert.ok(third.constraint, 'the honest limitation is surfaced')

  // A later successful off request heals the earlier rejection receipt.
  capabilities.markReasoningParamSupported(p, m, 'thinking')
  const healed = capabilities.resolveReasoningCapabilities({ providerId: p, model: model(m) })
  assert.equal(healed.offStrategy, 'thinking-disabled')
  assert.equal(healed.canDisable, true)
})

test('controller: non-DeepSeek dialect with rejected off field reports always-on, not omit', () => {
  const p = 'prov-off-glm'
  const m = 'glm-5.3'
  capabilities.markReasoningParamUnsupported(p, m, 'thinking')
  const caps = capabilities.resolveReasoningCapabilities({ providerId: p, model: model(m) })
  assert.equal(caps.canDisable, false)
  assert.equal(caps.alwaysThinks, true)
  assert.equal(caps.offStrategy, 'unsupported')
  const plan = reasoning.planReasoning({ requested: false, providerId: p, model: model(m) })
  assert.equal(plan.active, true)
  assert.equal(plan.forced, true)
  assert.ok(plan.constraint)
})

test('rejection: only a field actually sent can trigger a reasoning retry', () => {
  const { isReasoningRejection } = reasoningRejection
  const offWire = { thinking: { type: 'disabled' } }
  assert.equal(isReasoningRejection('messages[0].role is invalid', { wire: offWire }), false)
  assert.equal(isReasoningRejection('Unsupported parameter: temperature', { wire: offWire }), false)
  assert.equal(isReasoningRejection('context length exceeded', { wire: offWire }), false)
  assert.equal(isReasoningRejection('thinking is not supported', { wire: {} }), false)
  assert.equal(isReasoningRejection('thinking is not supported for this model', { wire: offWire }), true)
  assert.equal(isReasoningRejection('Unsupported chat parameter: thinking', { wire: offWire }), true)
  assert.equal(
    isReasoningRejection('unknown variant `medium`, expected one of low/high/xhigh/max', {
      wire: { reasoning_effort: 'high' },
      effort: 'high',
    }),
    true
  )
  assert.equal(isReasoningRejection('reasoning_effort is invalid', { wire: offWire }), false)
})

test('controller: offReasoningWire gives helper calls the same real off switch', () => {
  assert.deepEqual(
    reasoning.offReasoningWire({ id: 'p' }, 'deepseek-v4.1-flash-1017'),
    { thinking: { type: 'disabled' } }
  )
  assert.deepEqual(reasoning.offReasoningWire({ id: 'p' }, 'acme-nebulon-7b'), {})
})

test('controller: unsupported models never emit reasoning fields or reserve budget', () => {
  const plan = reasoning.planReasoning({ requested: true, effort: 'high', providerId: 'p', model: model('acme-nebulon-7b') })
  assert.equal(plan.supported, false)
  assert.equal(plan.active, false)
  assert.equal(plan.budgetReserve, false)
  assert.deepEqual(plan.wire, {})
  assert.equal(plan.wire.reasoning_effort, undefined)
})

test('adapters: reasoning text aliases are normalized without duplicates', () => {
  assert.equal(reasoningAdapters.reasoningTextFromDelta({ reasoning_content: 'A' }), 'A')
  assert.equal(reasoningAdapters.reasoningTextFromDelta({ reasoning: 'B' }), 'B')
  assert.equal(reasoningAdapters.reasoningTextFromDelta({ reasoning_text: 'C' }), 'C')
  assert.equal(reasoningAdapters.reasoningTextFromDelta({ thinking: 'D' }), 'D')
  assert.equal(reasoningAdapters.reasoningTextFromDelta({ reasoning: { text: 'E' } }), 'E')
  assert.equal(
    reasoningAdapters.reasoningTextFromDelta({ reasoning_content: 'A', reasoning: 'B' }),
    'A',
    'one chunk yields one delta'
  )
})

/* -------------------------------------------------------------------------- */
/* Real adapters over fake HTTP streams                                       */
/* -------------------------------------------------------------------------- */

const sseResponse = (text, contentType = 'text/event-stream') =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.close()
      },
    }),
    { status: 200, headers: { 'content-type': contentType } }
  )

const collect = async (iterable) => {
  const out = []
  for await (const item of iterable) out.push(item)
  return out
}

test('OpenAI adapter: streams reasoning_content, reasoning, reasoning_text and content', async () => {
  let capturedBody = null
  const frames = [
    { choices: [{ delta: { reasoning_content: 'step 1 ' } }] },
    { choices: [{ delta: { reasoning: 'step 2 ' } }] },
    { choices: [{ delta: { reasoning_text: 'step 3' } }] },
    { choices: [{ delta: { content: 'Answer' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 1 } } },
  ]
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join('') + 'data: [DONE]\n\n'
  const adapter = engine.createOpenAICompatibleAdapter({
    baseUrl: 'https://example.test/v1',
    apiKey: 'k',
    fetchImpl: async (url, init) => {
      capturedBody = JSON.parse(init.body)
      return sseResponse(frames)
    },
  })
  const events = await collect(
    adapter.stream({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 1234,
      maxOutputField: 'max_completion_tokens',
      extraBody: { reasoning_effort: 'high' },
      signal: new AbortController().signal,
    })
  )
  const reasoning = events.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join('')
  assert.equal(reasoning, 'step 1 step 2 step 3', 'all reasoning aliases survive in order')
  assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'Answer')
  assert.equal(events.at(-1).type, 'finish')
  assert.equal(events.at(-1).reason, 'stop')
  assert.equal(capturedBody.max_completion_tokens, 1234, 'exact output cap field is used')
  assert.equal(capturedBody.reasoning_effort, 'high')
})

test('Anthropic adapter: native /v1/messages body, thinking blocks, signature and tools', async () => {
  let capturedUrl = ''
  let capturedHeaders = null
  let capturedBody = null
  const frames = [
    { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10, cache_read_input_tokens: 5 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'reasoning text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-abc' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'final answer' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: {} } },
    { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"query":"x"}' } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20, output_tokens_details: { thinking_tokens: 8 } } },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
  const adapter = engine.createAnthropicAdapter({
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'test-key',
    fetchImpl: async (url, init) => {
      capturedUrl = url
      capturedHeaders = init.headers
      capturedBody = JSON.parse(init.body)
      return sseResponse(frames)
    },
  })
  const events = await collect(
    adapter.stream({
      model: 'claude-opus-4-6',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          reasoning: [{ text: 'earlier thought', signature: 'sig-prev' }],
          toolCalls: [{ id: 'toolu_0', name: 'web_search', arguments: '{"query":"a"}' }],
        },
        { role: 'tool', content: 'tool result', toolCallId: 'toolu_0' },
      ],
      tools: [{ name: 'web_search', description: 'search', parameters: { type: 'object', properties: {} } }],
      maxOutputTokens: 12000,
      extraBody: {
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: 'high' },
      },
      signal: new AbortController().signal,
    })
  )
  assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages')
  assert.equal(capturedHeaders['x-api-key'], 'test-key')
  assert.equal(capturedBody.system, 'sys')
  assert.equal(capturedBody.max_tokens, 12000)
  assert.deepEqual(capturedBody.thinking, { type: 'adaptive', display: 'summarized' })
  assert.deepEqual(capturedBody.output_config, { effort: 'high' })
  const assistant = capturedBody.messages.find((m) => m.role === 'assistant')
  assert.ok(
    assistant.content.some((b) => b.type === 'thinking' && b.signature === 'sig-prev' && b.thinking === 'earlier thought'),
    'thinking signature is preserved on the assistant turn'
  )
  assert.ok(assistant.content.some((b) => b.type === 'tool_use' && b.id === 'toolu_0'))
  const toolResult = capturedBody.messages.find(
    (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')
  )
  assert.ok(toolResult, 'tool results are sent as Anthropic tool_result blocks')

  assert.equal(events.filter((e) => e.type === 'reasoning.delta').map((e) => e.text).join(''), 'reasoning text')
  assert.equal(events.filter((e) => e.type === 'reasoning.signature').map((e) => e.signature).join(''), 'sig-abc')
  assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'final answer')
  const args = events.filter((e) => e.type === 'tool_call.delta').map((e) => e.argumentsDelta ?? '').join('')
  assert.equal(args, '{"query":"x"}')
  const finish = events.at(-1)
  assert.equal(finish.type, 'finish')
  assert.equal(finish.reason, 'tool_calls')
  const usage = events.filter((e) => e.type === 'usage').at(-1).usage
  assert.equal(usage.inputTokens, 15)
  assert.equal(usage.outputTokens, 20)
  assert.equal(usage.reasoningTokens, 8)
})

test('runChat + Anthropic adapter: thinking signature survives a tool round into the next request', async () => {
  const bodies = []
  let call = 0
  const toolFrames = [
    { type: 'message_start', message: { usage: { input_tokens: 5 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan tool' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-round-1' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'echo', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"x":1}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 10 } },
    { type: 'message_stop' },
  ]
  const answerFrames = [
    { type: 'message_start', message: { usage: { input_tokens: 9 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ]
  const encoder = (events) =>
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')

  const adapter = engine.createAnthropicAdapter({
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'k',
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      call += 1
      return sseResponse(encoder(call === 1 ? toolFrames : answerFrames))
    },
  })
  const registry = new engine.ToolRegistry()
  registry.register({
    id: 'echo',
    name: 'echo',
    description: 'echo',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 1000,
    execute: async () => 'echo-result',
  })
  const events = await collect(
    engine.runChat({
      requestId: 'r1',
      adapter,
      model: 'claude-opus-4-6',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }],
      registry,
      signal: new AbortController().signal,
      extraBody: { thinking: { type: 'adaptive', display: 'summarized' } },
    })
  )
  assert.ok(events.some((e) => e.type === 'reasoning.delta' && e.text === 'plan tool'))
  assert.ok(events.some((e) => e.type === 'reasoning.signature' && e.signature === 'sig-round-1'))
  assert.ok(events.some((e) => e.type === 'stream.completed'))
  assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'done')
  assert.equal(bodies.length, 2)
  const secondAssistant = bodies[1].messages.find((m) => m.role === 'assistant')
  assert.ok(
    secondAssistant.content.some((b) => b.type === 'thinking' && b.signature === 'sig-round-1'),
    'second round replays the signed thinking block'
  )
  assert.ok(
    bodies[1].messages.some((m) => m.role === 'user' && m.content.some((b) => b.type === 'tool_result' && b.content === 'echo-result'))
  )
})

test('runChat + OpenAI adapter: reasoning_content survives a tool round into the next request', async () => {
  const bodies = []
  let call = 0
  const encoder = (frames) =>
    frames.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
  const toolFrames = [
    { choices: [{ delta: { reasoning_content: 'plan ' } }] },
    { choices: [{ delta: { reasoning_content: 'tool' } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_1', type: 'function', function: { name: 'echo', arguments: '{"x":1}' } },
            ],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]
  const answerFrames = [
    { choices: [{ delta: { content: 'done' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]
  const adapter = engine.createOpenAICompatibleAdapter({
    baseUrl: 'https://example.test/v1',
    apiKey: 'k',
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      call += 1
      return sseResponse(encoder(call === 1 ? toolFrames : answerFrames))
    },
  })
  const registry = new engine.ToolRegistry()
  registry.register({
    id: 'echo',
    name: 'echo',
    description: 'echo',
    inputSchema: { type: 'object', properties: {} },
    permissions: [],
    timeoutMs: 1000,
    execute: async () => 'echo-result',
  })
  const events = await collect(
    engine.runChat({
      requestId: 'r-openai',
      adapter,
      model: 'deepseek-v4.1-flash-1017',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }],
      registry,
      signal: new AbortController().signal,
    })
  )
  assert.ok(events.some((e) => e.type === 'stream.completed'))
  assert.equal(events.filter((e) => e.type === 'text.delta').map((e) => e.text).join(''), 'done')
  assert.equal(bodies.length, 2)
  assert.equal(
    bodies[0].messages.some((m) => 'reasoning_content' in m),
    false,
    'reasoning is not invented on the first request'
  )
  const assistant = bodies[1].messages.find((m) => m.role === 'assistant')
  assert.equal(assistant.reasoning_content, 'plan tool', 'the tool round replays its reasoning_content')
  assert.ok(assistant.tool_calls?.[0]?.id === 'call_1')
  assert.ok(
    bodies[1].messages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_1' && m.content === 'echo-result'),
    'tool result follows the assistant reasoning message'
  )
})

test('event mapper: reasoning.signature becomes a signature_delta on the open thinking block', () => {
  const mapper = createEngineEventMapper({ model: 'claude' })
  const out = [
    ...mapper.map({ type: 'message.started', messageId: 'm', requestId: 'r', seq: 1, at: 1 }),
    ...mapper.map({ type: 'reasoning.delta', messageId: 'm', text: 'x', requestId: 'r', seq: 2, at: 2 }),
    ...mapper.map({ type: 'reasoning.signature', messageId: 'm', signature: 's', requestId: 'r', seq: 3, at: 3 }),
  ]
  const start = out.find((e) => e.type === 'content_block_start')
  assert.equal(start.content_block.type, 'thinking')
  const signature = out.find((e) => e.type === 'content_block_delta' && e.delta.type === 'signature_delta')
  assert.equal(signature.delta.signature, 's')
  assert.equal(signature.index, start.index)
})

/* -------------------------------------------------------------------------- */
/* Timeline / view: no hiding of reasoning or completed activities            */
/* -------------------------------------------------------------------------- */

const thinkingStep = (key, text, ended = true) => ({
  type: 'thinking',
  key,
  blocks: [{ type: 'thinking', thinking: text, signature: '', startedAt: 100, ...(ended ? { endedAt: 200 } : {}) }],
})

test('view: thinking is visible only when thinking was enabled for the turn', () => {
  const blocks = [{ type: 'thinking', thinking: 'provider reasoned', signature: '' }, { type: 'text', text: 'answer' }]
  const off = view.buildReplyView(
    { id: 'a', role: 'assistant', createdAt: 1, model: null, thinking: false, status: 'done', blocks },
    false
  )
  assert.equal(off.steps.some((s) => s.type === 'thinking'), false)
  assert.equal(off.answer.text, 'answer')
  const on = view.buildReplyView(
    { id: 'b', role: 'assistant', createdAt: 1, model: null, thinking: true, status: 'done', blocks },
    false
  )
  assert.ok(on.steps.some((s) => s.type === 'thinking'))
})

test('timeline: completed reasoning, recovery stages and memory tools stay in the model', () => {
  const steps = [
    thinkingStep('think-1', 'done thinking', true),
    {
      type: 'execution',
      key: 'exec-1',
      items: [
        {
          stage: { id: 'st-1', stage: 'error_recovery', status: 'done', detail: 'resumed after retry', startedAt: 1, endedAt: 2 },
          tools: [],
        },
      ],
    },
    {
      type: 'tool',
      key: 'tool-1',
      block: {
        type: 'tool_step', id: 'tool-1', tool: 'memory_search', label: 'old note', status: 'done',
        input: { query: 'old note' }, startedAt: 10, endedAt: 20,
      },
    },
  ]
  const model = activity.deriveActivityTimeline(steps, { streaming: false, variant: 'chat' })
  assert.ok(model.items.some((item) => item.operation === 'thinking'), 'completed reasoning stays')
  assert.ok(
    model.items.some((item) => item.operation === 'recovery' && item.status === 'completed'),
    'completed recovery stays'
  )
  assert.ok(
    model.items.some((item) => item.operation === 'memory.search' && item.status === 'completed'),
    'completed registered tool stays'
  )
  assert.equal(model.empty, false)
})

test('root hiding branches are removed from the timeline, reasoning and history code', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.equal(timeline.includes("item.operation === 'recovery' && item.status !== 'active'"), false)
  assert.equal(timeline.includes('speechMode'), false, 'trace mode must not suppress thinking/activity rows')
  assert.equal(timeline.includes('DONE_VISIBLE_ROWS'), false, 'completed rows are never folded away')
  assert.equal(timeline.includes('FoldRow'), false)
  const reasoningSrc = read('src/components/messages/timeline/Reasoning.tsx')
  // v-next (أمر المستخدم): ينقفل تلقائيًا عند انتهاء البث، مع احترام الفتح/الإغلاق اليدوي
  assert.ok(reasoningSrc.includes('setInternalOpen(false)'), 'reasoning auto-collapses when streaming finishes')
  assert.ok(reasoningSrc.includes('userToggledRef'), 'manual toggle during streaming is respected')
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamSrc.includes("block.type === 'tool_step' || block.type === 'thinking'"), 'retry keeps reasoning')
  const replySrc = read('src/services/chat/reply.ts')
  assert.equal(replySrc.includes("reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')"), false)
  const toLocal = read('src/services/chat/history/toLocal.ts')
  assert.equal(toLocal.includes("block.type !== 'thinking' && (block.type !== 'text' || block.isTemplate)"), false)
  const archive = read('src/services/chat/history/toArchive.ts')
  assert.ok(archive.includes("type: 'THINK'"), 'thinking is archived')
})

test('reply area: reasoning effort label uses the message snapshot and covers xhigh/max', () => {
  const replyArea = read('src/components/messages/ReplyArea.tsx')
  assert.ok(
    replyArea.includes('message.requestSnapshot?.effort'),
    'the effort label must read the per-message snapshot, not the live model selection'
  )
  assert.ok(replyArea.includes('EFFORT_LEVEL_KEYS[effort]'), 'all effort levels incl. xhigh/max use one map')
  assert.equal(replyArea.includes("effort === 'medium'"), false, 'no local effort label branch')
})
