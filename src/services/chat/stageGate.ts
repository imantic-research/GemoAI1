import type { ProcessStageId } from '../tools/types.js'

/**
 * Gemo v3 — بوابة مراحل العرض داخل الجولة (بديل نظام الوكيل القديم).
 *
 * «tool_execution» ليست مرحلة تنسيق مكتومة: كتمها كان يجعل الـ Watchdog يرى
 * صمتًا كاملًا أثناء تنفيذ الأدوات فيقتل أداة تعمل داخل مهلتها عند 90s،
 * ويُبطل نبض المرحلة الذي يوثّق الحياة. المرحلة تبقى غير معروضة للمستخدم
 * (stageMapping في activity.ts لا يعرضها) — لكن كتلتها موجودة فتُغذّي
 * المراقب والنبض.
 */
export const INTERNAL_ORCHESTRATION_STAGES: ReadonlySet<ProcessStageId> = new Set<ProcessStageId>([
  'tool_selection',
  'observation',
  'evaluation',
  'judgment',
  'final_response',
])

/** مراحل مسار الأدوات — تُعرض فقط حين تُفعَّل الأدوات في الجولة بطلب المستخدم */
export const TOOL_PIPELINE_STAGES: ReadonlySet<ProcessStageId> = new Set<ProcessStageId>([
  'planning',
  'delegation',
  'verification',
  'completion',
])

export type StageGateContext = {
  /** هل الجولة الحالية تدير أدوات (طلب صريح من المستخدم)؟ */
  toolsRound: boolean
}

export const shouldEmitStage = (stage: ProcessStageId, context: StageGateContext): boolean => {
  if (INTERNAL_ORCHESTRATION_STAGES.has(stage)) {
    return false
  }
  return context.toolsRound || !TOOL_PIPELINE_STAGES.has(stage)
}
