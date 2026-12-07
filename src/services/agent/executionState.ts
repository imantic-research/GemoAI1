/**
 * Execution State Machine（v1.20.0 · 用户规格 Phase 6 —— 一台权威执行状态机）：
 *
 * 修复的状态完整性缺陷（均已在旧代码核实）：
 * 1. settleAgentPhase 完全无守卫 —— 任何迟到调用都能把终态会话改回任意状态；
 * 2. 终态与活跃态可并存（"Done" 已渲染、"Working/Stop" 仍亮）；
 * 3. 迟到事件可把已完成执行复活成进行中（reply.applyEvent 曾无条件翻回 streaming）。
 *
 * 本模块是纯转移表（Node 可测），runtime.ts 的守卫从这里取判定：
 * - 显式合法转移表（规格建议的 12 态全集）；
 * - 每次执行恰好一个终局（terminal-once）；
 * - 终态只接受终态修正（completed ↔ failed/cancelled 的真实纠正），绝不允许
 *   回到任何活跃态 —— 除非显式开起新一轮执行（reset）。
 */

// ---------- 规格状态全集 ----------

export type ExecutionStateId =
  | 'IDLE'
  | 'PLANNING'
  | 'DISCOVERING_TOOLS'
  | 'SELECTING_TOOLS'
  | 'WAITING_FOR_APPROVAL'
  | 'EXECUTING_TOOLS'
  | 'PROCESSING_RESULTS'
  | 'VERIFYING'
  | 'FINALIZING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'

export const EXECUTION_STATES: readonly ExecutionStateId[] = [
  'IDLE',
  'PLANNING',
  'DISCOVERING_TOOLS',
  'SELECTING_TOOLS',
  'WAITING_FOR_APPROVAL',
  'EXECUTING_TOOLS',
  'PROCESSING_RESULTS',
  'VERIFYING',
  'FINALIZING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
]

const TERMINAL_STATES: ReadonlySet<ExecutionStateId> = new Set([
  'COMPLETED',
  'FAILED',
  'CANCELLED',
])

const LIVE_STATES: ReadonlySet<ExecutionStateId> = new Set([
  'PLANNING',
  'DISCOVERING_TOOLS',
  'SELECTING_TOOLS',
  'WAITING_FOR_APPROVAL',
  'EXECUTING_TOOLS',
  'PROCESSING_RESULTS',
  'VERIFYING',
  'FINALIZING',
])

export const isTerminalExecutionState = (state: ExecutionStateId): boolean =>
  TERMINAL_STATES.has(state)

export const isLiveExecutionState = (state: ExecutionStateId): boolean =>
  LIVE_STATES.has(state)

// ---------- 显式转移表（规格 Phase 6：合法转移逐一列举，其余一律非法） ----------

const TRANSITIONS: Record<ExecutionStateId, readonly ExecutionStateId[]> = {
  IDLE: ['PLANNING', 'DISCOVERING_TOOLS', 'SELECTING_TOOLS', 'EXECUTING_TOOLS', 'WAITING_FOR_APPROVAL', 'PROCESSING_RESULTS', 'VERIFYING', 'FINALIZING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  PLANNING: ['DISCOVERING_TOOLS', 'SELECTING_TOOLS', 'EXECUTING_TOOLS', 'WAITING_FOR_APPROVAL', 'FINALIZING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  DISCOVERING_TOOLS: ['SELECTING_TOOLS', 'EXECUTING_TOOLS', 'PLANNING', 'WAITING_FOR_APPROVAL', 'FINALIZING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  SELECTING_TOOLS: ['EXECUTING_TOOLS', 'WAITING_FOR_APPROVAL', 'DISCOVERING_TOOLS', 'FINALIZING', 'FAILED', 'CANCELLED'],
  WAITING_FOR_APPROVAL: ['EXECUTING_TOOLS', 'SELECTING_TOOLS', 'FAILED', 'CANCELLED', 'COMPLETED'],
  EXECUTING_TOOLS: ['PROCESSING_RESULTS', 'WAITING_FOR_APPROVAL', 'EXECUTING_TOOLS', 'VERIFYING', 'FINALIZING', 'FAILED', 'CANCELLED', 'COMPLETED'],
  PROCESSING_RESULTS: ['EXECUTING_TOOLS', 'VERIFYING', 'PLANNING', 'SELECTING_TOOLS', 'DISCOVERING_TOOLS', 'FINALIZING', 'FAILED', 'CANCELLED'],
  VERIFYING: ['EXECUTING_TOOLS', 'FINALIZING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  FINALIZING: ['COMPLETED', 'FAILED', 'CANCELLED'],
  // 终态：只接受终态修正（真实错误纠正），绝不回到活跃态
  COMPLETED: ['FAILED', 'CANCELLED', 'COMPLETED'],
  FAILED: ['COMPLETED', 'CANCELLED', 'FAILED'],
  CANCELLED: ['COMPLETED', 'FAILED', 'CANCELLED'],
}

/**
 * 转移合法性（纯函数，无副作用）：
 * - undefined / IDLE 起点：接受一切（新执行开始）；
 * - 活跃态：只允许表内转移；
 * - 终态：只允许终态修正（terminal-once —— 活跃态一律非法，正是
 *   "Done 之后又 Working" 的结构性禁止）。
 */
export const canTransitionExecution = (
  from: ExecutionStateId | undefined,
  to: ExecutionStateId
): boolean => {
  if (from === undefined || from === 'IDLE') {
    return true
  }
  if (isTerminalExecutionState(from)) {
    return TERMINAL_STATES.has(to)
  }
  return TRANSITIONS[from].includes(to)
}

// ---------- 迟到事件判定（规格 Phase 7.7：迟到事件不得复活已完成执行） ----------

export type ExecutionEventKind =
  | 'stream_delta'
  | 'tool_call'
  | 'tool_result'
  | 'stage_update'
  | 'settle'
  | 'error'
  | 'cancel'

/**
 * 终局后的执行还能接受哪些事件：
 * - settle/error/cancel：终态修正允许（如实改判）；
 * - stream_delta / tool_call / tool_result / stage_update：一律拒绝 ——
 *   它们属于「新的执行」；接了就是复活（旧 bug 的根源）。
 */
export const canAcceptEventAfterTerminal = (
  state: ExecutionStateId,
  kind: ExecutionEventKind
): boolean => {
  if (!isTerminalExecutionState(state)) {
    return true
  }
  return kind === 'settle' || kind === 'error' || kind === 'cancel'
}

// ---------- Runtime UI 相位 ↔ 机器状态映射（runtime.ts 的守卫取此处判定） ----------

/** AgentRuntime 的 UI 相位（runtime.ts）—— 保持既有 UI 契约不变 */
export type RuntimePhase = 'idle' | 'planning' | 'working' | 'streaming' | 'waiting' | 'done' | 'blocked'

/** UI 相位 → 机器状态（同一真源的两层表达；working 是执行中的 umbrella） */
export const runtimePhaseToExecution = (phase: RuntimePhase): ExecutionStateId => {
  switch (phase) {
    case 'idle':
      return 'IDLE'
    case 'planning':
      return 'PLANNING'
    case 'working':
      return 'EXECUTING_TOOLS'
    case 'streaming':
      return 'FINALIZING'
    case 'waiting':
      return 'WAITING_FOR_APPROVAL'
    case 'done':
      return 'COMPLETED'
    case 'blocked':
      return 'FAILED'
  }
}

/**
 * 终局 UI 相位变更是否合法（runtime.settleAgentPhase 的守卫）：
 * - 当前活跃/空闲：允许落定（正常收尾）；
 * - 当前终态：只允许终态修正；done→idle 仅在用户取消语义下合法
 *   （停止路径的既有契约：stopped → idle + user_cancelled）；
 *   其余终态→idle 一律拒绝（防止迟到的 settle 把已完成会话抹成空闲）。
 */
export const canSettleRuntimePhase = (
  currentPhase: RuntimePhase,
  targetPhase: 'done' | 'blocked' | 'idle',
  reason: string
): boolean => {
  if (!isTerminalExecutionState(runtimePhaseToExecution(currentPhase))) {
    return true
  }
  if (targetPhase === 'done' || targetPhase === 'blocked') {
    return true
  }
  // terminal → idle：只有用户取消的落定通道（stopped → idle）
  return targetPhase === 'idle' && reason === 'user_cancelled'
}
