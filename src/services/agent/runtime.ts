import { create } from 'zustand'
import type { AgentPhase, AgentReason } from './types.js'
// v1.20.0 Execution State Machine（用户规格 Phase 6）：终局守卫的判定取自纯转移表
// （executionState.ts —— 显式合法转移 / terminal-once / 迟到事件拒绝，Node 可测）
import { canSettleRuntimePhase } from './executionState.js'

/**
 * Agent Runtime 状态机（Layer 1 + Layer 2 落地处）：
 * 每个会话同一时刻只有一个活动阶段 + 一个可选原因注解。
 * 组件（Bot 化身 / 状态条 / 输入区指示器）订阅本 store 驱动动画。
 *
 * v9.6 Guarded Transitions：转移表约束每次 phase 变化 ——
 * 终态（done/blocked）只能被新任务重置（idle 起点），不允许被过程阶段覆盖；
 * 非法转移静默忽略并保留原状态（引擎 bug 不会外溢成 UI 闪烁）。
 */

export type AgentSessionState = {
  phase: AgentPhase
  /** 结束原因；进行中阶段为 undefined */
  reason?: AgentReason
  /** 当前正在执行的工具（working 阶段用于化身徽标） */
  tool?: string
  /** 本轮已执行的工具步数 */
  steps: number
  /** 时间戳：用于计时显示 */
  since: number
}

type AgentRuntimeState = {
  sessions: Record<string, AgentSessionState>
}

export const useAgentRuntime = create<AgentRuntimeState>(() => ({ sessions: {} }))

// ---------- v9.6 状态机转移表 ----------

/** 过程阶段（可自由互转；waiting 也在其中 —— 审批后回到工作流） */
const LIVE_PHASES: ReadonlySet<AgentPhase> = new Set(['planning', 'working', 'streaming', 'waiting'])
/** 终态：只能由「新一轮开始」显式重置 */
const TERMINAL_PHASES: ReadonlySet<AgentPhase> = new Set(['done', 'blocked'])

/**
 * 转移是否合法：
 * - idle 起点接受一切（新任务开始时引擎先回 idle 或直接进入过程阶段）；
 * - 过程阶段之间自由互转；
 * - 过程 → 终态合法（正常收尾）；
 * - 终态 → 过程阶段非法（任务已结束，工具步数对不上 —— 防止「未完成的工具被标成完成」的反向错误）；
 * - 终态 → 终态仅允许 done ↔ blocked 的修正（真实错误纠正）。
 */
const isLegalTransition = (from: AgentPhase | undefined, to: AgentPhase): boolean => {
  if (from === undefined || from === 'idle') {
    return true
  }
  if (LIVE_PHASES.has(from)) {
    return true
  }
  if (TERMINAL_PHASES.has(from)) {
    // done ↔ blocked 修正合法；回到过程阶段一律非法
    return to === 'done' || to === 'blocked'
  }
  return false
}

/** 更新某个会话的运行阶段（Layer 1 转移；reason 被清空；非法转移被拒绝） */
export const setAgentPhase = (
  sessionId: string,
  phase: AgentPhase,
  extra?: { tool?: string; steps?: number }
) => {
  useAgentRuntime.setState((state) => {
    const current = state.sessions[sessionId]
    if (current && !isLegalTransition(current.phase, phase)) {
      return state
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          phase,
          reason: undefined,
          tool: extra?.tool,
          steps: extra?.steps ?? current?.steps ?? 0,
          since: Date.now(),
        },
      },
    }
  })
}

/**
 * 标记某个会话进入结束态（done / blocked / idle），携带 Layer 2 原因。
 *
 * v1.20.0 执行完整性（用户规格 Phase 6 —— one authoritative state machine）：
 * 旧实现完全无守卫 —— 任何迟到调用都能把已落定的会话改回任意状态（"Done" 之后
 * 被改成 idle/blocked 的结构缝隙）。现在终局守卫取自 executionState.ts 的纯判定
 * canSettleRuntimePhase：
 * - 活跃/空闲 → 终态：正常收尾，放行；
 * - 终态 → 终态：真实纠错改判，放行；
 * - 终态 → idle：仅用户取消语义（stopped → idle + user_cancelled）放行；
 *   其余一律拒绝 —— 已完成的执行绝不被迟到的 settle 抹成空闲。
 */
export const settleAgentPhase = (
  sessionId: string,
  phase: 'done' | 'blocked' | 'idle',
  reason: AgentReason
) => {
  useAgentRuntime.setState((state) => {
    const current = state.sessions[sessionId]
    // v1.20.0：终局守卫（原 v1.1.0 的不可达守卫已由纯函数判定取代 —— 见上）
    if (current && !canSettleRuntimePhase(current.phase, phase, reason)) {
      return state
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { phase, reason, steps: current?.steps ?? 0, since: Date.now() },
      },
    }
  })
}

/** 工具步骤计数 +1（working 阶段内；终态下到达 = 引擎时序错误，拒绝计数） */
export const bumpAgentSteps = (sessionId: string, tool: string) => {
  useAgentRuntime.setState((state) => {
    const current = state.sessions[sessionId]
    if (current && TERMINAL_PHASES.has(current.phase)) {
      return state
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          phase: 'working',
          reason: undefined,
          tool,
          steps: (current?.steps ?? 0) + 1,
          since: current?.since ?? Date.now(),
        },
      },
    }
  })
}

export const getAgentState = (sessionId: string): AgentSessionState | undefined =>
  useAgentRuntime.getState().sessions[sessionId]

export const clearAgentSession = (sessionId: string) => {
  useAgentRuntime.setState((state) => ({
    sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => id !== sessionId)),
  }))
}
