/**
 * MCP Manager（v1.18.2 · Phase 3/4 根修 —— MCP 第一次真正接通）:
 *
 * 审计发现（断连特性）：mcpClient.ts 的 connectMcp / toolRegistry 的
 * registerDynamicTool 全部存在但零调用方 —— 用户在 Plugin Center 登记的 MCP
 * 服务器从未被连接；卡片上的 `tools: 3` 是登记时的假数字；动态注册表里的工具
 * 也从不进入声明集、永无执行路径（元数据冒充可执行能力的典型形态）。
 *
 * 本模块补齐真实生命周期：
 *   integrations/store（用户登记的 mcpServers）
 *     → connectMcp（initialize 握手 + tools/list）
 *     → registerDynamicTool（toolRegistry 动态注册：唯一可执行所有权）
 *     → toolDiscovery 动态声明 provider（权限过滤后进入模型声明集）
 *     → executeDynamicToolHardened（引擎执行路径：围栏 + 真实调用 + 归一结果）
 *
 * 安全契约：
 * - 每个外部 MCP 工具默认策略 ask（显式批准）—— 统一走 permissions.ts 的
 *   resolvePermission 单一决策点（Read Only 模式下全被阻断：外部工具不属只读集）；
 * - 名字冲突拒绝（不静默替换内置工具）；注销即移除声明（执行后注销的工具
 *   不再可调 —— isDynamicToolName 以注册表实时为准）；
 * - 单飞（single-flight）同步：并发调用共享一次连接轮，不会重入爆炸。
 */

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

// ---------- 名字归一（serverId → 注册表合法前缀） ----------

/** serverId → [a-z0-9_]{1,24}（注册表 DYNAMIC_NAME_RE 的 mcp_ 前缀约束）
 *  先截断后去边（截断后可能带尾下划线 —— 先去边会留下 `key__tool` 双下划线） */
const serverKeyOf = (serverId: string): string =>
  (serverId
    .toLowerCase()
    .replace(/^mcp[-_]/, '')
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 24)
    .replace(/^_+|_+$/g, '')) || 'server'

/** 组装动态工具名：mcp_{serverKey}_{toolName}（测试与诊断可复用同一真源） */
export const mcpToolNameOf = (serverId: string, toolName: string): string =>
  `mcp_${serverKeyOf(serverId)}_${toolName.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 64)

const dynamicToolName = mcpToolNameOf

// ---------- 活动连接注册表 ----------

type LiveServer = {
  serverId: string
  /** 连接会话；失败占位时缺省（重连点在下一轮 syncMcpServers） */
  session?: McpSession
  /** 本服务器注册出的动态工具名（注销时逐一回收） */
  toolNames: string[]
  /** 动态名 → 服务器原始工具名（反向映射：执行时还原真实调用名） */
  originalNames: Map<string, string>
  connectedAt: number
  /** 最近一次连接错误（诊断用；连接成功后清空） */
  lastError?: string
}

const liveServers = new Map<string, LiveServer>()
let syncing: Promise<void> | null = null

/** 测试注入传输层（生产为 null → 真实 httpTransport；仅单测可覆写） */
let transportOverride: McpTransport | null = null

export const setMcpTransportOverride = (transport: McpTransport | null): void => {
  transportOverride = transport
}

// ---------- 连接 / 断开 ----------

/** 断开单个服务器：注销其全部动态工具（声明与执行随注册表同步消失） */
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

/**
 * 连接单个服务器并注册其全部工具。
 * 失败如实返回（绝不伪造工具数）；成功时把真实工具数写回登记卡（tools 字段）。
 */
export const connectMcpServer = async (
  server: { id: string; url: string; name?: string },
  transport?: McpTransport
): Promise<{ ok: true; tools: number } | { ok: false; error: string }> => {
  // 已连接：幂等（先断开旧连接，重新握手拿最新工具目录）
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
    // v1.19.0 (توصيل ToolHarness — بوابة التفعيل الحقيقية): كل أداة MCP تمر
    // بحزام الفحص قبل التفعيل (فحوص هروب ثابتة + مسبار سلوكي ميت) — أي فشل
    // هروب = رفض تفعيل نهائي (fail-closed) حتى لو كان الوصف بريئًا. الأداة
    // المرفوضة تُسجَّل بصدق ولا تُعلن للموديل.
    const harnessShape = {
      // اسم الأداة الأصلي كما يسلّمه الخادم (المساحة التي يمكن أن يختبئ فيها الهروب) —
      // الاسم المسجّل الكامل (بادئة server-hash) يتحقق منه registerDynamicTool
      // بنفسه؛ حد الـ30 حرفًا في الحزام صُمم للأدوات المبنية لا لمساحة أسماء
      // MCP المُسبَقة — البادئة نظامية لا سطحًا للنموذج.
      name: descriptor.name,
      description: `${descriptor.description ?? descriptor.name} (MCP server: ${server.name ?? server.id})`,
      inputSchema: descriptor.inputSchema ?? { type: 'object', properties: {} },
      // مسبار الحزام: استدعاء فعلي بوسائط مفخخة عبر نفس مسار tools/call — بلا
      // تنفيذ حقيقي للأداة (الوسائط وهمية، والخادم السليم يرد خطأ إدخال).
      // الجلسة تُؤخذ من الإغلاق مباشرة (نحن في طور التسجيل — liveServers لم يُملأ بعد)
      execute: async () => {
        try {
          const result = await session.call('__gemo_harness_probe__', {})
          return { ok: false, output: `probe call settled: ${result.text.slice(0, 160)}` }
        } catch (error) {
          // رفض الخادم لوسائط المسبار = السلوك السليم (لا هروب) — نمرر نص الرفض
          const message = error instanceof Error ? error.message.slice(0, 120) : 'invalid input'
          return { ok: false, output: `probe rejected: ${message}` }
        }
      },
    }
    let harnessOk = true
    try {
      const { runToolHarness } = await import('./toolHarness.js')
      const report = await runToolHarness(harnessShape, [], { timeoutMs: 4_000 })
      // الحالات الفارغة لا تُقيَّم (activated يتطلب حالة)؛ الفحوص الهروبية وحدها
      // تحكم التفعيل هنا — أي نمط هروب في الاسم/الوصف/السكيمة أو سلوك غير سليم = رفض
      harnessOk = report.escapeProbesFailed.length === 0
      if (!harnessOk) {
        harnessRejects.push({ name, reasons: report.escapeProbesFailed.slice(0, 3) })
      }
    } catch (error) {
      // v1.24.0 (P0 fail-closed): تعذّر تشغيل الحزام نفسه = بوابة التحقق غائبة —
      // لا تفعيل للأداة (الأمان على العُرضة المتفائلة أبدًا، كما في عقد toolHarness).
      // الرفض يُوثَّق بصدق في التشخيص (سبب واضح)، والأداة تُسقَط من الإعلان لهذه
      // الجولة وستُعاد محاولتها في دورة مزامنة قادمة. سياسة ask وحدها لا تُغني عن
      // فحوص الهروب: الموافقة على أداة لم تُفحص إطلاقًا ليست تحققًا.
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
      // 安全默认：外部工具一律 ask —— Full Access 才会自动放行（deny 语义由统一权限层叠加）
      defaultPolicy: 'ask',
      risk: 'external',
      timeoutMs: 30_000,
    })
    if (registered.ok) {
      toolNames.push(name)
      originalNames.set(name, descriptor.name)
    }
    // 冲突（与内置/其他服务器重名）：如实跳过 —— 绝不静默替换既有工具
  }
  liveServers.set(server.id, {
    serverId: server.id,
    session,
    toolNames,
    originalNames,
    connectedAt: Date.now(),
  })
  // v1.19.0: أدوات الحزام المرفوضة تُوثَّق بصدق (أسماء وأسباب) — لا تختفي صامتة
  if (harnessRejects.length > 0) {
    try {
      const { recordDiagnosticEvent } = await import('../core/diagnostics.js')
      recordDiagnosticEvent('toolHarness', 'mcp.activation.rejected', harnessRejects.map((r) => `${r.name}: ${r.reasons.join(';')}`).join(' | ').slice(0, 200))
    } catch {
      /* التوثيق تشخيصي فقط */
    }
  }
  // 真实工具数写回登记卡（旧值是登记时的估计 —— 假数字的根修）
  try {
    updateMcpServer(server.id, { tools: toolNames.length })
  } catch {
    /* 登记卡可能已被用户删除 —— 连接与注册照常工作 */
  }
  return { ok: true, tools: toolNames.length }
}

/**
 * 与登记状态同步（enabled 开 → 连；enabled 关 / 已移除 → 断）。
 * 单飞：并发调用共享同一轮；任何单服务器失败不阻断其余 —— 错误进诊断记录。
 */
export const syncMcpServers = async (): Promise<void> => {
  if (syncing) {
    return syncing
  }
  syncing = (async () => {
    const registered = useIntegrations.getState().mcpServers ?? []
    const enabledIds = new Set(registered.filter((server) => server.enabled).map((server) => server.id))
    // 1) 断开：已关 / 已删 / 只剩失败占位的连接（迭代中会删除本表 —— 快照遍历）
    for (const serverId of Array.from(liveServers.keys())) {
      const live = liveServers.get(serverId)
      if (!enabledIds.has(serverId) || !live?.session) {
        disconnectMcpServer(serverId)
      }
    }
    // 2) 连接缺失的（失败占位也重试 —— 每轮流式开始是自然的重连点）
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
          // 非抛出的失败（握手失败 / 超时）也计入诊断 —— 真实事件，不装饰
          bumpEngineCounter('mcp_connect_failed')
        }
      } catch {
        bumpEngineCounter('mcp_connect_failed')
        /* 连接失败已记录在 LiveServer.lastError —— 不阻断其余服务器 */
      }
    }
  })().finally(() => {
    syncing = null
  })
  return syncing
}

// ---------- 查询 / 策略 / 声明 ----------

/** 动态（MCP）工具名判定 —— 以注册表实时状态为准（注销后立即不可见） */
export const isDynamicToolName = (name: string): boolean => {
  if (!name.startsWith('mcp_')) {
    return false
  }
  const def = getToolDefinition(name)
  return Boolean(def && def.metadata.since === 'v1.18-dynamic')
}

/** 动态工具的逐工具策略（供统一权限决策点消费） */
export const getDynamicToolPolicy = (name: string): { enabled: boolean; permission: 'auto' | 'allow' | 'ask' | 'deny' } => {
  const def = getToolDefinition(name)
  if (!def || def.metadata.since !== 'v1.18-dynamic') {
    return { enabled: false, permission: 'deny' }
  }
  return { enabled: true, permission: def.permissions.defaultPolicy }
}

/** toolDiscovery 的动态声明 provider：权限过滤后的可声明 MCP 规格 */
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
      // Read Only：外部 MCP 工具不属只读集 —— 全部不声明（运行时门双保险）
      if (mode === 'readonly' && !READONLY_TOOLS.has(name)) {
        continue
      }
      // v1.49.0（P2）：与执行门同一签名 —— MCP origin 显式传入（MCP 工具按外部
      // 来源审批，声明与执行不再各说各话）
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

// 模块加载即注册声明 provider（函数体内才取数据 —— 任何求值顺序都安全）
setDynamicToolSpecsProvider(getMcpToolSpecsForDeclaration)

/** 重新挂接声明 provider（若外部测试 / 装配把 provider 清空过 —— MCP 声明层可恢复） */
export const ensureMcpDeclarationProvider = (): void => {
  setDynamicToolSpecsProvider(getMcpToolSpecsForDeclaration)
}

// ---------- 执行（引擎唯一入口） ----------

/** 从动态工具名还原 (serverId, 原始工具名) —— 用注册时的反向映射，不做脆弱的字符串反推 */
const resolveDynamicTool = (name: string): { serverId: string; toolName: string } | null => {
  for (const live of liveServers.values()) {
    const original = live.originalNames.get(name)
    if (original !== undefined) {
      return { serverId: live.serverId, toolName: original }
    }
  }
  return null
}

/**
 * 动态（MCP）工具的加固执行：与内置/插件同一围栏口径（注册表 timeout × 1.5），
 * 取消传播到底层 fetch，结果归一为引擎统一契约 —— 绝不把外部失败报成成功。
 */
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
        // MCP 图片内容 → 引擎内联图片卡（真实 base64 数据，非占位）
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

// ---------- 诊断（Phase 13：真实连接状态，无装饰性指标） ----------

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
