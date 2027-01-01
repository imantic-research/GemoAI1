#!/usr/bin/env node
// v3.9 contract tests — rolling auto-compaction (الضغط الترميمي المتدحرج).
//
// Owner review («الضغط التلقائي للسياق يستهلك توليدة كاملة بلا داعٍ أحيانًا»):
// the summary cache was keyed by the last omitted round, so every new omitted
// round threw the paid-for summary away and re-summarised ALL omitted rounds
// (up to 40 rounds per request). These tests pin the replacement:
//   1. a stored handover is reused instantly for the rounds it covers;
//   2. growth asks the model only for an incremental update (note + new turns);
//   3. the live request never waits and still gets the note plus a local tail;
//   4. the record survives a reload and is invalidated honestly when the
//      covered rounds are no longer a prefix of the omitted set.
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

// A localStorage shim so the coverage records can be checked across "reloads".
const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key),
  clear: () => store.clear(),
}

const unit = await import('../scripts/unit-build.mjs')
const { autoCompact: ac } = await unit.buildAndGet()

const makeRound = (n) => [
  { id: `u${n}`, role: 'user', content: `سؤال رقم ${n} عن موضوع ${n} بتفصيل معقول`, files: [], createdAt: n },
  {
    id: `a${n}`,
    role: 'assistant',
    createdAt: n + 1,
    status: 'done',
    blocks: [{ type: 'text', text: `جواب ${n}: ` + 'نتيجة مفيدة. '.repeat(30) }],
  },
]
const rounds = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => makeRound(from + index))
const ctx = { id: 'p', baseUrl: 'http://x', kind: 'openai', apiKey: 'k' }
const settle = () => new Promise((resolveSleep) => setTimeout(resolveSleep, 0))

/** Records every request the caller sees and answers with a tagged summary. */
const recorder = () => {
  const requests = []
  const call = async (_context, request) => {
    requests.push(request)
    await settle()
    return `handover#${requests.length}: الهدف والقرارات والحالة ${'مفصل '.repeat(12)}`
  }
  return { requests, call }
}

test('v3.9 rolling compact: a stored handover is reused instantly, with no second request', async () => {
  ac.clearAutoCompactSummaries()
  const { requests, call } = recorder()
  const firstLive = await ac.ensureAutoCompactSummary('roll-1', rounds(1, 3), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.equal(firstLive, null, 'the live path never waits for the first generation')
  assert.equal(requests.length, 1, 'one first summary is generated in the background')
  await settle()
  await settle()
  const record = ac.autoCompactRecordFor('roll-1')
  assert.deepEqual(record.coveredIds, ['u1', 'u2', 'u3'])
  assert.ok(record.summary.startsWith('handover#1'))

  const again = await ac.ensureAutoCompactSummary('roll-1', rounds(1, 3), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.equal(again, record.summary, 'the same omitted set is served from the record')
  assert.equal(requests.length, 1, 'no request for an unchanged set')
})

test('v3.9 rolling compact: growth asks only for an incremental update and the live path gets the note plus the tail', async () => {
  ac.clearAutoCompactSummaries()
  const { requests, call } = recorder()
  await ac.ensureAutoCompactSummary('roll-2', rounds(1, 3), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  await settle()
  await settle()
  const note = ac.autoCompactRecordFor('roll-2').summary

  const live = await ac.ensureAutoCompactSummary('roll-2', rounds(1, 4), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.ok(live.startsWith(note), 'the stored note is used immediately')
  assert.ok(live.includes('سؤال رقم 4'), 'the newly omitted round is digested locally until the update lands')
  assert.ok(live.includes('local digest'))

  await settle()
  await settle()
  await settle()
  assert.equal(requests.length, 2, 'exactly one incremental request')
  const update = requests[1].messages
  assert.equal(update[0].role, 'system')
  assert.match(update[0].content, /maintain the handover note/)
  assert.match(update[1].content, /CURRENT handover note:/)
  assert.ok(update[1].content.includes(note), 'the update builds on the stored note')
  assert.ok(update[1].content.includes('سؤال رقم 4'), 'the new turn is included')
  for (const old of ['سؤال رقم 1', 'سؤال رقم 2', 'سؤال رقم 3']) {
    assert.equal(update[1].content.includes(old), false, `${old} is not re-sent — no full re-summary`)
  }
  assert.equal(requests[1].max_tokens, ac.AUTO_COMPACT_MAX_TOKENS)
  assert.equal(requests[1].model, 'm')
  assert.ok(requests[1].messages[1].content.length < 1200, `incremental request stays small (${requests[1].messages[1].content.length} chars)`)
  const firstRequestChars = requests[0].messages[1].content.length
  assert.ok(requests[1].messages[1].content.length < firstRequestChars, 'the update is smaller than the first summary request')

  assert.deepEqual(ac.autoCompactRecordFor('roll-2').coveredIds, ['u1', 'u2', 'u3', 'u4'], 'the record now covers the new round')
  const settled = await ac.ensureAutoCompactSummary('roll-2', rounds(1, 4), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.equal(settled, ac.autoCompactRecordFor('roll-2').summary, 'the next turn reads the updated note')
  assert.equal(requests.length, 2, 'no further request')
})

test('v3.9 rolling compact: the record survives a reload and follows the planner honestly', async () => {
  ac.clearAutoCompactSummaries()
  const { requests, call } = recorder()
  await ac.ensureAutoCompactSummary('roll-3', rounds(1, 3), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  await settle()
  await settle()
  const before = ac.autoCompactRecordFor('roll-3').summary

  // A fresh module instance reads the persisted records (what a reload does).
  const reloaded = await import(`file://${unit.outDir}/services/chat/autoCompact.js?instance=2`)
  assert.equal(reloaded.autoCompactRecordFor('roll-3').summary, before, 'the handover is still there after a reload')
  const afterReload = await reloaded.ensureAutoCompactSummary('roll-3', rounds(1, 3), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.equal(afterReload, before)
  assert.equal(requests.length, 1, 'a reload costs no request')

  // The planner starts omitting the opening round too (it sits before every
  // covered round): the stored note is kept and only that round is folded in.
  const shifted = [makeRound(0), ...rounds(1, 3)]
  const live = await ac.ensureAutoCompactSummary('roll-3', shifted, call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.ok(live.startsWith(before), 'the stored note is still reused')
  assert.ok(live.includes('سؤال رقم 0'), 'the newly omitted opening round is digested locally for this turn')
  await settle()
  await settle()
  assert.equal(requests.length, 2)
  assert.match(requests[1].messages[0].content, /maintain the handover note/, 'an incremental update, not a full re-summary')
  assert.equal(requests[1].messages[1].content.includes('سؤال رقم 1'), false)
  assert.deepEqual(ac.autoCompactRecordFor('roll-3').coveredIds, ['u0', 'u1', 'u2', 'u3'], 'coverage follows the omitted order')

  // A round the planner keeps again simply leaves the coverage; nothing is re-summarised.
  const keptAgain = rounds(0, 3).slice(1)
  const liveKept = await ac.ensureAutoCompactSummary('roll-3', keptAgain, call, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.equal(liveKept, ac.autoCompactRecordFor('roll-3').summary)
  assert.equal(requests.length, 2, 'no request when only the kept set changed')
})

test('v3.9 rolling compact: bounds and failures keep the previous record intact', async () => {
  ac.clearAutoCompactSummaries()
  const { requests, call } = recorder()
  // More new rounds than one request may carry: one bounded first summary over the last 40.
  await ac.ensureAutoCompactSummary('roll-4', rounds(1, 45), call, ctx, 'm', undefined, { maxWaitMs: 0 })
  await settle()
  await settle()
  assert.equal(requests.length, 1)
  assert.deepEqual(ac.autoCompactRecordFor('roll-4').coveredIds, Array.from({ length: 40 }, (_, index) => `u${index + 6}`), 'covers exactly the 40 summarized rounds')
  assert.equal(requests[0].messages[1].content.includes('سؤال رقم 5'), false, 'older rounds beyond the bound are not sent')

  // A failing incremental update never damages the stored note.
  const failing = async () => {
    throw new Error('provider down')
  }
  const live = await ac.ensureAutoCompactSummary('roll-4', rounds(1, 46), failing, ctx, 'm', undefined, { maxWaitMs: 0 })
  assert.ok(live.startsWith(ac.autoCompactRecordFor('roll-4').summary), 'the note is still served')
  await settle()
  await settle()
  assert.deepEqual(ac.autoCompactRecordFor('roll-4').coveredIds, Array.from({ length: 40 }, (_, index) => `u${index + 6}`), 'the record is unchanged after a failure')

  // Rounds without usable text never trigger a request.
  ac.clearAutoCompactSummaries('roll-5')
  let emptyCalls = 0
  const empty = await ac.ensureAutoCompactSummary(
    'roll-5',
    [[{ id: 'e1', role: 'user', content: '', files: [], createdAt: 1 }, makeRound(1)[1]]],
    async () => {
      emptyCalls += 1
      return 'x'
    },
    ctx,
    'm'
  )
  assert.equal(empty, null)
  assert.equal(emptyCalls, 0)
})
