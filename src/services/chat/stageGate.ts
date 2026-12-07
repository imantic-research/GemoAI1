import type { AgentStageId } from '../agent/types.js'

/**
 * v1.19.0.1 — Stage Gate（Chat/Agent 活动呈现的分离闸门，纯函数可测）。
 * v1.21.0 — 用户规格 Part 2 根修升级：内部编排阶段对【两种模式】都不再可见。
 *
 * 用户的审计规格：「Choosing tool / Reading result / Search Tools / List Tools /
 * generic Working rows 不再作为用户可见事件出现。」这些是编排机制，不是用户
 * 关心的动作 —— 工具行本身（真实的具体动作）才是时间线的内容。
 *
 * 契约：
 *  - INTERNAL_ORCHESTRATION_STAGES（tool_selection / observation / evaluation /
 *    judgment / final_response / tool_execution）：任何模式都不落块 ——
 *    内部诊断与运行时事件保持完整，只切断「呈现」；历史数据中的旧块由
 *    activity.ts 的 HIDDEN_STAGES 在视图层继续过滤；
 *  - AGENT_PIPELINE_STAGES（planning / permission_check / delegation /
 *    error_recovery / verification / completion）：仅 Agent 管线（Agent 会话 /
 *    显式 @tools / 显式 Plan）落块 —— 普通聊天保持干净对话流；
 *  - 真实引擎解释阶段（error_recovery / permission_check）永远可用 ——
 *    它们解释真实的修复/拒绝事件，不是装饰。
 */

/** 内部编排阶段：机制行 —— 两种模式都不再向用户呈现（v1.21.0 Part 2 根修） */
export const INTERNAL_ORCHESTRATION_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'tool_selection',
  'observation',
  'evaluation',
  'judgment',
  'final_response',
  'tool_execution',
])

/** 智能体管线专属阶段（普通聊天的静默工具循环不落这些块）。
 *  v1.21.0：permission_check / error_recovery 保持 v1.19 契约 —— 它们解释
 *  真实引擎事件（审批门 / 修复重试），两种模式都永远可见。 */
export const AGENT_PIPELINE_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'planning',
  'delegation',
  'verification',
  'completion',
])

export type StageGateContext = {
  /** 完整智能体管线：Agent 会话、显式 @tools、或用户显式开启的 Plan 模式 */
  agentPipeline: boolean
}

/**
 * 阶段块是否落盘：
 *  - 内部编排阶段 → 永远 false（呈现层根修；内部事件流不受影响）；
 *  - 智能体管线阶段 → 仅 agentPipeline 时 true；
 *  - 其余（error_recovery / permission_check 等）→ 永远 true。
 */
export const shouldEmitAgentStage = (stage: AgentStageId, context: StageGateContext): boolean => {
  if (INTERNAL_ORCHESTRATION_STAGES.has(stage)) {
    return false
  }
  return context.agentPipeline || !AGENT_PIPELINE_STAGES.has(stage)
}
