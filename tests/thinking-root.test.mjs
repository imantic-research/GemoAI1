#!/usr/bin/env node
/**
 * Thinking-off root contract.
 *
 * The old defect: with Thinking switched off, a provider that still reasoned
 * produced only hidden reasoning blocks. The retry scaffolding (`process_stage`)
 * counted as "renderable content", so the second empty attempt settled as
 * `done` and the UI said "Completed" with no answer and no error.
 *
 * These tests pin the root fixes:
 *  - scaffolding is not answer content;
 *  - streamed reasoning is never hidden (client, view, or Worker edge);
 *  - one reasoning plan owns effort + budget reserve for the turn;
 *  - Gemo's maker/team knowledge is in the static prompt and the lean prompt.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { buildAndGet } = await import('../scripts/unit-build.mjs')
const { reply, view, reasoning, prompt, promptModules } = await buildAndGet()

const user = { id: 'u1', role: 'user', content: 'hi', files: [], createdAt: 0 }
const baseReply = (over = {}) => ({
  id: 'a1',
  role: 'assistant',
  createdAt: 1,
  model: null,
  thinking: false,
  status: 'done',
  blocks: [],
  ...over,
})

test('thinking-off root: process stages and thinking do not count as answer content', () => {
  const stageOnly = baseReply({
    blocks: [{ type: 'process_stage', id: 's1', stage: 'error_recovery', status: 'done', round: 1 }],
  })
  assert.equal(reply.hasRenderableContent(stageOnly), false, 'retry scaffolding is not an answer')
  const thinkingOnly = baseReply({
    blocks: [{ type: 'thinking', thinking: 'reasoning only', signature: '' }],
  })
  assert.equal(reply.hasRenderableContent(thinkingOnly), false, 'hidden reasoning alone is not an answer')
  const withText = baseReply({ blocks: [{ type: 'text', text: 'Real answer', citations: [] }] })
  assert.equal(reply.hasRenderableContent(withText), true)
  const withTool = baseReply({
    blocks: [{ type: 'tool_step', id: 't1', tool: 'web_search', status: 'done', input: {}, createdAt: 1 }],
  })
  assert.equal(reply.hasRenderableContent(withTool), true, 'a visible tool card is real work')
})

test('thinking-off root: provider reasoning stays visible even when the switch was off', () => {
  const message = baseReply({
    thinking: false,
    blocks: [
      { type: 'thinking', thinking: 'provider reasoned anyway', signature: '' },
      { type: 'text', text: 'Answer', citations: [] },
    ],
  })
  const built = view.buildReplyView(message, false)
  assert.ok(
    built.steps.some((step) => step.type === 'thinking'),
    'thinking must not be hidden from the view when reply.thinking is false',
  )
  const viewSrc = read('src/services/chat/view.ts')
  assert.equal(viewSrc.includes('reply.thinking === false'), false, 'view-side thinking hide is removed')
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamSrc.includes('if (!ctx.requestThinking)'), false, 'stream-side reasoning skip is removed')
  assert.equal(streamSrc.includes('sendReasoningOff'), false, 'the duplicated reasoning flag is gone')
  const workerChat = read('worker/src/chat.ts')
  assert.equal(workerChat.includes('isReasoningOnlyFrame'), false, 'edge reasoning filter is removed')
  assert.equal(workerChat.includes('dropReasoning'), false, 'edge drop flag is removed')
  assert.equal(workerChat.includes('x-gemo-reasoning'), false, 'orphaned edge header is removed')
  assert.equal(read('worker/src/cors.ts').includes('X-Gemo-Reasoning'), false, 'orphaned CORS header is removed')
})

test('thinking-off root: empty answers after the retry surface the real error', () => {
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamSrc.includes('errorEmptyResponse'), 'the empty-answer error is still reachable')
  assert.equal(
    streamSrc.includes("block.type === 'process_stage' ||\n                  block.type === 'research_progress'"),
    false,
    'retry must not preserve the scaffolding that made the empty turn look complete',
  )
})

test('reasoning plan: one source for effort and budget reserve', () => {
  const model = { id: 'gemo-2.7', outputModalities: ['text'] }
  const off = reasoning.planReasoning({
    requested: false,
    providerId: 'gemo-cloud',
    model,
    effort: 'high',
  })
  assert.equal(off.effort, undefined, 'Thinking off never sends an effort')
  assert.equal(off.budgetReserve, false, 'Thinking off reserves no reasoning budget')

  const on = reasoning.planReasoning({
    requested: true,
    providerId: 'gemo-cloud',
    model,
    effort: 'high',
  })
  assert.equal(on.effort, 'high')
  assert.equal(on.budgetReserve, true)

  const auto = reasoning.planReasoning({ requested: true, providerId: 'gemo-cloud', model })
  assert.equal(auto.effort, undefined, 'Auto sends no effort field')
  assert.equal(auto.budgetReserve, true, 'Auto on a reasoning model still reserves reasoning tokens')

  const clamped = reasoning.planReasoning({
    requested: true,
    providerId: 'gemo-cloud',
    model,
    effort: 'medium',
  })
  assert.equal(clamped.effort, undefined, 'an effort the model does not accept is never sent')
  assert.equal(clamped.budgetReserve, true)

  const unsupported = reasoning.planReasoning({
    requested: true,
    providerId: 'p',
    model: { id: 'claude-3-opus', outputModalities: ['text'] },
    effort: 'high',
  })
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.effort, undefined)
  assert.equal(unsupported.budgetReserve, false)
})

test('team knowledge: Gemo knows M.r K, Amen and Yessir and says so in full and lean builds', () => {
  const src = read('src/services/policy/prompt/modules.ts')
  for (const marker of ['M.r K', 'Mr.k', 'Amen and Yessir', 'PROJECT_KNOWLEDGE']) {
    assert.ok(src.includes(marker), `team/knowledge marker missing: ${marker}`)
  }
  assert.ok(src.length <= 22000, `modules regrew: ${src.length} (cap 22000)`)
  assert.ok(promptModules.PROJECT_KNOWLEDGE.includes('Imantic Research'))
  assert.ok(promptModules.CORE_IDENTITY.includes('Amen and Yessir'))

  const full = prompt.composeSystemPrompt({ responseShape: 'detailed', toolsEnabled: true })
  assert.ok(full.report.included.includes('PROJECT_KNOWLEDGE'), 'PROJECT_KNOWLEDGE is composed in the full build')
  assert.ok(!full.report.overBudget, `full prompt over budget: ${full.report.tokens}/${full.report.budgetTokens}`)
  const lean = prompt.composeSystemPrompt({ lean: true })
  assert.ok(lean.report.included.includes('PROJECT_KNOWLEDGE'), 'PROJECT_KNOWLEDGE survives the lean build')
})

test('thinking-off root: hidden helper calls send the off wire too', () => {
  const engineSrc = read('src/services/chat/store/engine.ts')
  assert.ok(engineSrc.includes('offReasoningWire(context, model)'), 'title helper honors Off')
  assert.ok(
    engineSrc.includes('offReasoningWire(providerContextForVision, model)'),
    'auto-compact summary honors Off'
  )
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.ok(
    streamSrc.includes('offReasoningWire(ctx.providerContext, ctx.requestModel)'),
    'background compact prefetch honors Off'
  )
  assert.ok(
    read('src/services/memory/extract.ts').includes('offReasoningWire(context, model)'),
    'memory extraction honors Off'
  )
  assert.ok(
    read('src/services/tools/research.ts').includes('offReasoningWire(context, model)'),
    'research helper turns honor Off'
  )
  const openai = read('src/services/api/openai.ts')
  assert.ok(openai.includes('...reasoningFields'), 'completeText spreads the reasoning wire')
})

test('thinking-off root: a rejected reasoning field never silently turns thinking on', () => {
  const stream = read('src/services/chat/store/stream/index.ts')
  assert.ok(stream.includes('isEffortRejected(error, {'), 'retry is scoped to the fields sent')
  assert.ok(stream.includes('effort: ctx.sentReasoningEffort'), 'the sent effort is passed')
  const caps = read('src/services/reasoning/capabilities.ts')
  assert.equal(caps.includes("offStrategy = 'omit'"), false, 'no silent omission fallback')
  assert.ok(caps.includes("offStrategy = 'none-effort'"), 'DeepSeek falls back to the second off switch')
  const adapters = read('src/services/reasoning/adapters.ts')
  assert.equal(adapters.includes("wire: { thinking: { type: 'disabled' } }"), false, 'off wire follows capabilities')
})

test('legacy cleanup: dead chat helpers and ReadingBars are gone from the roots', () => {
  for (const dead of [
    'src/services/chat/clarify.ts',
    'src/services/chat/reflect.ts',
    'src/components/messages/ReadingBars.tsx',
    'src/components/messages/ReadingBars.module.css',
  ]) {
    assert.equal(existsSync(resolve(root, dead)), false, `dead file still present: ${dead}`)
  }
  const i18n = read('src/i18n/en.ts')
  for (const deadKey of ['thinkingSwitch', 'thinkingOnTooltip', 'thinkingOffTooltip', 'deactivatedThinkTooltip']) {
    assert.equal(i18n.includes(deadKey), false, `unused DeepThink key still present: ${deadKey}`)
  }
})
