#!/usr/bin/env node
/**
 * v1.57.0 — streamPhases 纯函数层单元测试（تفكيك stream.ts مرحلة أولى）：
 *   1. deriveStepBudget：与 stream.ts 原 computeStepBudget 权重逐条一致（16–128 夹取）
 *   2. evaluateWatchdogTick：四类决策（idle / flush / annotate / hard-stall）与阈值边界
 *   3. annotateStalledStages：只改 active 行、detail 前缀保留、无变化返回 null
 *
 * 运行：node scripts/test-v157-stream-phases.mjs
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadUnit } from '../tests/unit-build.mjs'

const phases = await loadUnit('src/services/chat/store/streamPhases')

const baseQuestion = { content: 'hello', files: [] }

test('deriveStepBudget: disabled setting → fixed 32', () => {
  assert.equal(
    phases.deriveStepBudget({ settings: { dynamicStepBudget: false }, question: { content: 'x'.repeat(9999), files: [1, 2] }, agentEffort: 'high' }),
    32
  )
})

test('deriveStepBudget: weights match the original computeStepBudget exactly', () => {
  const derive = (content, files, effort) =>
    phases.deriveStepBudget({ settings: { dynamicStepBudget: true }, question: { content, files }, agentEffort: effort })
  // base
  assert.equal(derive('hi', [], undefined), 32)
  // length > 500 → +12
  assert.equal(derive('x'.repeat(501), [], undefined), 44)
  // length > 1500 → +12 +16
  assert.equal(derive('x'.repeat(1501), [], undefined), 60)
  // files → +12
  assert.equal(derive('x'.repeat(501), [1, 2], undefined), 56)
  // effort high → +24 (with length and files)
  assert.equal(derive('x'.repeat(1501), [1], 'high'), 96)
  // effort low → −12, clamped at 16
  assert.equal(derive('x'.repeat(501), [], 'low'), 32)
  assert.equal(derive('hi', [], 'low'), 20)
  // clamp ceiling 128
  assert.equal(derive('x'.repeat(9999), [1, 2, 3], 'high'), 96)
})

test('watchdog: idle while quiet under the annotation threshold', () => {
  assert.deepEqual(
    phases.evaluateWatchdogTick({ aborted: false, pendingFrame: false, quietMs: 11_999, activeStages: [] }),
    { action: 'idle' }
  )
})

test('watchdog: pending frame always wins (rAF starvation flush)', () => {
  assert.deepEqual(
    phases.evaluateWatchdogTick({ aborted: false, pendingFrame: true, quietMs: 0, activeStages: [] }),
    { action: 'flush' }
  )
})

test('watchdog: annotate active stages with honest seconds (no fake progress)', () => {
  const decision = phases.evaluateWatchdogTick({
    aborted: false,
    pendingFrame: false,
    quietMs: 27_000,
    activeStages: [{ id: 's1', stage: 'tool_execution', status: 'active', detail: 'preview_run · 2s' }],
  })
  assert.equal(decision.action, 'annotate')
  assert.equal(decision.seconds, 27)
  assert.deepEqual(decision.stages, [{ id: 's1', detail: 'preview_run · waiting 27s' }])
})

test('watchdog: hard-stall only after 90s of total silence with NO active stage', () => {
  const withStage = phases.evaluateWatchdogTick({ aborted: false, pendingFrame: false, quietMs: 91_000, activeStages: [{ id: 's', stage: 'x', status: 'active' }] })
  assert.equal(withStage.action, 'annotate')
  const noStage = phases.evaluateWatchdogTick({ aborted: false, pendingFrame: false, quietMs: 91_000, activeStages: [] })
  assert.deepEqual(noStage, { action: 'hard-stall', seconds: 91 })
  // 89s with no stage → still idle (below the hard limit)
  assert.deepEqual(
    phases.evaluateWatchdogTick({ aborted: false, pendingFrame: false, quietMs: 89_000, activeStages: [] }),
    { action: 'idle' }
  )
})

test('watchdog: aborted turn never acts', () => {
  assert.deepEqual(
    phases.evaluateWatchdogTick({ aborted: true, pendingFrame: true, quietMs: 999_999, activeStages: [] }),
    { action: 'idle' }
  )
})

test('annotateStalledStages: patches only active rows and keeps the label prefix', () => {
  const blocks = [
    { id: 'a', stage: 'tool_execution', status: 'active', detail: 'python_run · 2s' },
    { id: 'b', stage: 'observation', status: 'done', detail: 'old' },
  ]
  const decision = { action: 'annotate', seconds: 14, stages: [{ id: 'a', detail: 'python_run · waiting 14s' }] }
  const next = phases.annotateStalledStages(blocks, decision)
  assert.equal(next[0].detail, 'python_run · waiting 14s')
  assert.equal(next[1].detail, 'old')
})

test('annotateStalledStages: null when nothing matched (no wasted flush)', () => {
  const decision = { action: 'annotate', seconds: 14, stages: [{ id: 'ghost', detail: 'x' }] }
  assert.equal(phases.annotateStalledStages([{ id: 'a', stage: 'x', status: 'active' }], decision), null)
})

console.log('streamPhases: all assertions wired into node:test')
