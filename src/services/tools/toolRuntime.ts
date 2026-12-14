import { create } from 'zustand'
import type { ToolPhase, ToolRunReason } from './types.js'
import { canSettleRuntimePhase } from './executionState.js'

/**
 * Gemo Tool Runtime v3 — حالة الأدوات الحية لكل جلسة شات.
 *
 * هذا مخزن Tool Runtime المستقل: يوثّق طور الأدوات (planning/working/waiting…)
 * وعدد خطوات الأدوات المنفذة داخل الجولة. لا علاقة له بأي Agent Session —
 * الشات العادي يستخدمه حين تُفعَّل الأدوات بطلب صريح من المستخدم.
 */

export type ToolSessionState = {
  phase: ToolPhase
  reason?: ToolRunReason
  tool?: string
  steps: number
  since: number
}

type ToolRuntimeState = {
  sessions: Record<string, ToolSessionState>
}

export const useToolRuntime = create<ToolRuntimeState>(() => ({ sessions: {} }))

const LIVE_PHASES: ReadonlySet<ToolPhase> = new Set(['planning', 'working', 'streaming', 'waiting'])
const TERMINAL_PHASES: ReadonlySet<ToolPhase> = new Set(['done', 'blocked'])

const isLegalTransition = (from: ToolPhase | undefined, to: ToolPhase): boolean => {
  if (from === undefined || from === 'idle') {
    return true
  }
  if (LIVE_PHASES.has(from)) {
    return true
  }
  if (TERMINAL_PHASES.has(from)) {
    return to === 'done' || to === 'blocked'
  }
  return false
}

export const setToolPhase = (
  sessionId: string,
  phase: ToolPhase,
  extra?: { tool?: string; steps?: number }
) => {
  useToolRuntime.setState((state) => {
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

export const settleToolPhase = (
  sessionId: string,
  phase: 'done' | 'blocked' | 'idle',
  reason: ToolRunReason
) => {
  useToolRuntime.setState((state) => {
    const current = state.sessions[sessionId]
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

export const bumpToolSteps = (sessionId: string, tool: string) => {
  useToolRuntime.setState((state) => {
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

export const getToolState = (sessionId: string): ToolSessionState | undefined =>
  useToolRuntime.getState().sessions[sessionId]

export const clearToolSession = (sessionId: string) => {
  useToolRuntime.setState((state) => ({
    sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => id !== sessionId)),
  }))
}
