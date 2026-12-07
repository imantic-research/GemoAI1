#!/usr/bin/env node
import { buildAndGet } from './unit-build.mjs'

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
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const { toolFence } = await buildAndGet()
const { runWithTimeoutFence } = toolFence

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const unhandled = []
const onUnhandled = (reason) => {
  unhandled.push(String(reason instanceof Error ? reason.message : reason))
}
process.on('unhandledRejection', onUnhandled)

let passed = 0
let failed = 0
const check = (name, condition, detail = '') => {
  if (condition) {
    passed += 1
    console.log(`  PASS  ${name}`)
  } else {
    failed += 1
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

{
  console.log('T1/T6: fence timeout — honest timed_out result, late rejection race-contained')
  const abortObserved = { value: false }
  const result = await runWithTimeoutFence(
    'mock_slow_tool',
    120,
    async (signal) => {
      signal.addEventListener('abort', () => {
        abortObserved.value = true
      })
      await sleep(240)
      throw new Error('late AbortError: The operation was aborted')
    }
  )
  check('T1a fence returns timed_out', result.ok === false && result.reason === 'timed_out', JSON.stringify(result))
  check('T1b child signal really aborted (v1.2.4 contract)', abortObserved.value === true)
  check(
    'T6 timeout text contract (byte-identical v1.2.4)',
    result.summary === 'mock_slow_tool timed out' &&
      result.output.includes('Tool "mock_slow_tool" exceeded its execution budget (0s)') &&
      result.output.includes('Free the task from this path or try a lighter alternative.'),
    JSON.stringify(result)
  )
  await sleep(320)
  check('T1c late rejection never unhandled (race-inherent, locked baseline)', unhandled.length === 0, JSON.stringify(unhandled))
}

{
  console.log('T2: active failure path — rejection propagates to the caller')
  const boom = new Error('provider exploded')
  let caught = null
  try {
    await runWithTimeoutFence('mock_tool', 5000, async () => {
      throw boom
    })
  } catch (error) {
    caught = error
  }
  check('T2 active rejection observed by caller (identity preserved)', caught === boom)
}

{
  console.log('T3: active success path — result passes through untouched')
  const sentinel = { ok: true, summary: 'done', output: 'payload' }
  const result = await runWithTimeoutFence('mock_tool', 5000, async () => sentinel)
  check('T3 success result identity preserved', result === sentinel)
}

{
  console.log('T4: outer abort — child signal aborted, AbortError propagates')
  const outer = new AbortController()
  const childAborted = { value: false }
  const pending = runWithTimeoutFence(
    'mock_tool',
    10_000,
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          childAborted.value = signal.aborted
          reject(new Error('AbortError: canceled by outer session stop'))
        })
      }),
    outer.signal
  )
  await sleep(20)
  outer.abort()
  let caught = null
  try {
    await pending
  } catch (error) {
    caught = error
  }
  check('T4a child signal aborted on outer abort', childAborted.value === true)
  check('T4b abort rejection propagates to caller', caught instanceof Error && /canceled by outer session stop/.test(caught.message), String(caught))
}

process.removeListener('unhandledRejection', onUnhandled)
console.log(`\nv1.2.6 fence unit tests: ${passed} passed, ${failed} failed, unhandledRejections=${unhandled.length}`)
if (failed > 0 || unhandled.length > 0) {
  process.exit(1)
}
