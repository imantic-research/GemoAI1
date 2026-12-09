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
  COMPLETED: ['FAILED', 'CANCELLED', 'COMPLETED'],
  FAILED: ['COMPLETED', 'CANCELLED', 'FAILED'],
  CANCELLED: ['COMPLETED', 'FAILED', 'CANCELLED'],
}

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

export type ExecutionEventKind =
  | 'stream_delta'
  | 'tool_call'
  | 'tool_result'
  | 'stage_update'
  | 'settle'
  | 'error'
  | 'cancel'

export const canAcceptEventAfterTerminal = (
  state: ExecutionStateId,
  kind: ExecutionEventKind
): boolean => {
  if (!isTerminalExecutionState(state)) {
    return true
  }
  return kind === 'settle' || kind === 'error' || kind === 'cancel'
}

export type RuntimePhase = 'idle' | 'planning' | 'working' | 'streaming' | 'waiting' | 'done' | 'blocked'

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
  return targetPhase === 'idle' && reason === 'user_cancelled'
}
