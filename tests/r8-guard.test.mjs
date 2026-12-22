#!/usr/bin/env node
/**
 * R8 — the send-path guard and the politeness boundary.
 *
 * The guard tests use the real ConcurrentUsageManager and the real reservation
 * map. The politeness tests use fixtures: one normal sentence, one complaint
 * that must pass, one insult, and the fourth attempt inside the window.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const guard = await loadUnit('src/services/tokens/requestGuard')
const politeness = await loadUnit('src/services/policy/politeness')

test('R8 guard: a turn reserves once, and a retry reuses the same reservation', () => {
  guard.resetRequestGuard()
  const first = guard.beginTurn({ sessionId: 's1', userId: 'u1', text: 'hello world' })
  assert.equal(first.ok, true)
  assert.equal(first.reused, false)
  const retry = guard.beginTurn({ sessionId: 's1', userId: 'u1', text: 'hello world' })
  assert.equal(retry.ok, true)
  assert.equal(retry.reused, true)
  assert.equal(retry.requestId, first.requestId)
  assert.equal(guard.userTurnUsage('u1').inFlight, 1)
})

test('R8 guard: settlement counts the request once, release adds no usage', () => {
  guard.resetRequestGuard()
  guard.beginTurn({ sessionId: 's2', userId: 'u2', text: 'x'.repeat(400) })
  assert.equal(guard.settleTurn('s2', 100), true)
  assert.equal(guard.settleTurn('s2', 100), false)
  assert.equal(guard.userTurnUsage('u2').tokens, 100)
  assert.equal(guard.userTurnUsage('u2').requests, 1)

  guard.beginTurn({ sessionId: 's3', userId: 'u2', text: 'cancelled turn' })
  assert.equal(guard.releaseTurn('s3'), true)
  assert.equal(guard.userTurnUsage('u2').tokens, 100)
  assert.equal(guard.userTurnUsage('u2').inFlight, 0)
})

test('R8 guard: two users never share a ledger', () => {
  guard.resetRequestGuard()
  guard.beginTurn({ sessionId: 'a', userId: 'alice', text: 'one' })
  guard.beginTurn({ sessionId: 'b', userId: 'bob', text: 'two' })
  guard.settleTurn('a', 500)
  assert.equal(guard.userTurnUsage('alice').tokens, 500)
  assert.equal(guard.userTurnUsage('bob').tokens, 0)
})

test('R8 guard: the per-user in-flight limit refuses the fifth session', () => {
  guard.resetRequestGuard()
  for (let i = 0; i < 4; i += 1) {
    assert.equal(guard.beginTurn({ sessionId: `p${i}`, userId: 'heavy', text: 'q' }).ok, true)
  }
  const refused = guard.beginTurn({ sessionId: 'p4', userId: 'heavy', text: 'q' })
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, 'per-user-concurrency-limit')
  assert.equal(guard.hasActiveTurn('p4'), false)
})

test('R8 guard: a quota is honoured only when the caller states one', () => {
  guard.resetRequestGuard()
  const ok = guard.beginTurn({ sessionId: 'q1', userId: 'quota', text: 'x'.repeat(400), quotaLimit: 1000 })
  assert.equal(ok.ok, true)
  assert.equal(ok.estimatedTokens, 100)
  guard.settleTurn('q1', 950)
  // 50 tokens left, the next turn needs 100: refused.
  const refused = guard.beginTurn({ sessionId: 'q2', userId: 'quota', text: 'x'.repeat(400), quotaLimit: 1000 })
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, 'quota-exceeded')
  const unlimited = guard.beginTurn({ sessionId: 'q3', userId: 'quota', text: 'x'.repeat(400) })
  assert.equal(unlimited.ok, true)
})

test('R8 politeness: ordinary questions and complaints pass through', () => {
  politeness.resetPoliteness()
  for (const text of [
    'how do I center a div?',
    'this answer is wrong, try again',
    'what you wrote is not what I asked',
    'عندي كلب صغير، كيف أدربه؟',
    'الجواب غلط، أعد الشرح',
    'you did not understand my question',
  ]) {
    assert.equal(politeness.detectInsult(text), false, text)
    assert.equal(politeness.evaluatePoliteness('u', text, 1_000).action, 'allow', text)
  }
})

test('R8 politeness: an insult is caught in Arabic, Darija and English', () => {
  for (const text of [
    'انت غبي',
    'أنتِ حمارة',
    'يا فاشل انت',
    'راك معفن',
    'you are stupid',
    'shut up',
    'fuck you',
    'طز فيك',
  ]) {
    assert.equal(politeness.detectInsult(text), true, text)
  }
})

test('R8 politeness: three strikes then a five-minute pause, then reset', () => {
  politeness.resetPoliteness()
  const now = 1_000_000
  const one = politeness.evaluatePoliteness('rude', 'انت غبي', now)
  assert.equal(one.action, 'warn')
  assert.equal(one.strikes, 1)
  const two = politeness.evaluatePoliteness('rude', 'you are stupid', now + 1000)
  assert.equal(two.action, 'warn')
  assert.equal(two.strikes, 2)
  const three = politeness.evaluatePoliteness('rude', 'shut up', now + 2000)
  assert.equal(three.action, 'cooldown')
  assert.equal(three.until, now + 2000 + politeness.INSULT_COOLDOWN_MS)

  const during = politeness.evaluatePoliteness('rude', 'how do I sort a list?', now + 3000)
  assert.equal(during.action, 'cooldown')
  assert.equal(politeness.politenessStatus('rude', now + 3000).blocked, true)

  const after = politeness.evaluatePoliteness(
    'rude',
    'how do I sort a list?',
    now + 2000 + politeness.INSULT_COOLDOWN_MS + 1
  )
  assert.equal(after.action, 'allow')

  politeness.resetPoliteness('rude')
  assert.equal(politeness.politenessStatus('rude', now).strikes, 0)
})

test('R8 politeness: another user is not affected by someone else pause', () => {
  politeness.resetPoliteness()
  const now = 5_000_000
  politeness.evaluatePoliteness('a', 'انت غبي', now)
  politeness.evaluatePoliteness('a', 'انت غبي', now + 1)
  politeness.evaluatePoliteness('a', 'انت غبي', now + 2)
  assert.equal(politeness.evaluatePoliteness('a', 'hello', now + 3).action, 'cooldown')
  assert.equal(politeness.evaluatePoliteness('b', 'hello', now + 3).action, 'allow')
  assert.equal(politeness.INSULT_COOLDOWN_MS, 5 * 60_000)
})
