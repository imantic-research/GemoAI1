import { toolMetrics } from './toolMetrics.js'

export type EngineCounter =
  | 'schema_rejected'
  | 'permission_denied'
  | 'unknown_tool'
  | 'repeat_blocked'
  | 'mcp_connect_failed'
  | 'duplicate_tools_dropped'
  | 'discovery_budget_blocked'
  | 'integrity_fix_round'
  | 'text_tool_calls_parsed'

const counters = new Map<EngineCounter, number>()

export const bumpEngineCounter = (counter: EngineCounter, by = 1): void => {
  counters.set(counter, (counters.get(counter) ?? 0) + by)
}

export type ToolEngineDiagnostics = {
  tools: ReturnType<typeof toolMetrics.all>
  worst: ReturnType<typeof toolMetrics.worst>
  rejections: { schema: number; permission: number; unknownTool: number; repeatBlocked: number; mcpConnectFailed: number; duplicateToolsDropped: number; discoveryBudgetBlocked: number; integrityFixRounds: number }
  registry: { builtin: number; dynamic: number }
  since: number
}

const startedAt = Date.now()

let registryCounts: () => { builtin: number; dynamic: number } = () => ({ builtin: 0, dynamic: 0 })

export const setRegistryCountsProvider = (provider: () => { builtin: number; dynamic: number }): void => {
  registryCounts = provider
}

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
