#!/usr/bin/env node
/**
 * v1.2.6（Phase 3 · 工具围栏契约锁定）真实单元测试：
 * 直接加载 unit-build.mjs 转译出的 src/services/chat/store/toolFence.ts 产物 ——
 * 测的是生产代码本身，不是复制品。
 *
 * 断言目标（对 v1.2.6 实际改动的每一项契约）：
 * T1 围栏超时：慢工具（忽略 abort、迟到才 reject）→ 围栏落 timed_out；迟到
 *    rejection 由 Promise.race 自身的观察者结构天然容纳 —— process
 *    'unhandledRejection' 计数为 0（回归基线：v1.2.6 审计曾假设此处存在孤儿
 *    拒绝缺陷，诊断脚本证实假设不成立，本断言把该保证锁定为永久基线）；
 * T2 主动失败路径不受影响：工具在超时前 reject → 围栏原样透传该 rejection
 *    （调用方 executeToolCall 的诚实失败兜底依赖这一语义）；
 * T3 主动成功路径不受影响：工具在超时前 resolve → 结果原样透传；
 * T4 外层取消联动：会话 signal 先 abort → 子信号被真实 abort（fetch 类工具
 *    随之停止的 v1.2.4 契约），工具的 AbortError rejection 照常透传给调用方；
 * T6 超时结果文本契约：summary = `${name} timed out`、reason = 'timed_out'，
 *    与 v1.2.4 逐字节一致（引擎时间线文案不回归）。
 *
 * 运行：node scripts/test-v126-fence.mjs
 */
import { buildAndGet } from './unit-build.mjs'

// ---------- 全局 shim（编译模块依赖浏览器 ambient 全局，与 test-v109 同一口径） ----------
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

// ---------- unhandledRejection 计数器（测试失败的硬证据） ----------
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

// ---------- T1 + T6：超时 → timed_out 结果 + 迟到 rejection 天然容纳（回归基线） ----------
{
  console.log('T1/T6: fence timeout — honest timed_out result, late rejection race-contained')
  const abortObserved = { value: false }
  const result = await runWithTimeoutFence(
    'mock_slow_tool',
    120, // 围栏档位 120ms
    async (signal) => {
      // 模拟 fetch 类工具：监听 abort，但「迟到」120ms 后才 reject（网络栈
      // 收到 abort 后抛 AbortError 的真实时序），且 reject 得比围栏晚。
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
  await sleep(320) // 给迟到 rejection 足够的暴露窗口
  check('T1c late rejection never unhandled (race-inherent, locked baseline)', unhandled.length === 0, JSON.stringify(unhandled))
}

// ---------- T2：主动失败 → rejection 原样透传 ----------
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

// ---------- T3：主动成功 → 结果原样透传 ----------
{
  console.log('T3: active success path — result passes through untouched')
  const sentinel = { ok: true, summary: 'done', output: 'payload' }
  const result = await runWithTimeoutFence('mock_tool', 5000, async () => sentinel)
  check('T3 success result identity preserved', result === sentinel)
}

// ---------- T4：外层取消 → 子信号真实 abort + rejection 透传 ----------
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
