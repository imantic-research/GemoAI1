import { connectMcp, type McpSession, type McpTransport } from './mcpClient.js'
import {
  getToolDefinition,
  registerDynamicTool,
  unregisterDynamicTool,
} from './toolRegistry.js'
import { resolvePermission, getPermissionMode, READONLY_TOOLS } from './permissions.js'
import type { ToolContext, ToolExecuteResult } from './tools.js'
import type { OpenAIToolSpec } from '../api/openai.js'
import { setDynamicToolSpecsProvider } from './toolDiscovery.js'
import { useIntegrations, updateMcpServer } from '../integrations/store.js'
import { runWithTimeoutFence } from '../chat/store/toolFence.js'
import { toolMetrics } from './toolMetrics.js'
import { bumpEngineCounter } from './toolDiagnostics.js'

const serverKeyOf = (serverId: string): string =>
  (serverId
    .toLowerCase()
    .replace(/^mcp[-_]/, '')
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 24)
    .replace(/^_+|_+$/g, '')) || 'server'

export const mcpToolNameOf = (serverId: string, toolName: string): string =>
  `mcp_${serverKeyOf(serverId)}_${toolName.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 64)

const dynamicToolName = mcpToolNameOf

type LiveServer = {
  serverId: string
  session?: McpSession
  toolNames: string[]
  originalNames: Map<string, string>
  connectedAt: number
  lastError?: string
}

const liveServers = new Map<string, LiveServer>()
let syncing: Promise<void> | null = null

let transportOverride: McpTransport | null = null

export const setMcpTransportOverride = (transport: McpTransport | null): void => {
  transportOverride = transport
}

export const disconnectMcpServer = (serverId: string): void => {
  const live = liveServers.get(serverId)
  if (!live) {
    return
  }
  for (const name of live.toolNames) {
    unregisterDynamicTool(name)
  }
  liveServers.delete(serverId)
}

export const connectMcpServer = async (
  server: { id: string; url: string; name?: string },
  transport?: McpTransport
): Promise<{ ok: true; tools: number } | { ok: false; error: string }> => {
  disconnectMcpServer(server.id)
  const connected = await connectMcp(
    { serverId: server.id, endpoint: server.url },
    transportOverride ?? transport
  )
  if (!connected.ok) {
    liveServers.set(server.id, {
      serverId: server.id,
      toolNames: [],
      originalNames: new Map(),
      connectedAt: Date.now(),
      lastError: connected.error,
    })
    return { ok: false, error: connected.error }
  }
  const session = connected.session
  const descriptors = await session.listTools()
  const toolNames: string[] = []
  const originalNames = new Map<string, string>()
  const harnessRejects: { name: string; reasons: string[] }[] = []
  for (const descriptor of descriptors) {
    const name = dynamicToolName(server.id, descriptor.name)
    const harnessShape = {
      name: descriptor.name,
      description: `${descriptor.description ?? descriptor.name} (MCP server: ${server.name ?? server.id})`,
      inputSchema: descriptor.inputSchema ?? { type: 'object', properties: {} },
      execute: async () => {
        try {
          const result = await session.call('__gemo_harness_probe__', {})
          return { ok: false, output: `probe call settled: ${result.text.slice(0, 160)}` }
        } catch (error) {
          const message = error instanceof Error ? error.message.slice(0, 120) : 'invalid input'
          return { ok: false, output: `probe rejected: ${message}` }
        }
      },
    }
    let harnessOk = true
    try {
      const { runToolHarness } = await import('./toolHarness.js')
      const report = await runToolHarness(harnessShape, [], { timeoutMs: 4_000 })
      harnessOk = report.escapeProbesFailed.length === 0
      if (!harnessOk) {
        harnessRejects.push({ name, reasons: report.escapeProbesFailed.slice(0, 3) })
      }
    } catch (error) {
      harnessOk = false
      harnessRejects.push({
        name,
        reasons: [`harness crashed: ${error instanceof Error ? error.message.slice(0, 80) : 'unknown error'}`],
      })
    }
    if (!harnessOk) {
      continue
    }
    const registered = registerDynamicTool({
      name,
      description: `${descriptor.description ?? descriptor.name} (MCP server: ${server.name ?? server.id})`,
      category: 'network',
      inputSchema: descriptor.inputSchema ?? { type: 'object', properties: {} },
      source: 'mcp',
      defaultPolicy: 'ask',
      risk: 'external',
      timeoutMs: 30_000,
    })
    if (registered.ok) {
      toolNames.push(name)
      originalNames.set(name, descriptor.name)
    }
  }
  liveServers.set(server.id, {
    serverId: server.id,
    session,
    toolNames,
    originalNames,
    connectedAt: Date.now(),
  })
  if (harnessRejects.length > 0) {
    try {
      const { recordDiagnosticEvent } = await import('../core/diagnostics.js')
      recordDiagnosticEvent('toolHarness', 'mcp.activation.rejected', harnessRejects.map((r) => `${r.name}: ${r.reasons.join(';')}`).join(' | ').slice(0, 200))
    } catch {
      /* التوثيق تشخيصي فقط */
    }
  }
  try {
    updateMcpServer(server.id, { tools: toolNames.length })
  } catch {
  }
  return { ok: true, tools: toolNames.length }
}

export const syncMcpServers = async (): Promise<void> => {
  if (syncing) {
    return syncing
  }
  syncing = (async () => {
    const registered = useIntegrations.getState().mcpServers ?? []
    const enabledIds = new Set(registered.filter((server) => server.enabled).map((server) => server.id))
    for (const serverId of Array.from(liveServers.keys())) {
      const live = liveServers.get(serverId)
      if (!enabledIds.has(serverId) || !live?.session) {
        disconnectMcpServer(serverId)
      }
    }
    for (const server of registered) {
      if (!server.enabled) {
        continue
      }
      const live = liveServers.get(server.id)
      if (live?.session) {
        continue
      }
      try {
        const result = await connectMcpServer({ id: server.id, url: server.url, name: server.name })
        if (!result.ok) {
          bumpEngineCounter('mcp_connect_failed')
        }
      } catch {
        bumpEngineCounter('mcp_connect_failed')
      }
    }
  })().finally(() => {
    syncing = null
  })
  return syncing
}

export const isDynamicToolName = (name: string): boolean => {
  if (!name.startsWith('mcp_')) {
    return false
  }
  const def = getToolDefinition(name)
  return Boolean(def && def.metadata.since === 'v1.18-dynamic')
}

export const getDynamicToolPolicy = (name: string): { enabled: boolean; permission: 'auto' | 'allow' | 'ask' | 'deny' } => {
  const def = getToolDefinition(name)
  if (!def || def.metadata.since !== 'v1.18-dynamic') {
    return { enabled: false, permission: 'deny' }
  }
  return { enabled: true, permission: def.permissions.defaultPolicy }
}

const getMcpToolSpecsForDeclaration = (): OpenAIToolSpec[] => {
  const specs: OpenAIToolSpec[] = []
  const mode = getPermissionMode()
  for (const live of liveServers.values()) {
    if (!live.session) {
      continue
    }
    for (const name of live.toolNames) {
      const def = getToolDefinition(name)
      if (!def) {
        continue
      }
      if (mode === 'readonly' && !READONLY_TOOLS.has(name)) {
        continue
      }
      const decision = resolvePermission(name, { enabled: true, permission: def.permissions.defaultPolicy }, 'mcp')
      if (decision.action === 'block') {
        continue
      }
      specs.push({
        type: 'function',
        function: {
          name,
          description: def.description,
          parameters: def.inputSchema as Record<string, unknown>,
        },
      })
    }
  }
  return specs
}

setDynamicToolSpecsProvider(getMcpToolSpecsForDeclaration)

export const ensureMcpDeclarationProvider = (): void => {
  setDynamicToolSpecsProvider(getMcpToolSpecsForDeclaration)
}

const resolveDynamicTool = (name: string): { serverId: string; toolName: string } | null => {
  for (const live of liveServers.values()) {
    const original = live.originalNames.get(name)
    if (original !== undefined) {
      return { serverId: live.serverId, toolName: original }
    }
  }
  return null
}

export const executeDynamicToolHardened = async (
  name: string,
  input: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecuteResult> => {
  const def = getToolDefinition(name)
  const limitMs = ((def?.timeout ?? 30_000) as number) * 1.5
  return runWithTimeoutFence(
    name,
    limitMs,
    async (signal) => {
      const resolved = resolveDynamicTool(name)
      if (!resolved) {
        return {
          ok: false,
          summary: 'MCP tool unavailable',
          output: `Tool "${name}" is no longer connected (its MCP server was disabled or removed). Do not retry it; use tool_list_available to see what is currently available.`,
          reason: 'unavailable',
        }
      }
      const live = liveServers.get(resolved.serverId)
      if (!live?.session) {
        return {
          ok: false,
          summary: 'MCP server not connected',
          output: `The MCP server for "${name}" is not connected${live?.lastError ? ` (last error: ${live.lastError})` : ''}. Do not retry blindly; tell the user the server needs attention in Settings → Plugins.`,
          reason: 'unavailable',
        }
      }
      const startedAt = Date.now()
      const result = await live.session.call(resolved.toolName, input, signal)
      toolMetrics.record({
        tool: name,
        ok: result.ok,
        ms: Date.now() - startedAt,
        cancelled: !result.ok && signal.aborted,
        at: Date.now(),
      })
      if (!result.ok) {
        return {
          ok: false,
          summary: `MCP call failed: ${(result.text || 'the server reported an error').slice(0, 100)}`,
          output: result.text || 'The MCP server reported an error without details.',
          reason: 'provider_error',
        }
      }
      return {
        ok: true,
        summary: (result.text || 'MCP tool result').slice(0, 80),
        output: result.text || '(the tool returned an empty result)',
        ...(result.images && result.images.length > 0
          ? {
              imageBlocks: result.images.slice(0, 4).map((image) => ({
                url: `data:${image.mimeType};base64,${image.data}`,
                prompt: `MCP tool result: ${name}`,
              })),
            }
          : {}),
      }
    },
    context.signal
  )
}

export type McpServerDiagnostics = {
  serverId: string
  connected: boolean
  tools: number
  negotiatedVersion?: string
  sessionId?: string
  lastError?: string
  connectedAt?: number
}

export const mcpDiagnostics = (): McpServerDiagnostics[] =>
  [...liveServers.values()].map((live) => ({
    serverId: live.serverId,
    connected: Boolean(live.session),
    tools: live.toolNames.length,
    ...(live.session
      ? { negotiatedVersion: live.session.negotiatedVersion, sessionId: live.session.sessionId, connectedAt: live.connectedAt }
      : { lastError: live.lastError }),
  }))
