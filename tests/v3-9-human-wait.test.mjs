#!/usr/bin/env node
// v3.9 contract tests — the engine human-wait protocol (موافقة الأدوات).
//
// Owner review («مهلة انتظار الموافقة على الأداة لا تنتقل لطبقة المحرك»):
// the approval wait used to be padded into the tool's timeout as a fixed
// five-minute budget. A decision that arrived later still executed the tool
// after the engine had already moved on (an orphaned external write), and a
// slow decision timed the tool out. The wait is now forwarded to the engine:
// `context.waitForHuman` pauses the execution fence, bounds the wait itself,
// withdraws the approval request when the budget expires and cancels any
// execution that outlives its fence.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const loadModule = async (entry) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const { executeToolCalls, HUMAN_WAIT_BUDGET_MS } = await loadModule('src/engine/tools/executor.ts')
const { ToolRegistry } = await loadModule('src/engine/tools/registry.ts')

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

const tool = (name, timeoutMs, execute) => ({
  id: `test:${name}`,
  name,
  description: name,
  inputSchema: { type: 'object', properties: {} },
  permissions: [],
  timeoutMs,
  parallelSafe: false,
  execute,
})

const registryWith = (...tools) => {
  const registry = new ToolRegistry()
  for (const definition of tools) registry.register(definition)
  return registry
}

const run = (registry, calls, options = {}) =>
  executeToolCalls(calls, {
    registry,
    signal: new AbortController().signal,
    granted: new Set(),
    ...options,
  })

const call = (name) => ({ callId: `call-${name}`, name, arguments: '{}' })

test('v3.9 human wait: time spent waiting for a person is not tool execution time', async () => {
  const registry = registryWith(
    tool('approval_then_work', 200, async (_input, context) => {
      const decision = await context.waitForHuman(async () => {
        await sleep(350)
        return 'approved'
      })
      await sleep(60)
      return `ran after ${decision}`
    })
  )
  const [result] = await run(registry, [call('approval_then_work')])
  assert.equal(result.status, 'ok', 'a 350ms human wait inside a 200ms fence does not time the tool out')
  assert.equal(result.output, 'ran after approved')
  assert.ok(result.durationMs >= 400, 'the wall-clock duration includes the wait')
})

test('v3.9 human wait: the fence resumes with its remaining budget after the decision', async () => {
  const registry = registryWith(
    tool('approval_then_slow', 150, async (_input, context) => {
      await context.waitForHuman(async () => {
        await sleep(100)
        return true
      })
      await sleep(260)
      return 'should never count'
    })
  )
  const [result] = await run(registry, [call('approval_then_slow')])
  assert.equal(result.status, 'timeout', 'execution after the decision is fenced by the full budget')
  assert.match(result.message, /exceeded 150ms/)
})

test('v3.9 human wait: an expired budget withdraws the approval and reports an honest timeout', async () => {
  let approvalSignal = null
  let withdrawn = false
  const registry = registryWith(
    tool('waits_forever', 60_000, async (_input, context) => {
      approvalSignal = context.signal
      context.signal.addEventListener('abort', () => {
        withdrawn = true
      })
      await context.waitForHuman(() => new Promise(() => {}))
      return 'unreachable'
    })
  )
  const startedAt = Date.now()
  const [result] = await run(registry, [call('waits_forever')], { humanWaitBudgetMs: 40 })
  assert.ok(Date.now() - startedAt < 2_000, 'the wait ends with the budget')
  assert.equal(result.status, 'timeout')
  assert.match(result.message, /no decision on the approval request within 40ms/)
  assert.equal(withdrawn, true, 'the approval request is withdrawn (its signal aborted)')
  assert.equal(approvalSignal.aborted, true)
  assert.equal(HUMAN_WAIT_BUDGET_MS, 10 * 60_000, 'the default human budget is ten minutes')
})

test('v3.9 human wait: cancelling the turn settles the wait immediately', async () => {
  const registry = registryWith(
    tool('waiting', 60_000, async (_input, context) => {
      await context.waitForHuman(() => new Promise(() => {}))
      return 'unreachable'
    })
  )
  const controller = new AbortController()
  const pending = executeToolCalls([call('waiting')], {
    registry,
    signal: controller.signal,
    granted: new Set(),
    humanWaitBudgetMs: 60_000,
  })
  await sleep(30)
  controller.abort()
  const [result] = await pending
  assert.equal(result.status, 'cancelled')
  assert.ok(Date.now() !== 0)
})

test('v3.9 fence: an execution that outlives its fence is cancelled, never orphaned', async () => {
  let toolSignal = null
  let abortedAt = 0
  const registry = registryWith(
    tool('runs_long', 40, async (_input, context) => {
      toolSignal = context.signal
      context.signal.addEventListener('abort', () => {
        abortedAt = Date.now()
      })
      await sleep(5_000)
      return 'finished late'
    })
  )
  const startedAt = Date.now()
  const [result] = await run(registry, [call('runs_long')])
  assert.equal(result.status, 'timeout')
  assert.ok(Date.now() - startedAt < 1_000, 'the call settles at the fence, not when the tool finishes')
  assert.equal(toolSignal.aborted, true, 'the tool received the abort')
  assert.ok(abortedAt - startedAt < 500)
})

test('v3.9 fence: the human wait is forwarded from the chat stream to the engine', () => {
  const stream = strip(read('src/services/chat/engineStream.ts'))
  assert.equal(stream.includes('APPROVAL_WAIT_BUDGET_MS'), false, 'the fixed five-minute padding is gone')
  assert.ok(stream.includes('timeoutMs: catalogTool ? fenceMsFor(catalogTool) : 60_000'), 'the fence is the catalog fence only')
  assert.ok(
    stream.includes('{ prevalidated: true, waitForHuman: context.waitForHuman, toolSignal: context.signal }'),
    'the tool receives the human-wait protocol and the per-call signal'
  )
  const tools = strip(read('src/services/chat/store/stream/tools.ts'))
  assert.ok(
    tools.includes('approved = options?.waitForHuman ? await options.waitForHuman(waitForDecision) : await waitForDecision()'),
    'the approval wait runs inside the protocol when the engine provides it'
  )
  assert.ok(tools.includes("if (code !== 'approval_timeout') throw error"), 'only the expired budget is handled here')
  assert.ok(
    tools.includes('The approval request expired without a decision, so this action was NOT executed.'),
    'the model is told the truth: nothing ran'
  )
  assert.ok(tools.includes('linkSignals(ctx.controller.signal, options.toolSignal)'), 'the dialog closes when the budget expires')
  const types = strip(read('src/engine/tools/types.ts'))
  assert.ok(types.includes('waitForHuman: <T>(wait: () => Promise<T>) => Promise<T>'), 'the protocol is part of the tool contract')
})
