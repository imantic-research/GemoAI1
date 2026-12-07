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
  inputSchema: Record<string, unknown>
  outputSchema: { type: string; fields: Record<string, string> }
  permissions: {
    defaultPolicy: ToolPermission
    risk: ToolRisk
    readonly: boolean
  }
  timeout: number
  errorHandling: {
    retryable: boolean
    onTimeout: 'fail' | 'abort'
    unifiedResult: boolean
  }
  metadata: {
    version: string
    since: string
    streaming: boolean
    mcpCompatible: boolean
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

export const getToolDefinition = (name: string): ToolDefinition | undefined => registry.get(name) ?? dynamicRegistry.get(name)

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

