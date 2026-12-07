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
  skill_save: 'context',
  skill_list: 'context',
}

const RISK_OF: Record<string, { defaultPolicy: ToolPermission; risk: ToolRisk }> = {
  web_search: { defaultPolicy: 'auto', risk: 'readonly' },
  read_link: { defaultPolicy: 'auto', risk: 'readonly' },
  web_download: { defaultPolicy: 'auto', risk: 'write' },
  image_generate: { defaultPolicy: 'auto', risk: 'generate' },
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
  edit_file: { defaultPolicy: 'ask', risk: 'write' },
  delete_file: { defaultPolicy: 'ask', risk: 'destructive' },
  move_file: { defaultPolicy: 'allow', risk: 'write' },
  copy_file: { defaultPolicy: 'allow', risk: 'write' },
  create_directory: { defaultPolicy: 'allow', risk: 'write' },
  file_metadata: { defaultPolicy: 'auto', risk: 'readonly' },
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
  skill_save: { defaultPolicy: 'allow', risk: 'write' },
  skill_list: { defaultPolicy: 'auto', risk: 'readonly' },
}

const TIMEOUT_OF: Record<string, number> = {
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
  preview_run: 60_000,
  semantic_search: 8_000,
  skill_save: 3_000,
  skill_list: 3_000,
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


const registry = new Map<string, ToolDefinition>()

const syncRegistry = () => {
  for (const name of AGENT_TOOL_ORDER) {
    if (!registry.has(name)) {
      registry.set(name, buildDefinition(name))
    }
  }
  for (const name of ['tool_search', 'tool_describe', 'tool_list_available'] as const) {
    if (!registry.has(name)) {
      registry.set(name, buildDefinition(name))
    }
  }
  if (!registry.has('agent_delegate')) {
    const alias = buildDefinition('agent_delegate')
    registry.set('agent_delegate', { ...alias, id: 'builtin:agent_delegate' })
  }
}
syncRegistry()

// searchToolDefinitions / toolsByCategory / toolCount / toMcpToolDescriptor /

/** 按名取定义（围栏超时档位读取的唯一真实消费）— v1.18: موحدة (مدمجة ثم ديناميكية) */
export const getToolDefinition = (name: string): ToolDefinition | undefined => registry.get(name) ?? dynamicRegistry.get(name)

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


