import type { AgentStageId } from '../tools/types.js'

export const INTERNAL_ORCHESTRATION_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'tool_selection',
  'observation',
  'evaluation',
  'judgment',
  'final_response',
  'tool_execution',
])

export const AGENT_PIPELINE_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'planning',
  'delegation',
  'verification',
  'completion',
])

export type StageGateContext = {
  agentPipeline: boolean
}

export const shouldEmitAgentStage = (stage: AgentStageId, context: StageGateContext): boolean => {
  if (INTERNAL_ORCHESTRATION_STAGES.has(stage)) {
    return false
  }
  return context.agentPipeline || !AGENT_PIPELINE_STAGES.has(stage)
}
