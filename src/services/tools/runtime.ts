import { create } from 'zustand'
import type { AgentPhase, AgentReason } from './types.js'
import { canSettleRuntimePhase } from './executionState.js'

export type AgentSessionState = {
  phase: AgentPhase
  reason?: AgentReason
  tool?: string
  steps: number
  since: number
}

type AgentRuntimeState = {
  sessions: Record<string, AgentSessionState>
}

export const useAgentRuntime = create<AgentRuntimeState>(() => ({ sessions: {} }))

const LIVE_PHASES: ReadonlySet<AgentPhase> = new Set(['planning', 'working', 'streaming', 'waiting'])
const TERMINAL_PHASES: ReadonlySet<AgentPhase> = new Set(['done', 'blocked'])

const isLegalTransition = (from: AgentPhase | undefined, to: AgentPhase): boolean => {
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

export const settleAgentPhase = (
  sessionId: string,
  phase: 'done' | 'blocked' | 'idle',
  reason: AgentReason
) => {
  useAgentRuntime.setState((state) => {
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
