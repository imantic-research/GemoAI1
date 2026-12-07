/**
 * Tool Registry（v9.7.0 · 统一工具注册表 —— 用户规格的中心化实现）：
 * 每个内置工具拥有完整声明：id / name / description / category / inputSchema /
 * outputSchema / execute / validate / permissions / timeout / errorHandling / metadata。
 *
 * 单一事实源原则（不重复既有系统）：
 * - name / description / inputSchema 直接取自 tools.ts 的 TOOL_SPECS（声明即 schema）；
 * - execute 委托 executeAgentTool（唯一执行路径 —— 内置 13 + 扩展 26 都走它）；
 * - validate 委托 toolSchema.ts 的 validateToolInput（与引擎执行前校验同一实现）；
 * - Registry 在此之上补齐 category / permissions / timeout / errorHandling / metadata，
 *   并提供注册、发现、检索、分类、启停、兼容性与权限的统一 API。
 */

import { AGENT_TOOL_ORDER, TOOL_SPECS } from './tools.js'
import { EXTENDED_TOOL_NAMES } from './toolExecutors.js'
import { READONLY_TOOLS } from './permissions.js'
import { type ToolPermission } from '../integrations/store.js'
import type { BuiltinToolName } from './types.js'

// ---------- 类别 ----------

export type ToolCategory =
  | 'research'
  | 'filesystem'
  | 'code'
  | 'execution'
  | 'image'
  | 'gif'
  | 'memory'
  | 'context'
  | 'network'
  | 'delegation'

export const TOOL_CATEGORIES: readonly ToolCategory[] = [
  'research',
  'filesystem',
  'code',
  'execution',
  'image',
  'gif',
  'memory',
  'context',
  'network',
  'delegation',
]

// ---------- 完整工具定义 ----------

export type ToolRisk = 'readonly' | 'write' | 'generate' | 'destructive' | 'external'

export type ToolDefinition = {
  id: string
  name: string
  description: string
  category: ToolCategory
  /** 输入 JSON Schema（与 OpenAI 声明同源） */
  inputSchema: Record<string, unknown>
  /** 输出结构说明（人读 + 机器可解析的形状约定） */
  outputSchema: { type: string; fields: Record<string, string> }
  /** 权限：默认策略 + 风险级别 + 是否只读 */
  permissions: {
    defaultPolicy: ToolPermission
    risk: ToolRisk
    readonly: boolean
  }
  /** 超时（毫秒；引擎层的软约束参考） */
  timeout: number
  /** 错误处理策略 */
  errorHandling: {
    /** 失败是否可重试（幂等只读 = 可；写入/生成 = 由模型决定新参数） */
    retryable: boolean
    /** 超时行为 */
    onTimeout: 'fail' | 'abort'
    /** 结果回传模型前是否包装统一契约（toolResult.ts） */
    unifiedResult: boolean
  }
  metadata: {
    version: string
    since: string
    /** 是否支持流式（执行中的步骤卡即流式呈现） */
    streaming: boolean
    /** MCP 兼容性：以 function schema 暴露给 MCP 客户端的可行性 */
    mcpCompatible: boolean
    /** 浏览器沙箱内执行（无服务器依赖） */
    sandboxOnly: boolean
  }
}

const CATEGORY_OF: Record<string, ToolCategory> = {
  web_search: 'research',
  read_link: 'research',
  web_download: 'network',
  image_generate: 'image',
  python_run: 'execution',
  write_file: 'filesystem',
  run_js: 'execution',
  list_project_files: 'filesystem',
  read_project_file: 'filesystem',
  delegate_task: 'delegation',
  agent_delegate: 'delegation',
  tool_search: 'context',
  tool_describe: 'context',
  tool_list_available: 'context',
  edit_file: 'filesystem',
  delete_file: 'filesystem',
  move_file: 'filesystem',
  copy_file: 'filesystem',
  create_directory: 'filesystem',
  file_metadata: 'filesystem',
  // ---------- v1.16.0 ZIP 检查 ----------
  zip_inspect: 'filesystem',
  search_files: 'filesystem',
  apply_patch: 'filesystem',
  code_analysis: 'code',
  run_tests: 'code',
  image_edit: 'image',
  image_analyze: 'image',
  image_upscale: 'image',
  image_variation: 'image',
  image_export: 'image',
  gif_generate: 'gif',
  gif_assemble: 'gif',
  gif_extract_frames: 'gif',
  gif_edit: 'gif',
  gif_optimize: 'gif',
  gif_preview: 'gif',
  gif_export: 'gif',
  memory_save: 'memory',
  memory_search: 'memory',
  compact_context: 'context',
  api_request: 'network',
  // ---------- v9.7.2 ----------
  preview_run: 'execution',
  semantic_search: 'context',
  // ---------- v9.7.3 自我进化 ----------
  skill_save: 'context',
  skill_list: 'context',
}

const RISK_OF: Record<string, { defaultPolicy: ToolPermission; risk: ToolRisk }> = {
  web_search: { defaultPolicy: 'auto', risk: 'readonly' },
  read_link: { defaultPolicy: 'auto', risk: 'readonly' },
  web_download: { defaultPolicy: 'auto', risk: 'write' },
  // v9.7.5：画图默认直接执行（用户明确要求启用高质量生图；guarded/ask_all 模式仍会拦截）
  image_generate: { defaultPolicy: 'auto', risk: 'generate' },
  // v1.49.0（P1 — سجل واحد لا جدولان）：python_run / run_js / preview_run /
  // run_tests كانت موسومة readonly رغم أن permissions.ts (v1.18.4.1) أعادت
  // تصنيفها صراحة كأدوات «تنفيذ» (الشبكة/الأثر الجانبي أهم من فيزياء الـsandbox).
  // risk هنا الآن ميتاداتا صادقة فقط (defaultPolicy الحقيقي يبقى في integrations).
  python_run: { defaultPolicy: 'auto', risk: 'generate' },
  write_file: { defaultPolicy: 'allow', risk: 'write' },
  run_js: { defaultPolicy: 'auto', risk: 'generate' },
  list_project_files: { defaultPolicy: 'auto', risk: 'readonly' },
  read_project_file: { defaultPolicy: 'auto', risk: 'readonly' },
  delegate_task: { defaultPolicy: 'allow', risk: 'generate' },
  agent_delegate: { defaultPolicy: 'allow', risk: 'generate' },
  tool_search: { defaultPolicy: 'auto', risk: 'readonly' },
  tool_describe: { defaultPolicy: 'auto', risk: 'readonly' },
  tool_list_available: { defaultPolicy: 'auto', risk: 'readonly' },
  // v9.7.5：Diff 专属权限 —— 修改已有文件（edit_file / apply_patch）默认需要用户确认，
  // 不再静默直跑（用户反馈「Diff 总是 Full Access」）；需要无人值守可在 Tools 里改 allow/auto。
  edit_file: { defaultPolicy: 'ask', risk: 'write' },
  delete_file: { defaultPolicy: 'ask', risk: 'destructive' },
  move_file: { defaultPolicy: 'allow', risk: 'write' },
  copy_file: { defaultPolicy: 'allow', risk: 'write' },
  create_directory: { defaultPolicy: 'allow', risk: 'write' },
  file_metadata: { defaultPolicy: 'auto', risk: 'readonly' },
  // ---------- v1.16.0 ZIP 检查（只读盘点，无副作用） ----------
  zip_inspect: { defaultPolicy: 'auto', risk: 'readonly' },
  search_files: { defaultPolicy: 'auto', risk: 'readonly' },
  apply_patch: { defaultPolicy: 'ask', risk: 'write' },
  code_analysis: { defaultPolicy: 'auto', risk: 'readonly' },
  run_tests: { defaultPolicy: 'auto', risk: 'generate' },
  image_edit: { defaultPolicy: 'allow', risk: 'generate' },
  image_analyze: { defaultPolicy: 'auto', risk: 'readonly' },
  image_upscale: { defaultPolicy: 'allow', risk: 'generate' },
  image_variation: { defaultPolicy: 'allow', risk: 'generate' },
  image_export: { defaultPolicy: 'allow', risk: 'write' },
  gif_generate: { defaultPolicy: 'allow', risk: 'generate' },
  gif_assemble: { defaultPolicy: 'allow', risk: 'generate' },
  gif_extract_frames: { defaultPolicy: 'auto', risk: 'readonly' },
  gif_edit: { defaultPolicy: 'allow', risk: 'generate' },
  gif_optimize: { defaultPolicy: 'allow', risk: 'generate' },
  gif_preview: { defaultPolicy: 'auto', risk: 'readonly' },
  gif_export: { defaultPolicy: 'allow', risk: 'write' },
  memory_save: { defaultPolicy: 'allow', risk: 'write' },
  memory_search: { defaultPolicy: 'auto', risk: 'readonly' },
  compact_context: { defaultPolicy: 'auto', risk: 'readonly' },
  api_request: { defaultPolicy: 'ask', risk: 'external' },
  // ---------- v9.7.2 ----------
  preview_run: { defaultPolicy: 'auto', risk: 'generate' },
  semantic_search: { defaultPolicy: 'auto', risk: 'readonly' },
  // ---------- v9.7.3 自我进化（本地技能库读写；敏感串拦截在 skills 层） ----------
  skill_save: { defaultPolicy: 'allow', risk: 'write' },
  skill_list: { defaultPolicy: 'auto', risk: 'readonly' },
}

const TIMEOUT_OF: Record<string, number> = {
  // v1.1.0 根因修复（围栏 vs 内部真实耗时）：围栏超时 = 值 × 1.5（store.ts）。
  //  - web_search 的「稀疏结果重试」会跑第二轮完整 12s 搜索 → 内部最坏 ~24s，
  //    15s 围栏恰好在重试生效时掐断 —— 提到 30s；
  //  - read_link 的直连 12s + r.jina.ai 代理 12s 兜底 = 最坏 24s → 30s；
  //  - preview_run 内部硬定时 26s + 视觉分析 30s = 最坏 56s，30s 围栏会把
  //    一次成功的运行（页面已起、截图已拍）整体作废报 timed out → 60s。
  web_search: 30_000,
  read_link: 30_000,
  web_download: 15_000,
  image_generate: 90_000,
  python_run: 30_000,
  write_file: 10_000,
  run_js: 10_000,
  list_project_files: 5_000,
  read_project_file: 8_000,
  delegate_task: 240_000,
  edit_file: 10_000,
  delete_file: 8_000,
  move_file: 10_000,
  copy_file: 15_000,
  create_directory: 8_000,
  file_metadata: 5_000,
  // v1.16.0：ZIP 检查（OPFS 树盘点 + 聚合，量级 ~2000 条目内 < 1s；留裕量）
  zip_inspect: 8_000,
  search_files: 15_000,
  apply_patch: 12_000,
  code_analysis: 20_000,
  run_tests: 12_000,
  image_edit: 20_000,
  image_analyze: 15_000,
  image_upscale: 25_000,
  image_variation: 15_000,
  image_export: 15_000,
  gif_generate: 60_000,
  gif_assemble: 60_000,
  gif_extract_frames: 30_000,
  gif_edit: 60_000,
  gif_optimize: 60_000,
  gif_preview: 20_000,
  gif_export: 15_000,
  memory_save: 3_000,
  memory_search: 3_000,
  compact_context: 5_000,
  api_request: 20_000,
  agent_delegate: 240_000,
  // v9.7.2：沙盒运行（加载 + 静默窗 + 截图）与语义检索（含建块）
  preview_run: 60_000,
  semantic_search: 8_000,
  // v9.7.3：本地技能库（同步读写）
  skill_save: 3_000,
  skill_list: 3_000,
  // v1.57.0（用户命令 «زيد قوي كل التولز الأساسية»）：此前这些工具吃 15s 默认档，
  // 远程沙盒 / 浏览器核验类在真实网络抖动下被围栏误杀（timed_out 假失败 →
  // 模型原地重试 → 用户看到「卡住」）。现在按各自内部真实最坏耗时显式定档：
  //  - remote_* 远程执行（网络往返 + 运行 + 输出回收）最坏 40s+ → 60s；
  //  - git_command 远程 Git 操作 → 30s；
  //  - browser_verify 起页 + 等待 + 截图 + 分析 → 45s；start_app 同级 → 30s；
  //  - 元工具（tool_search/describe/list_available）是纯内存查询 → 3s 快失败。
  remote_terminal: 60_000,
  remote_python: 60_000,
  remote_node: 60_000,
  git_command: 30_000,
  browser_verify: 45_000,
  start_app: 30_000,
  tool_search: 3_000,
  tool_describe: 3_000,
  tool_list_available: 3_000,
}

const OUTPUT_SHAPE = (category: ToolCategory): ToolDefinition['outputSchema'] => {
  const shapes: Record<ToolCategory, ToolDefinition['outputSchema']> = {
    research: { type: 'text', fields: { summary: 'hits count', output: 'numbered results with URLs' } },
    filesystem: { type: 'text + fileBlock?', fields: { summary: 'action result', output: 'details', fileBlock: 'updated file content' } },
    code: { type: 'text', fields: { summary: 'analysis/test verdict', output: 'report lines' } },
    execution: { type: 'text', fields: { summary: 'first output line', output: 'stdout + result' } },
    image: { type: 'text + imageBlocks', fields: { summary: 'image label', output: 'description for model', imageBlocks: 'inline image(s)' } },
    gif: { type: 'text + imageBlocks', fields: { summary: 'gif label + size', output: 'description for model', imageBlocks: 'animated gif' } },
    memory: { type: 'text', fields: { summary: 'match/save count', output: 'memory lines' } },
    context: { type: 'text', fields: { summary: 'action result', output: 'details' } },
    network: { type: 'text', fields: { summary: 'http status', output: 'body (capped)' } },
    delegation: { type: 'text + fileBlocks?', fields: { summary: 'subagent verdict', output: 'structured report' } },
  }
  return shapes[category]
}

const buildDefinition = (name: BuiltinToolName): ToolDefinition => {
  const spec = TOOL_SPECS[name]
  const risk = RISK_OF[name] ?? { defaultPolicy: 'allow' as ToolPermission, risk: 'write' as ToolRisk }
  const category = CATEGORY_OF[name] ?? 'context'
  return {
    id: `builtin:${name}`,
    name,
    description: spec.spec.function.description,
    category,
    inputSchema: spec.spec.function.parameters,
    outputSchema: OUTPUT_SHAPE(category),
    permissions: {
      defaultPolicy: risk.defaultPolicy,
      risk: risk.risk,
      readonly: READONLY_TOOLS.has(name),
    },
    timeout: TIMEOUT_OF[name] ?? 15_000,
    errorHandling: {
      retryable: risk.risk === 'readonly',
      onTimeout: 'fail',
      unifiedResult: true,
    },
    metadata: {
      version: '1.0.0',
      // v1.1.0 修复：skill_save / skill_list 实为 v9.7.3 引入 —— 旧档位笼统落在
      // EXTENDED_TOOL_NAMES 的 '9.7.0'（文件自身注释都标了这处失真）。
      since: EXTENDED_TOOL_NAMES.has(name)
        ? name === 'skill_save' || name === 'skill_list'
          ? '9.7.3'
          : '9.7.0'
        : name === 'preview_run' || name === 'semantic_search'
          ? '9.7.2'
          : name === 'agent_delegate'
            ? '9.7.1'
            : '9.6.4',
      streaming: true,
      mcpCompatible: true,
      sandboxOnly: true,
    },
  }
}

// ---------- 注册表（模块加载时从 TOOL_SPECS 全量注册；幂等） ----------

const registry = new Map<string, ToolDefinition>()

const syncRegistry = () => {
  for (const name of AGENT_TOOL_ORDER) {
    if (!registry.has(name)) {
      registry.set(name, buildDefinition(name))
    }
  }
  // v1.20.0（注册表审计 · Phase "Tool Registry Audit"）：元工具定义补全 ——
  // tool_search / tool_describe / tool_list_available 是真实内置工具（TOOL_SPECS
  // 全量声明 + executeAgentTool 真实执行），只是声明层由 getMetaToolSpecs 单独
  // 管理、不在 AGENT_TOOL_ORDER 里。旧注册表对它们返回 undefined：
  // getToolDefinition('tool_search') 落空、超时围栏拿不到档位（盲走默认）。
  // 现在注册完整定义（timeout 默认 15s × 1.5 围栏与旧行为数值一致 —— 零行为
  // 变化，只补真实身份）；声明行为不变（AGENT_TOOL_ORDER / getMetaToolSpecs 原样）。
  for (const name of ['tool_search', 'tool_describe', 'tool_list_available'] as const) {
    if (!registry.has(name)) {
      registry.set(name, buildDefinition(name))
    }
  }
  // v9.7.1：agent_delegate 别名注册（delegate_task 的双命名 —— 引擎两路都接；
  // 不进 AGENT_TOOL_ORDER，模型只声明 delegate_task 一个名字，不重复占 token）
  if (!registry.has('agent_delegate')) {
    const alias = buildDefinition('agent_delegate')
    registry.set('agent_delegate', { ...alias, id: 'builtin:agent_delegate' })
  }
}
syncRegistry()

// v1.6.0 死面删除（零消费方逐一验证）：registerTool / listToolDefinitions /
// searchToolDefinitions / toolsByCategory / toolCount / toMcpToolDescriptor /
// validateTool —— “Registry API” 只剩元数据 + 一个 getter 被真实使用。
// tool_search 用的是 toolDiscovery.ts 自己的检索器（独立实现），不是这里。
// 需要时再按 YAGNI 加回 —— 死代码不再承担“看起来统一”的职责。

/** 按名取定义（围栏超时档位读取的唯一真实消费）— v1.18: موحدة (مدمجة ثم ديناميكية) */
export const getToolDefinition = (name: string): ToolDefinition | undefined => registry.get(name) ?? dynamicRegistry.get(name)

// ---------- v1.18.0：التسجيل الحي（Dynamic Tool Registration — منظومة الأدوات الديناميكية）----------
/**
 * v1.6.0 حذف registerTool بوصفه واجهة ميتة (بدون مستهلك) — v1.18.0 يعيد إحياءها
 * بعقد حقيقي ومستهلكين فعليين: toolBuilder (أدوات مبنية) وmcpClient (أدوات MCP)،
 * وكلاهما يمر إجباريًا عبر toolHarness قبل التسجيل. الالتزامات:
 * 1. الأدوات المدمجة (syncRegistry) لا تُمس — الأدوات الديناميكية تعيش في خريطة
 *    منفصلة وتظهر عبر كل واجهات القراءة موحدةً معها (المصدر موثق في metadata.since='v1.18-dynamic').
 * 2. كل أداة ديناميكية تلزم بحقول source + runtimeRegistered (عقد ToolDefinitionV2).
 * 3. الاسم النظيف إلزامي، واصطدام مع مدمجة = رفض صريح (لا استبدال صامت).
 */

export type DynamicToolSource = 'mcp' | 'built'

export type DynamicToolRegistration = {
  name: string
  description: string
  category: ToolCategory
  inputSchema: Record<string, unknown>
  source: DynamicToolSource
  /** سياسة افتراضية صارمة: ask للخارجية (mcp) وallow للأدوات المبنية المحلية */
  defaultPolicy: ToolPermission
  risk: ToolRisk
  /** منفذها يعيش عند المالك (mcpClient/toolBuilder) — السجل يحمل الوصف فقط */
  timeoutMs?: number
}

const dynamicRegistry = new Map<string, ToolDefinition>()

const DYNAMIC_NAME_RE = /^(?:mcp_[a-z0-9_]{1,24}_[a-z][a-z0-9_]{1,40}|[a-z][a-z0-9_]{2,30})$/

export const registerDynamicTool = (reg: DynamicToolRegistration):
  | { ok: true; name: string }
  | { ok: false; error: 'collision' | 'bad_name' | 'bad_input' } => {
  if (!reg || !reg.name || !DYNAMIC_NAME_RE.test(reg.name)) {
    return { ok: false, error: 'bad_name' }
  }
  if (registry.has(reg.name) || dynamicRegistry.has(reg.name)) {
    // مدمجة أو ديناميكية قائمة = رفض (التسجيل الحي لا يستبدل صامتًا أبدًا)
    return { ok: false, error: 'collision' }
  }
  if (!reg.description || reg.description.length < 3) {
    return { ok: false, error: 'bad_input' }
  }
  const definition: ToolDefinition = {
    id: `${reg.source}:${reg.name}`,
    name: reg.name,
    description: reg.description,
    category: reg.category,
    inputSchema: reg.inputSchema,
    outputSchema: { type: 'text', fields: { output: 'dynamic tool result' } },
    permissions: {
      defaultPolicy: reg.defaultPolicy,
      risk: reg.risk,
      readonly: reg.risk === 'readonly',
    },
    timeout: reg.timeoutMs ?? 15_000,
    errorHandling: {
      retryable: reg.risk === 'readonly',
      onTimeout: 'fail',
      unifiedResult: true,
    },
    metadata: {
      version: '1.0.0',
      since: 'v1.18-dynamic',
      streaming: false,
      mcpCompatible: true,
      sandboxOnly: true,
    },
  }
  dynamicRegistry.set(reg.name, definition)
  return { ok: true, name: reg.name }
}

export const unregisterDynamicTool = (name: string): boolean => {
  // الأدوات المدمجة لا تُلغى من هنا أبدًا — فقط الديناميكية
  return dynamicRegistry.delete(name)
}

/** القراءة الموحدة بعد التسجيل الحي: نفس getToolDefinition (مدمجة أولًا ثم الديناميكية) */
export const getToolDefinitionUnified = getToolDefinition

export const listDynamicTools = (): ToolDefinition[] =>
  [...dynamicRegistry.values()].sort((a, b) => a.name.localeCompare(b.name))

export const isDynamicTool = (name: string): boolean => dynamicRegistry.has(name)

/** تعريف موحد (مدمجة + ديناميكية) — للعرض والتشخيص؛ المدمجة تسبق في النظام */
export const listAllToolDefinitions = (): ToolDefinition[] => {
  const merged = new Map<string, ToolDefinition>()
  for (const [name, def] of registry) {
    merged.set(name, def)
  }
  for (const [name, def] of dynamicRegistry) {
    merged.set(name, def)
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// v1.1.0 修复：删除 executeTool —— 零调用方的直通入口，且绕开 store.ts 的加固层
// （runWithTimeoutFence 超时围栏 + 瞬态重试）。“引擎唯一执行路径 executeAgentTool”
// 的直通反而制造了第二个能裸执行工具的入口（未来误接即失去超时强制）。
// 执行一律走 chat/store.ts 的 executeHardened → executeAgentTool。

// v1.1.1 死代码删除：isToolAvailable —— 零调用方，且只复述 resolvePermission
// 首个分支（enabled/deny）的语义（permissions.ts 的单一决策点已覆盖）。
