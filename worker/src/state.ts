// worker/src/state.ts — v1.33.0 · THE single source of truth for integration state.
//
// 用户规格（Phase 2）：绝不再把「连接」坍缩成一个布尔值。UI、Agent、工具
// 发现与执行都必须从这一个模块读取状态。这里显式区分八种状态，并直接从
// Composio 的真实连接 + 真实工具目录推导 —— 缓存永远不能覆盖它。
//
//   NOT_CONNECTED                    — 该用户在此 toolkit 上没有任何归属连接
//   CONNECTION_PENDING               — OAuth 已发起但用户尚未在 Google 完成登录
//   EXPIRED                          — 连接存在但已过期（需重新连接）
//   ERROR                            — 上游状态无法识别 / 显式失败
//   CONNECTED                        — ACTIVE 且已归属，但本会话工具目录还没跑完
//   CONNECTED_BUT_TOOLS_UNAVAILABLE  — ACTIVE 且已归属，但工具发现失败/为空
//   TOOLS_AVAILABLE                  — ACTIVE + 工具已在运行时目录注册（可执行）
//   TOOL_EXECUTION_FAILED            — 执行期瞬时状态：executeTool 返回 failed，
//                                      由执行端点把真实错误透传给模型/用户
//
// 安全不变量：输入连接一律来自 listConnections（worker/src/composio.ts），
// 其所有权过滤（owner === uid）是唯一防线 —— 上游 user_uuid 过滤器已被证实
// 不可靠，这里绝不放宽、绝不选择他人的连接。

import {
  listConnections,
  listAgentTools,
  type ConnectionRecord,
  type AgentTool,
} from './composio';

// Must mirror composio.ts's runtime registration budget (MAX_AGENT_APPS).
const MAX_AGENT_APPS = 8;

export type IntegrationState =
  | 'NOT_CONNECTED'
  | 'CONNECTION_PENDING'
  | 'EXPIRED'
  | 'ERROR'
  | 'CONNECTED'
  | 'CONNECTED_BUT_TOOLS_UNAVAILABLE'
  | 'TOOLS_AVAILABLE'
  | 'TOOL_EXECUTION_FAILED';

export interface ToolkitIntegrationState {
  slug: string;
  state: IntegrationState;
  /** Best owned connection id (truncated at debug surface; full here — it is the user's own id). */
  connectionId: string | null;
  authConfigId: string | null;
  /** Human-readable failed stage; never contains tokens or email content. */
  statusReason: string | null;
  /** Number of actions actually registered for this toolkit in the runtime registry. */
  discoveredToolCount: number;
  /** Always true for entries produced here (ownership filter matched server-side). */
  ownerVerified: boolean;
}

/**
 * 纯函数（可单测）：连接状态 + 工具发现结果 → 八态之一。
 * v1.35.0（用户规格 §2「状态不得漂移」）：瞬时的上游/网络失败不再把 ACTIVE
 * 应用错标成 UNAVAILABLE（这正是「离开页面再回来状态就变」的根因）——
 * 最终失败 → CONNECTED（本轮工具未验证，如实注明原因）；只有当发现**成功**
 * 且确实返回 0 个动作、或该应用超出运行时注册预算时，才进入
 * CONNECTED_BUT_TOOLS_UNAVAILABLE / CONNECTED（预算原因）。
 */
export const stateOf = (
  status: string,
  discoveredToolCount: number,
  discoveryFailed: boolean,
  budgetCapped = false,
): IntegrationState => {
  if (status === 'connected') {
    if (discoveryFailed) return 'CONNECTED';
    if (discoveredToolCount > 0) return 'TOOLS_AVAILABLE';
    return budgetCapped ? 'CONNECTED' : 'CONNECTED_BUT_TOOLS_UNAVAILABLE';
  }
  if (status === 'pending') return 'CONNECTION_PENDING';
  if (status === 'expired') return 'EXPIRED';
  return 'ERROR';
};

/**
 * 纯函数（可单测）：同一 toolkit 可能堆积多条连接（重复 OAuth 尝试）。
 * 确定性去重：ACTIVE > INITIATED/PENDING > EXPIRED > 其他；同级取最新。
 */
export const bestConnectionPerSlug = (
  connections: ConnectionRecord[],
): Map<string, ConnectionRecord> => {
  const rank = (status: string): number =>
    status === 'connected' ? 0 : status === 'pending' ? 1 : status === 'expired' ? 2 : 3;
  const sorted = [...connections].sort((a, b) => {
    const byRank = rank(a.status) - rank(b.status);
    if (byRank !== 0) return byRank;
    const at = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bt = b.createdAt ? Date.parse(b.createdAt) : 0;
    return bt - at;
  });
  const best = new Map<string, ConnectionRecord>();
  for (const connection of sorted) {
    if (!best.has(connection.slug)) best.set(connection.slug, connection);
  }
  return best;
};

const REASON_BY_STATE: Record<Exclude<IntegrationState, 'TOOLS_AVAILABLE' | 'NOT_CONNECTED' | 'TOOL_EXECUTION_FAILED' | 'CONNECTED'>, string> = {
  CONNECTION_PENDING: 'OAuth link created — waiting for the user to finish provider login',
  EXPIRED: 'Connection exists but its validity window ended — reconnect required',
  ERROR: 'Upstream connection status is unrecognized or failed',
  CONNECTED_BUT_TOOLS_UNAVAILABLE: 'Connection is active but the tool catalog returned no usable actions',
};

/**
 * 一个会话内唯一的集成状态解析入口。跑真实工具目录（listAgentTools ——
 * 与 Agent 运行时同一函数），因此 CONNECTED_BUT_TOOLS_UNAVAILABLE 与
 * TOOLS_AVAILABLE 的判定就是编排层将要面对的事实，不是猜测。
 */
export const resolveIntegrationStates = async (
  apiKey: string,
  uid: string,
): Promise<{ states: Record<string, ToolkitIntegrationState> }> => {
  const connections = await listConnections(apiKey, uid);
  const connectedSlugs = [
    ...new Set(connections.filter((connection) => connection.status === 'connected').map((c) => c.slug)),
  ];
  // v1.35.0 — the runtime registry deliberately caps declared apps (model tool
  // budget). Beyond-cap apps are CONNECTED, not "unavailable" — with an honest
  // reason instead of a misleading label.
  const cappedSlugs = new Set(connectedSlugs.slice(MAX_AGENT_APPS));
  let tools: AgentTool[] = [];
  let discoveryFailed = false;
  let discoveryDetail = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      tools = await listAgentTools(apiKey, uid);
      discoveryFailed = false;
      break;
    } catch (error) {
      discoveryFailed = true;
      discoveryDetail = error instanceof Error ? error.message : String(error);
    }
  }
  if (discoveryFailed) {
    console.log(
      `[state] tool discovery failed twice for ${uid.slice(0, 4)}…: ${discoveryDetail.slice(0, 120)}`,
    );
  }
  const counts = new Map<string, number>();
  for (const tool of tools) {
    counts.set(tool.toolkit, (counts.get(tool.toolkit) ?? 0) + 1);
  }
  const best = bestConnectionPerSlug(connections);
  const states: Record<string, ToolkitIntegrationState> = {};
  for (const [slug, connection] of best) {
    const discoveredToolCount = counts.get(slug) ?? 0;
    const state = stateOf(connection.status, discoveredToolCount, discoveryFailed, cappedSlugs.has(slug));
    let reason: string | null =
      state === 'TOOLS_AVAILABLE'
        ? null
        : REASON_BY_STATE[state as keyof typeof REASON_BY_STATE] ?? null;
    if (state === 'CONNECTED' && discoveryFailed) {
      reason = 'Tool discovery could not be verified right now — will retry on next load';
    } else if (state === 'CONNECTED' && cappedSlugs.has(slug)) {
      reason = 'Connected — outside this session\'s top-8 tool registration budget';
    }
    states[slug] = {
      slug,
      state,
      connectionId: connection.id || null,
      authConfigId: connection.authConfigId ?? null,
      statusReason: reason,
      discoveredToolCount,
      ownerVerified: true,
    };
  }
  return { states };
};
