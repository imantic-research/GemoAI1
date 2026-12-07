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

export const resolveIntegrationStates = async (
  apiKey: string,
  uid: string,
): Promise<{ states: Record<string, ToolkitIntegrationState> }> => {
  const connections = await listConnections(apiKey, uid);
  const connectedSlugs = [
    ...new Set(connections.filter((connection) => connection.status === 'connected').map((c) => c.slug)),
  ];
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
