import type { ToolExecuteResult } from '../../agent/tools.js'

/**
 * 超时围栏（v1.2.6 从 store/engine.ts 抽出的纯函数层）：
 * 与 recovery.ts / contextCompact.ts 同一架构取向 —— 引擎的无副作用机制
 * 独立成模块；本模块零运行时依赖（ToolExecuteResult 仅类型导入，编译期擦除），
 * Node 可经 scripts/unit-build.mjs 转译后直接加载测试。
 *
 * 抽出动机（v1.2.6 审计结论）：v1.2.4 围栏此前没有任何测试 —— 超时结果契约、
 * 子信号联动（外层取消 → 真实 abort 底层执行）、主动路径透传都只靠注释承诺。
 * 抽出后 scripts/test-v126-fence.mjs 用生产代码本体锁定这些契约。
 *
 * 行为语义（与 v1.2.4 逐字节一致，无任何改变）：
 * 1. 围栏持有并下发自己的 AbortSignal（会话 signal 的子信号）—— 超时或会话
 *    取消时真正 abort 底层执行（fetch / 流式 / 轮询类工具随之停止），不再
 *    「结果丢弃但进程继续在后台烧」。不支持强制取消的工具（纯内存计算等）
 *    保持「结果丢弃」语义 —— 安全兑底不变。
 * 2. 超时档位与工具名由调用方传入（注册表 timeout × 1.5 宽限在引擎侧计算）；
 *    超时结果文本与 v1.2.4 逐字节一致（含工具名）。
 * 3. 竞速落败方的迟到 rejection 由 Promise.race 自身的观察者结构天然容纳
 *    （race 对全部输入挂 then 处理器 → 任何输入都不会成为 unhandled
 *    rejection；scripts/test-v126-fence.mjs T1c 将此保证锁定为回归基线）。
 *    v1.2.6 审计曾假设此处存在孤儿拒绝缺陷，诊断脚本证实假设不成立 ——
 *    未对竞速语义做任何「修复」。
 */

/** 单次执行 + 超时围栏：围栏拥有子信号并负责启动执行（超时 / 外层取消 → 真实 abort） */
export const runWithTimeoutFence = async (
  name: string,
  limitMs: number,
  start: (signal: AbortSignal) => Promise<ToolExecuteResult>,
  outerSignal?: AbortSignal
): Promise<ToolExecuteResult> => {
  const fence = new AbortController()
  const onOuterAbort = () => fence.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ToolExecuteResult>((resolve) => {
    timer = setTimeout(() => {
      // 超时先真实中止底层执行（支持取消的工具立即停止），再落 timed_out。
      fence.abort()
      resolve({
        ok: false,
        summary: `${name} timed out`,
        output: `Tool "${name}" exceeded its execution budget (${Math.round(limitMs / 1000)}s) and was stopped. Free the task from this path or try a lighter alternative.`,
        reason: 'timed_out',
      })
    }, limitMs)
  })
  try {
    return await Promise.race([start(fence.signal), timeout])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}
