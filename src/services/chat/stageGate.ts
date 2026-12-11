import type { AgentStageId } from '../tools/types.js'

/**
 * v2.1 (S1) — «tool_execution» لم تعد مرحلة تنسيق مكتومة: كتمها كان يجعل
 * الـ Watchdog يرى صمتًا كاملًا أثناء تنفيذ الأدوات فيقتل أداة تعمل داخل
 * مهلتها عند 90s، ويُبطل نبض المرحلة الذي يوثّق الحياة. المرحلة تبقى غير
 * معروضة للمستخدم (stageMapping في activity.ts لا يعرضها) — لكن كتلتها
 * موجودة فتُغذّي المراقب والنبض.
 */
export const INTERNAL_ORCHESTRATION_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'tool_selection',
  'observation',
  'evaluation',
  'judgment',
  'final_response',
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
