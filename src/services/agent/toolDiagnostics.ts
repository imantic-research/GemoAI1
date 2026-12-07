/**
 * Tool Engine Diagnostics（v1.18.2 · Phase 13 —— 真实观测，非装饰指标）:
 *
 * 审计发现：toolMetrics.ts 自称「تغذي قرارات المنسق وعرض Tool Manager」，但全仓
 * 零消费方 —— 指标窗口从未被喂数，所有「成功率/p95」从未存在过。本模块把真实
 * 流经引擎的事件接进可观测层：
 * - 工具运行（成功/失败/取消/耗时/p95）—— stream.ts 每次真实执行后 record；
 * - 引擎层拒绝（schema 校验失败 / 权限拒绝 / 未知工具 / 循环阻断）；
 * - MCP 连接真实状态（连上/失败/工具数/协商版本）。
 *
 * 契约：绝不暴露 API Key、密钥、文件内容或用户输入；计数与耗时只来自真实
 * 落定的事件（被拒的调用不算执行，单独计入拒绝计数）。零持久化 —— 进程内
 * 观测，刷新即重置（诚实窗口，不是伪造的历史）。
 */

import { toolMetrics } from './toolMetrics.js'

export type EngineCounter =
  | 'schema_rejected'
  | 'permission_denied'
  | 'unknown_tool'
  | 'repeat_blocked'
  | 'mcp_connect_failed'
  // ---------- v1.20.0 Agent Execution Integrity：真实完整性事件的观测层 ----------
  /** 声明去重防线丢弃的重复工具名（provider 400 根防线的命中数） */
  | 'duplicate_tools_dropped'
  /** 发现预算耗尽后被诚实拒绝的发现类调用 */
  | 'discovery_budget_blocked'
  /** 证据化完成判定触发的纠偏轮（缺工件 / 只发现不执行） */
  | 'integrity_fix_round'
  /** v1.24.2：من محلّل الأدوات النصي — استدعاءات استُخرجت من صيغة النص (MiMo-style) */
  | 'text_tool_calls_parsed'

const counters = new Map<EngineCounter, number>()

export const bumpEngineCounter = (counter: EngineCounter, by = 1): void => {
  counters.set(counter, (counters.get(counter) ?? 0) + by)
}

export type ToolEngineDiagnostics = {
  /** 真实工具运行统计（每工具窗口 200 次真实执行） */
  tools: ReturnType<typeof toolMetrics.all>
  /** 最差工具（成功率升序，前 5 —— 修复优先级的真实依据） */
  worst: ReturnType<typeof toolMetrics.worst>
  /** 引擎层拒绝计数（从未执行，不算进成功率） */
  rejections: { schema: number; permission: number; unknownTool: number; repeatBlocked: number; mcpConnectFailed: number; duplicateToolsDropped: number; discoveryBudgetBlocked: number; integrityFixRounds: number }
  /** 注册表规模（内置 + 动态在册） */
  registry: { builtin: number; dynamic: number }
  /** 观测窗口起始时间 */
  since: number
}

const startedAt = Date.now()

let registryCounts: () => { builtin: number; dynamic: number } = () => ({ builtin: 0, dynamic: 0 })

/** 注册表计数提供者（main.tsx 装配时注入 —— 本模块不静态依赖注册表，避免求值环） */
export const setRegistryCountsProvider = (provider: () => { builtin: number; dynamic: number }): void => {
  registryCounts = provider
}

/** 统一诊断快照（window.__gemoToolDiagnostics 与未来诊断 UI 的唯一数据源） */
export const getToolEngineDiagnostics = (): ToolEngineDiagnostics => ({
  tools: toolMetrics.all(),
  worst: toolMetrics.worst(5),
  rejections: {
    schema: counters.get('schema_rejected') ?? 0,
    permission: counters.get('permission_denied') ?? 0,
    unknownTool: counters.get('unknown_tool') ?? 0,
    duplicateToolsDropped: counters.get('duplicate_tools_dropped') ?? 0,
    discoveryBudgetBlocked: counters.get('discovery_budget_blocked') ?? 0,
    integrityFixRounds: counters.get('integrity_fix_round') ?? 0,
    repeatBlocked: counters.get('repeat_blocked') ?? 0,
    mcpConnectFailed: counters.get('mcp_connect_failed') ?? 0,
  },
  registry: registryCounts(),
  since: startedAt,
})
