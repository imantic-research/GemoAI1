#!/usr/bin/env node
// v3.9 regression gate for memory retrieval — the golden cases in
// src/services/memory/evaluation.ts run against the real store
// (retrieveRelevantMemories / retrieveAndTouch), not a stub.
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const loadModule = async (entry, externals = []) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    // A data: URL module cannot resolve bare specifiers, so anything the entry
    // needs (zustand for the memory store) must be bundled in.
    external: externals,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

// evaluation.ts only reads the store through the retriever it is handed. The two
// bundles below each carry their own store instance, so every call passes the
// retriever of the store bundle the golden cases were seeded into.
const [store, evaluation] = await Promise.all([
  loadModule('src/services/memory/store.ts'),
  loadModule('src/services/memory/evaluation.ts'),
])

// Measured on 2027-01-01 against the real store: 8 cases, 8 passed, recall 1,
// precision 1, 0 cross-session leaks. The gate tolerates one golden case
// regressing (one recall case is worth 0.2, one case of precision 0.125 —
// summarizeEvaluation rounds to two decimals, hence 0.875 and not 0.88).
// Leaks get no margin: a session-scoped or unrelated fact reaching a prompt is
// a defect at any count.
const BASELINE = { cases: 8, passed: 8, macroRecallAtK: 1, macroPrecisionAtK: 1, crossSessionLeaks: 0 }
const FLOOR = { cases: 8, passed: 7, macroRecallAtK: 0.8, macroPrecisionAtK: 0.875, maxCrossSessionLeaks: 0 }

/** Seeds one golden case exactly as it declares its past conversations, from an empty bank. */
const seed = (testCase) => {
  store.clearAllMemory()
  for (const item of testCase.seed) {
    const status = store.addMemory(
      item.content,
      item.category,
      item.sessionId === undefined ? undefined : { sessionId: item.sessionId }
    )
    assert.equal(status, 'added', `seed "${item.content}" must be stored as its own memory`)
  }
  assert.equal(
    store.useMemoryBank.getState().entries.length,
    testCase.seed.length,
    `${testCase.id} starts from exactly its own seed`
  )
}

const run = (retrieve) =>
  evaluation.GOLDEN_CASES.map((testCase) => {
    seed(testCase)
    return evaluation.evaluateRetrieval(retrieve, [testCase])[0]
  })

const report = (label, evaluations, summary) => {
  console.log(`\n[v3.9 memory retrieval eval] ${label}`)
  for (const item of evaluations) {
    console.log(
      `  ${item.ok ? 'ok  ' : 'FAIL'} ${item.caseId.padEnd(24)} recall=${item.recallAtK} precision=${item.precisionAtK}` +
        ` retrieved=${item.retrieved.length} leaked=${item.irrelevantLeaked.length}`
    )
  }
  console.log(`  summary ${JSON.stringify(summary)}`)
  console.log(`  floor   ${JSON.stringify(FLOOR)}`)
}

test('v3.9 memory retrieval: evaluateRetrieval over GOLDEN_CASES against the real retrieveRelevantMemories stays above the floor', () => {
  assert.equal(evaluation.GOLDEN_CASES.length, BASELINE.cases, 'the golden set keeps its eight cases')

  const evaluations = run((query, limit) => store.retrieveRelevantMemories(query, limit))
  const summary = evaluation.summarizeEvaluation(evaluations)
  report('retrieveRelevantMemories', evaluations, summary)

  assert.equal(summary.cases, FLOOR.cases)
  assert.ok(summary.passed >= FLOOR.passed, `passed ${summary.passed} is at or above ${FLOOR.passed}`)
  assert.ok(summary.macroRecallAtK >= FLOOR.macroRecallAtK, `macroRecallAtK ${summary.macroRecallAtK} is at or above ${FLOOR.macroRecallAtK}`)
  assert.ok(summary.macroPrecisionAtK >= FLOOR.macroPrecisionAtK, `macroPrecisionAtK ${summary.macroPrecisionAtK} is at or above ${FLOOR.macroPrecisionAtK}`)
  assert.ok(summary.crossSessionLeaks <= FLOOR.maxCrossSessionLeaks, `crossSessionLeaks ${summary.crossSessionLeaks} is at or below ${FLOOR.maxCrossSessionLeaks}`)
})

test('v3.9 memory retrieval: each golden case is evaluated on its own seed and the verdicts match the case intent', () => {
  const byId = new Map(
    run((query, limit) => store.retrieveRelevantMemories(query, limit)).map((item) => [item.caseId, item])
  )
  for (const testCase of evaluation.GOLDEN_CASES) {
    const item = byId.get(testCase.id)
    assert.ok(item, `${testCase.id} was evaluated`)
    for (const expected of testCase.expectedContents) {
      assert.ok(
        item.relevantRetrieved.some((content) => content.includes(expected.slice(0, 25))),
        `${testCase.id} recalls "${expected}"`
      )
    }
    for (const forbidden of testCase.mustNotRetrieve ?? []) {
      assert.equal(
        item.irrelevantLeaked.some((content) => content.includes(forbidden.slice(0, 15))),
        false,
        `${testCase.id} does not leak "${forbidden}"`
      )
    }
  }
})

test('v3.9 memory retrieval: retrieveAndTouch picks the same memories and records the use', () => {
  const evaluations = run((query, limit) => store.retrieveAndTouch(query, limit))
  const summary = evaluation.summarizeEvaluation(evaluations)
  report('retrieveAndTouch', evaluations, summary)

  assert.ok(summary.passed >= FLOOR.passed, `passed ${summary.passed} is at or above ${FLOOR.passed}`)
  assert.ok(summary.macroRecallAtK >= FLOOR.macroRecallAtK)
  assert.ok(summary.macroPrecisionAtK >= FLOOR.macroPrecisionAtK)
  assert.ok(summary.crossSessionLeaks <= FLOOR.maxCrossSessionLeaks)

  // The touch is the chat path: same picks, and the picked entries count the use.
  const [testCase] = evaluation.GOLDEN_CASES
  seed(testCase)
  const picked = store.retrieveAndTouch(testCase.query, 8)
  const touched = store.useMemoryBank.getState().entries.filter((entry) => picked.some((pick) => pick.id === entry.id))
  assert.ok(picked.length > 0, `${testCase.id} recalls something to touch`)
  assert.equal(touched.length, picked.length)
  for (const entry of touched) {
    assert.equal(entry.useCount, 1, 'the use is counted once')
    assert.ok(entry.lastUsedAt >= entry.createdAt, 'the use stamps lastUsedAt')
  }
  const untouched = store.useMemoryBank.getState().entries.filter((entry) => !picked.some((pick) => pick.id === entry.id))
  for (const entry of untouched) {
    assert.equal(entry.useCount, 0, 'memories that were not recalled keep their counter')
  }

  seed(testCase)
  const again = store.retrieveRelevantMemories(testCase.query, 8).map((entry) => entry.content)
  // Ids are generated per seeding, so the picks are compared by what they say.
  assert.deepEqual(
    picked.map((entry) => entry.content),
    again,
    'a fresh bank picks the same memories, so the touch does not change the verdict'
  )
})

test('v3.9 memory retrieval: the pure metric behind the gate (computePrecisionRecall)', () => {
  const { computePrecisionRecall } = evaluation
  assert.deepEqual(computePrecisionRecall([], []), { recallAtK: 1, precisionAtK: 1 }, 'nothing expected, nothing retrieved')
  assert.deepEqual(computePrecisionRecall(['I work in Berlin timezone'], []), { recallAtK: 1, precisionAtK: 0 }, 'nothing expected but something retrieved is a precision miss')
  assert.deepEqual(
    computePrecisionRecall(['My production database is PostgreSQL 16 on AWS RDS'], ['PostgreSQL 16 on AWS RDS']),
    { recallAtK: 1, precisionAtK: 1 }
  )
  assert.deepEqual(
    computePrecisionRecall(['Our backend API pagination limit is 100 items', 'vinyl records'], ['pagination limit is 100']),
    { recallAtK: 1, precisionAtK: 0.5 },
    'an unrelated memory lowers precision, not recall'
  )
  assert.deepEqual(
    computePrecisionRecall(['I collect vinyl records as a weekend hobby'], ['pagination limit is 100', 'AWS ECS Fargate']),
    { recallAtK: 0, precisionAtK: 0 }
  )
  const empty = evaluation.summarizeEvaluation([])
  assert.deepEqual(empty, { cases: 0, passed: 0, macroRecallAtK: 1, macroPrecisionAtK: 0, crossSessionLeaks: 0 }, 'an empty run never passes the gate by accident')
})
