#!/usr/bin/env node
/**
 * R7 — ModelCapabilityRegistry + AdaptiveOutputBudget and friends.
 *
 * These tests use explicit fixtures, not guessed vendor numbers: each fixture
 * states the limit it is testing. The one real-registry test checks only that a
 * published entry or a provider declaration is honoured, never invented.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')

const registry = await loadUnit('src/services/tokens/registry')
const budgetMod = await loadUnit('src/services/tokens/adaptiveBudget')
const params = await loadUnit('src/services/tokens/requestParams')
const usageMod = await loadUnit('src/services/tokens/usageTracker')
const concurrencyMod = await loadUnit('src/services/tokens/concurrency')
const contextWindowMod = await loadUnit('src/services/tokens/contextWindow')
const compose = await loadUnit('src/services/policy/prompt/compose')

/** A capability report for a fixture model — every number is stated here. */
const caps = (over = {}) => ({
  provider: 'fixture',
  modelId: 'fixture-model',
  contextWindow: null,
  maxOutputTokens: null,
  tokenizer: 'estimate',
  supportsReasoning: false,
  supportsCachedInput: true,
  supportedParameters: { maxOutput: 'max_tokens', reasoning: null, streamUsage: true },
  reasoningReserveRatio: 0,
  source: 'provider-declared',
  ...over,
})

const declared = (contextLength, maxOutputTokens, over = {}) =>
  registry.resolveModelCapabilities({
    providerId: 'fixture',
    providerKind: 'openai',
    model: { id: 'fixture-model', contextLength, maxOutputTokens },
    ...over,
  })

test('R7: a model capped at 2048 never receives more than 2048 output tokens', () => {
  const c = declared(8192, 2048)
  assert.equal(c.maxOutputTokens, 2048)
  const wide = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens: 100 })
  assert.ok(wide.maxOutputTokens <= 2048, `got ${wide.maxOutputTokens}`)
  const tight = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens: 7000 })
  assert.ok(tight.maxOutputTokens <= 2048)
  assert.ok(tight.maxOutputTokens <= 8192 - 7000)
})

test('R7: a model capped at 4096 never receives more than 4096 output tokens', () => {
  const c = declared(32768, 4096)
  for (const inputTokens of [0, 1000, 8000, 30000]) {
    const b = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens })
    assert.ok(b.maxOutputTokens === null || b.maxOutputTokens <= 4096)
  }
})

test('R7: a model capped at 16384 keeps its real cap and is not shrunk to a global floor', () => {
  const c = declared(131072, 16384)
  const b = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens: 1000 })
  assert.equal(b.maxOutputTokens, 16384, 'the declared cap is used, not an arbitrary 4096')
})

test('R7: different context windows give different budgets for the same input', () => {
  const small = budgetMod.calculateOutputBudget({
    capabilities: caps({ contextWindow: 4096, maxOutputTokens: 16384 }),
    inputTokens: 1000,
  })
  const huge = budgetMod.calculateOutputBudget({
    capabilities: caps({ contextWindow: 131072, maxOutputTokens: 16384 }),
    inputTokens: 1000,
  })
  assert.equal(small.maxOutputTokens, 4096 - 1000)
  assert.equal(huge.maxOutputTokens, 16384)
  assert.ok(huge.maxOutputTokens > small.maxOutputTokens)
})

test('R7: reasoning tokens are reserved inside the window, never added on top', () => {
  const c = caps({
    contextWindow: 10000,
    maxOutputTokens: 8000,
    supportsReasoning: true,
    reasoningReserveRatio: 0.25,
  })
  const b = budgetMod.calculateOutputBudget({
    capabilities: c,
    inputTokens: 2000,
    thinkingEnabled: true,
  })
  assert.equal(b.reasoningReserveTokens, 2000)
  assert.equal(b.maxOutputTokens, 6000)
  assert.ok(b.maxOutputTokens + b.reasoningReserveTokens <= 8000)
  assert.ok(b.clampedBy.includes('reasoning-reserve'))
})

test('R7: a conversation that exceeds the context is trimmed without dropping the question', () => {
  const user = (id, content) => ({ id, role: 'user', content, files: [], createdAt: 0 })
  const replyOf = (n) => 'x'.repeat(n * 4)
  const rounds = Array.from({ length: 8 }, (_, i) => ({
    user: user(`u${i}`, `question ${i} ` + 'y'.repeat(400)),
    replyText: replyOf(300),
  }))
  const plan = contextWindowMod.planContextWindow({
    capabilities: { contextWindow: 4000 },
    rounds,
    question: user('q', 'continue please'),
    systemPromptTokens: 1000,
    outputReserveTokens: 1200,
  })
  assert.equal(plan.contextWindow, 4000)
  assert.ok(plan.omittedRounds > 0, 'old rounds must be left out')
  assert.ok(plan.needsSummary, 'omitted rounds must be summarised')
  assert.equal(plan.withinWindow, true, 'the plan must stay inside the window')
  assert.ok(plan.pinnedTokens + plan.usedTokens <= 4000)
  assert.ok(plan.budgetTokens > 0)
})

test('R7: missing capability data means no cap is sent, never a guessed number', () => {
  const c = registry.resolveModelCapabilities({
    providerId: 'fixture',
    model: { id: 'totally-unknown-model-xyz' },
  })
  assert.equal(c.contextWindow, null)
  assert.equal(c.maxOutputTokens, null)
  assert.equal(c.source, 'unknown')
  const b = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens: 500 })
  assert.equal(b.maxOutputTokens, null)
  assert.deepEqual(b.clampedBy, ['no-limit-known'])
  const built = params.buildTokenParameters({ capabilities: c, budget: b, effort: 'high' })
  assert.deepEqual(built, {}, 'no token field and no reasoning field without evidence')
})

test('R7: the output cap field follows the provider dialect', () => {
  assert.equal(registry.maxOutputParamFor('gpt-5', 'openai'), 'max_completion_tokens')
  assert.equal(registry.maxOutputParamFor('o3-mini', 'openai'), 'max_completion_tokens')
  assert.equal(registry.maxOutputParamFor('glm-5.3', 'openai'), 'max_tokens')
  assert.equal(registry.maxOutputParamFor('gemini-2.5-pro', 'google'), 'max_output_tokens')

  const reasoningModel = registry.resolveModelCapabilities({
    providerId: 'fixture',
    providerKind: 'openai',
    model: { id: 'gpt-5', contextLength: 400_000, maxOutputTokens: 128_000 },
    supportsReasoning: true,
  })
  const built = params.buildTokenParameters({
    capabilities: reasoningModel,
    budget: { maxOutputTokens: 900 },
    effort: 'medium',
  })
  // Reasoning fields live in the Reasoning Controller (planReasoning); token
  // parameters only carry the dialect-correct output cap field.
  assert.deepEqual(built, { max_completion_tokens: 900 })
  assert.ok(!('max_tokens' in built), 'the wrong dialect field must never be sent')
  assert.ok(!('reasoning_effort' in built), 'reasoning fields are not built by token parameters')

  const plain = params.buildTokenParameters({
    capabilities: caps({ supportsReasoning: false }),
    budget: { maxOutputTokens: 700 },
    effort: 'high',
  })
  assert.deepEqual(plain, { max_tokens: 700 })
  assert.ok(!('reasoning_effort' in plain), 'no reasoning field for a non-reasoning model')
})

test('R7: concurrent requests of different users never share a budget', () => {
  const manager = new concurrencyMod.ConcurrentUsageManager(4)
  const quota = 1000
  assert.equal(manager.begin({ userId: 'alice', requestId: 'a1', estimatedTokens: 600, quotaLimit: quota }).ok, true)
  const blocked = manager.begin({ userId: 'alice', requestId: 'a2', estimatedTokens: 600, quotaLimit: quota })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'quota-exceeded')
  assert.equal(blocked.remaining, 400)

  const bob = manager.begin({ userId: 'bob', requestId: 'b1', estimatedTokens: 600, quotaLimit: quota })
  assert.equal(bob.ok, true, 'bob has his own ledger')
  assert.equal(bob.remaining, 400)

  manager.settle({ userId: 'alice', requestId: 'a1', tokens: 200 })
  manager.settle({ userId: 'bob', requestId: 'b1', tokens: 300 })
  assert.equal(manager.usageOf('alice').tokens, 200)
  assert.equal(manager.usageOf('bob').tokens, 300)
  assert.equal(manager.usageOf('alice').inFlight, 0)
  assert.equal(manager.remainingFor('alice', quota), 800)
  assert.equal(manager.remainingFor('bob', quota), 700, 'bob quota was never spent by alice')
})

test('R7: a retry of the same request is reserved once and counted once', () => {
  const manager = new concurrencyMod.ConcurrentUsageManager(4)
  const first = manager.begin({ userId: 'alice', requestId: 'r1', estimatedTokens: 500 })
  const retry = manager.begin({ userId: 'alice', requestId: 'r1', estimatedTokens: 500 })
  assert.equal(first.ok, true)
  assert.equal(retry.ok, true, 'a retry of the same request is not a duplicate send')
  assert.equal(retry.reservedTokens, 500, 'a retry reserves nothing new')

  assert.equal(manager.settle({ userId: 'alice', requestId: 'r1', tokens: 420 }), true)
  assert.equal(manager.settle({ userId: 'alice', requestId: 'r1', tokens: 420 }), false)
  assert.equal(manager.usageOf('alice').requests, 1)
  assert.equal(manager.usageOf('alice').tokens, 420)

  const after = manager.begin({ userId: 'alice', requestId: 'r1', estimatedTokens: 500 })
  assert.equal(after.ok, false)
  assert.equal(after.reason, 'duplicate-request')
})

test('R7: missing provider usage is recorded as an estimate and replaced by a real figure', () => {
  const tracker = new usageMod.TokenUsageTracker()
  const first = tracker.record({
    requestId: 'req-1',
    userId: 'alice',
    provider: 'fixture',
    model: 'fixture-model',
    inputTokens: 1200,
    outputTokens: 300,
    source: 'estimated',
  })
  assert.equal(first.recorded, true)
  assert.equal(tracker.totals().estimatedRequests, 1)
  assert.equal(tracker.totals().requests, 1)

  const real = tracker.record({
    requestId: 'req-1',
    userId: 'alice',
    provider: 'fixture',
    model: 'fixture-model',
    inputTokens: 1180,
    outputTokens: 340,
    reasoningTokens: 90,
    cachedTokens: 200,
    source: 'provider',
  })
  assert.equal(real.recorded, true)
  const totals = tracker.totals({ userId: 'alice' })
  assert.equal(totals.requests, 1, 'the retry did not add a second request')
  assert.equal(totals.estimatedRequests, 0)
  assert.equal(totals.inputTokens, 1180)
  assert.equal(totals.outputTokens, 340)
  assert.equal(totals.reasoningTokens, 90)
  assert.equal(totals.cachedTokens, 200)
  assert.equal(totals.cacheReadTokens, 200)
  // v3.2 — التفكير جزء من output وليس بنداً إضافياً، والكاش جزء من الـprompt:
  // total = input(1180) + cacheRead(200) + output(340). لا جمع مزدوج.
  assert.equal(totals.totalTokens, 1180 + 200 + 340)
  assert.ok(
    totals.outputTokens >= totals.reasoningTokens,
    'reasoning is reported as a subset of output'
  )
})

test('R7: totals are separated per user and per model', () => {
  const tracker = new usageMod.TokenUsageTracker()
  tracker.record({ requestId: '1', userId: 'alice', provider: 'p', model: 'm1', inputTokens: 10, outputTokens: 5, source: 'provider' })
  tracker.record({ requestId: '2', userId: 'bob', provider: 'p', model: 'm1', inputTokens: 20, outputTokens: 7, source: 'provider' })
  tracker.record({ requestId: '3', userId: 'alice', provider: 'p', model: 'm2', inputTokens: 30, outputTokens: 9, source: 'provider' })
  assert.equal(tracker.totals({ userId: 'alice' }).inputTokens, 40)
  assert.equal(tracker.totals({ userId: 'bob' }).inputTokens, 20)
  assert.equal(tracker.totals({ model: 'm1' }).outputTokens, 12)
})

test('R7: a stated provider limit is learned and can never be exceeded again', () => {
  registry.forgetLearnedOutputLimits()
  assert.equal(
    registry.parseStatedOutputLimit('max_tokens: 4096 > 2048, which is the maximum allowed'),
    2048
  )
  assert.equal(registry.parseStatedOutputLimit('max_tokens must be less than or equal to 3000'), 3000)
  assert.equal(registry.parseStatedOutputLimit('This model supports at most 4096 completion tokens'), 4096)
  assert.equal(registry.parseStatedOutputLimit('invalid request'), null, 'no number stated, no guess')

  registry.learnOutputLimit('fixture', 'fixture-model', 2048)
  const c = declared(131072, 16384)
  assert.equal(c.maxOutputTokens, 2048)
  assert.equal(c.source, 'learned-rejection')
  const b = budgetMod.calculateOutputBudget({ capabilities: c, inputTokens: 500 })
  assert.ok(b.maxOutputTokens <= 2048)
  registry.forgetLearnedOutputLimits()
})

test('R7: in every combination the budget stays inside the model and the window', () => {
  const hardCaps = [null, 256, 512, 2048, 4096, 8192, 16384, 32768]
  const windows = [null, 1024, 4096, 32768, 131072, 1_048_576]
  const inputs = [0, 100, 1000, 5000, 50000, 200000]
  for (const hard of hardCaps) {
    for (const window of windows) {
      for (const input of inputs) {
        for (const thinking of [false, true]) {
          const c = caps({
            contextWindow: window,
            maxOutputTokens: hard,
            supportsReasoning: thinking,
            reasoningReserveRatio: 0.25,
          })
          const b = budgetMod.calculateOutputBudget({
            capabilities: c,
            inputTokens: input,
            thinkingEnabled: thinking,
          })
          if (b.maxOutputTokens === null) {
            continue
          }
          if (hard !== null) {
            assert.ok(b.maxOutputTokens <= hard, `hard ${hard} exceeded: ${b.maxOutputTokens}`)
          }
          if (window !== null) {
            assert.ok(
              b.maxOutputTokens <= Math.max(0, window - input),
              `window ${window} with input ${input} exceeded: ${b.maxOutputTokens}`
            )
            assert.ok(b.maxOutputTokens >= 1)
          }
        }
      }
    }
  }
})

test('R7: a huge input asks the caller to trim context instead of sending a doomed request', () => {
  const b = budgetMod.calculateOutputBudget({
    capabilities: caps({ contextWindow: 8192, maxOutputTokens: 16384 }),
    inputTokens: 8000,
  })
  assert.equal(b.needsContextTrim, true)
  assert.equal(b.maxOutputTokens, null)
})

test('R7: the prompt budget follows the model window and keeps essential modules', () => {
  // v3.5.0 — the floor covers the full instruction layer (~3.5k tokens) so no
  // model ever loses its skills, response directives or model facts.
  assert.equal(compose.promptBudgetForContext(32_768), 4096)
  assert.equal(compose.promptBudgetForContext(128_000), 4096)
  assert.equal(compose.promptBudgetForContext(1_048_576), 16_000)
  assert.equal(compose.promptBudgetForContext(null), compose.DEFAULT_PROMPT_BUDGET_TOKENS)

  const { report, text } = compose.composeSystemPrompt({
    budgetTokens: compose.promptBudgetForContext(32_768),
    toolNames: [],
    toolsEnabled: true,
  })
  for (const id of ['CORE_IDENTITY', 'RESPONSE_POLICY', 'SAFETY_POLICY', 'TOOL_POLICY', 'LANGUAGE_POLICY']) {
    assert.ok(report.included.includes(id), `essential module dropped: ${id}`)
  }
  assert.ok(text.includes('developed by Imantic Research'))
  assert.ok(!report.overBudget)
})

test('v3.5.0: a 128k model never loses skills, response directives or model facts to the prompt budget', () => {
  const model = { id: 'm', label: 'M', contextTokens: 128_000, maxOutputTokens: 32_000, vision: true }
  const { report, text } = compose.composeSystemPrompt({
    model,
    budgetTokens: compose.promptBudgetForContext(128_000),
    toolNames: ['web_search'],
    toolsEnabled: true,
    responseShape: 'detailed',
    responseIntent: 'technical',
    skills: 'ENABLED SKILLS: deep-research protocol',
    customInstructions: 'Keep it brief.',
  })
  for (const id of ['SKILLS', 'RESPONSE_SHAPE', 'RESPONSE_INTENT', 'MODEL_FACTS', 'VERIFY_BEFORE_SEND', 'KNOWLEDGE_BOUNDARY']) {
    assert.ok(report.included.includes(id), `${id} must survive the 128k budget (dropped: ${report.dropped.join(', ')})`)
  }
  assert.ok(text.includes('deep-research protocol'), 'enabled skills reach the model')
  assert.ok(text.includes('you can see attached images'), 'vision fact reaches the model')
})

test('R7: there is no global fixed output budget left in request building', () => {
  const engine = read('src/services/chat/store/engine.ts')
  assert.ok(!engine.includes('MAX_OUTPUT_TOKENS'), 'the global constant is gone')
  assert.ok(!engine.includes('Math.max(\n    4096'), 'the 4096 floor is gone')
  assert.ok(engine.includes('resolveModelCapabilities'))
  assert.ok(engine.includes('calculateOutputBudget'))
  assert.ok(engine.includes('applyModelOutputBudget'))
})

test('R7: streaming, recovery and stop-reason contracts are unchanged', () => {
  const adapter = read('src/engine/provider/openai.ts')
  assert.ok(adapter.includes('text/event-stream'), 'SSE streaming preserved (engine adapter)')
  assert.ok(adapter.includes('createOpenAICompatibleAdapter'), 'single OpenAI-compatible adapter')
  const sse = read('src/engine/sse.ts')
  assert.ok(sse.includes('export class SseDecoder'), 'single shared SSE decoder')
  const engine = read('src/services/chat/store/engine.ts')
  assert.ok(engine.includes('isMaxTokensRejected'), 'max_tokens recovery preserved')
  assert.ok(engine.includes('isEffortRejected'), 'reasoning recovery preserved')
  const protocol = read('src/engine/chatEngine.ts')
  assert.ok(protocol.includes("'max_tokens'"), 'truncation is reported as max_tokens, not done')
  const policies = read('src/services/policy/prompt/modules.ts')
  assert.ok(read('src/services/policy/responsePolicy.ts').includes("xml('response_policy'"), 'response policy intact')
  assert.ok(policies.includes("xml('safety_policy'"), 'safety policy intact')
})
