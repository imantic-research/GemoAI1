import type { OpenAIToolSpec } from '../api/openai.js'
import type { BuiltinToolName } from './types.js'
import { AGENT_TOOL_ORDER, TOOL_SPECS, toolAvailabilityGap, type ToolAvailability } from './tools.js'
import { getPluginToolSpecs } from './pluginTools.js'
import { getToolPolicy, isPluginEnabled } from '../integrations/store.js'

export type TaskDomain = 'research' | 'coding' | 'files' | 'data' | 'media' | 'general'

export const CHAT_CORE_TOOLS: readonly BuiltinToolName[] = [
  'web_search',
  'read_link',
  'api_request',
  'python_run',
  'run_js',
  'memory_search',
  'semantic_search',
]

export const CHAT_DELIVERY_TOOLS: readonly BuiltinToolName[] = [
  'write_file',
  'edit_file',
  'read_project_file',
]

const DOMAIN_CORE: Record<TaskDomain, readonly BuiltinToolName[]> = {
  research: ['web_search', 'read_link', 'api_request'],
  coding: [
    'python_run',
    'run_js',
    'web_search',
    'read_link',
    // الجولة 6: agent coding بلا list كان يخمّن المسارات (فشل read لملف غير موجود في الواقع)
    'list_project_files',
    'write_file',
    'edit_file',
    'read_project_file',
    'search_files',
    'run_tests',
    'semantic_search',
    'preview_run',
  ],
  files: [
    'write_file',
    'list_project_files',
    'read_project_file',
    'web_download',
    'edit_file',
    'move_file',
    'copy_file',
    'create_directory',
    'file_metadata',
    'search_files',
    'apply_patch',
    'semantic_search',
    'preview_run',
  ],
  // الجولة 6: data كانت تكتب بلا قراءة/سرد — تناقض (لا يمكن التحقق مما كُتب)
  data: ['python_run', 'run_js', 'list_project_files', 'read_project_file', 'write_file', 'api_request', 'semantic_search'],
  media: [
    'image_generate',
    'image_edit',
    'image_analyze',
    'image_upscale',
    'image_variation',
    'image_export',
    'gif_generate',
    'gif_preview',
    'web_search',
  ],
  general: ['web_search', 'read_link', 'python_run', 'write_file', 'list_project_files', 'memory_search', 'semantic_search'],
}

const DOMAIN_SIGNALS: Record<TaskDomain, readonly string[]> = {
  research: [
    'search', 'find out', 'look up', 'latest', 'news', 'research', 'who is', 'what happened',
    'current', 'today', 'this week', 'this month', 'this year', 'price of', 'release date',
    'compare', 'sources', 'citation', 'paper', 'article', 'بحث', 'أخبار', '最新', '查一下', '新闻',
  ],
  coding: [
    'code', 'function', 'bug', 'debug', 'script', 'python', 'javascript', 'typescript',
    'compile', 'error', 'stack trace', 'regex', 'refactor', 'unit test', 'api', 'endpoint',
    'algorithm', 'leetcod', 'كود', 'برمج', 'خطأ', '代码', '函数', '调试', '脚本',
  ],
  files: [
    'file', 'write a', 'save', 'download', 'document', 'html', 'css', 'website', 'web page',
    'landing page', 'build me', 'create a', 'make me', 'generate a report', 'resume', 'ppt',
    'slide', 'ملف', 'موقع', 'صمم', '文件', '网站', '简历', '报告',
  ],
  data: [
    'data', 'csv', 'json', 'analyze', 'analysis', 'chart', 'plot', 'statistics', 'calculate',
    'compute', 'sort', 'filter', 'excel', 'spreadsheet', 'dataset', 'visualize', 'بيانات',
    'حلل', 'احسب', '数据', '分析', '计算', '图表',
  ],
  media: [
    'image', 'picture', 'photo', 'draw', 'illustration', 'logo', 'icon', 'paint', 'render an',
    'generate an image', 'gif', 'animation', 'animated', 'upscale', 'crop', 'resize',
    'صورة', 'ارسم', 'شعار', 'صورة متحركة', 'صيغة', '图片', '画', '图像', '动图', '动画',
  ],
  general: [],
}

export const classifyTaskDomain = (question: string, recentContext = ''): TaskDomain => {
  const haystack = `${question}\n${recentContext}`.toLowerCase()
  let best: TaskDomain = 'general'
  let bestScore = 0
  for (const domain of Object.keys(DOMAIN_SIGNALS) as TaskDomain[]) {
    let score = 0
    for (const signal of DOMAIN_SIGNALS[domain]) {
      if (haystack.includes(signal)) {
        score += domain === 'research' ? 1.2 : 1
      }
    }
    if (score > bestScore) {
      best = domain
      bestScore = score
    }
  }
  return best
}

const enabledBuiltinTools = (): BuiltinToolName[] => {
  const result: BuiltinToolName[] = []
  for (const name of AGENT_TOOL_ORDER) {
    const spec = TOOL_SPECS[name]
    if (!spec) {
      continue
    }
    if (spec.pluginGate && !isPluginEnabled(spec.pluginGate)) {
      continue
    }
    const policy = getToolPolicy(name)
    if (!policy.enabled || policy.permission === 'deny') {
      continue
    }
    result.push(name)
  }
  return result
}

export type CatalogEntry = { name: string; description: string; kind: 'builtin' | 'plugin' }

export const buildToolCatalog = (): CatalogEntry[] => {
  const catalog: CatalogEntry[] = []
  for (const name of enabledBuiltinTools()) {
    const description = TOOL_SPECS[name]?.spec.function.description ?? ''
    catalog.push({ name, description: description.split('. ')[0] ?? description, kind: 'builtin' })
  }
  for (const spec of getPluginToolSpecs()) {
    catalog.push({
      name: spec.function.name,
      description: spec.function.description.split('. ')[0] ?? spec.function.description,
      kind: 'plugin',
    })
  }
  return catalog
}

type DiscoveryState = {
  promoted: Set<string>
  used: Set<string>
}

const DISCOVERY_SESSION_LIMIT = 32
const discoveryBySession = new Map<string, DiscoveryState>()

const discoveryOf = (sessionKey: string): DiscoveryState => {
  let state = discoveryBySession.get(sessionKey)
  if (!state) {
    if (discoveryBySession.size >= DISCOVERY_SESSION_LIMIT) {
      const oldest = discoveryBySession.keys().next().value
      if (oldest !== undefined) {
        discoveryBySession.delete(oldest)
      }
    }
    state = { promoted: new Set(), used: new Set() }
    discoveryBySession.set(sessionKey, state)
  }
  return state
}

const LEGACY_SESSION_KEY = '__default__'
const sessionKeyOf = (sessionKey: string | undefined): string =>
  sessionKey && sessionKey.trim() ? sessionKey : LEGACY_SESSION_KEY

export const resetToolDiscovery = (sessionKey?: string) => {
  const state = discoveryOf(sessionKeyOf(sessionKey))
  state.promoted.clear()
  state.used.clear()
}

export const clearToolDiscoverySession = (sessionKey?: string) => {
  discoveryBySession.delete(sessionKeyOf(sessionKey))
}

const promoteTools = (names: string[], sessionKey?: string) => {
  const state = discoveryOf(sessionKeyOf(sessionKey))
  for (const name of names) {
    state.promoted.add(name)
  }
}

export const noteToolUsage = (name: string, sessionKey?: string) => {
  if (name) {
    discoveryOf(sessionKeyOf(sessionKey)).used.add(name)
  }
}

export const getMetaToolSpecs = (): OpenAIToolSpec[] => [
  TOOL_SPECS.tool_search.spec,
  TOOL_SPECS.tool_describe.spec,
  TOOL_SPECS.tool_list_available.spec,
]

let dynamicToolSpecsProvider: (() => OpenAIToolSpec[]) | null = null

export const setDynamicToolSpecsProvider = (provider: (() => OpenAIToolSpec[]) | null) => {
  dynamicToolSpecsProvider = provider
}

/**
 * عقد الأدوات لكل مود (الجولة 4) — نقطة التخصيص الوحيدة لقائمة الأدوات:
 *   Chat → CHAT_CORE_TOOLS (+ CHAT_DELIVERY_TOOLS عند تفعيل الكتابة)
 *   Work/Agent → DOMAIN_CORE[domain] (النطاق يوسّع القائمة لا يبدّل المود)
 * إضافة أدوات مستقبلية (وقت/تاريخ، بحث مباشر، معلومات الجهاز، Google Drive،
 * Work، Student) = إضافة اسم للقائمة المناسبة هنا فقط دون لمس محرك التنفيذ.
 */
export const resolveToolListForMode = (
  mode: 'chat' | 'agent',
  options?: { domain?: TaskDomain; includeWriteTools?: boolean }
): { builtin: readonly BuiltinToolName[] } => {
  if (mode === 'chat') {
    return {
      builtin: options?.includeWriteTools
        ? [...CHAT_CORE_TOOLS, ...CHAT_DELIVERY_TOOLS]
        : CHAT_CORE_TOOLS,
    }
  }
  return { builtin: DOMAIN_CORE[options?.domain ?? 'general'] }
}

export const buildProgressiveTools = (
  domain: TaskDomain,
  policies: (tool: BuiltinToolName) => { enabled: boolean; permission: string },
  pluginTools: OpenAIToolSpec[],
  options?: {
    chatMode?: boolean
    sessionKey?: string
    availability?: ToolAvailability
    includeWriteTools?: boolean
  }
): OpenAIToolSpec[] => {
  const chatMode = options?.chatMode ?? false
  const includeWriteTools = options?.includeWriteTools ?? false
  const availability = options?.availability
  const discovery = discoveryOf(sessionKeyOf(options?.sessionKey))
  const declared = new Set<string>()
  const specs: OpenAIToolSpec[] = []
  const pushBuiltin = (name: BuiltinToolName) => {
    if (declared.has(name)) {
      return
    }
    const spec = TOOL_SPECS[name]
    if (!spec) {
      return
    }
    if (spec.pluginGate && !isPluginEnabled(spec.pluginGate)) {
      return
    }
    if (toolAvailabilityGap(name, availability)) {
      return
    }
    const policy = policies(name)
    if (!policy.enabled || policy.permission === 'deny') {
      return
    }
    specs.push(spec.spec)
    declared.add(name)
  }
  for (const name of resolveToolListForMode(chatMode ? 'chat' : 'agent', { domain, includeWriteTools }).builtin) {
    pushBuiltin(name)
  }
  for (const name of discovery.used) {
    if (name in TOOL_SPECS) {
      pushBuiltin(name as BuiltinToolName)
    }
  }
  for (const name of discovery.promoted) {
    if (name in TOOL_SPECS) {
      pushBuiltin(name as BuiltinToolName)
    }
  }
  for (const plugin of pluginTools) {
    if (!declared.has(plugin.function.name)) {
      specs.push(plugin)
      declared.add(plugin.function.name)
    }
  }
  if (!chatMode && dynamicToolSpecsProvider) {
    for (const dynamic of dynamicToolSpecsProvider()) {
      if (!declared.has(dynamic.function.name)) {
        specs.push(dynamic)
        declared.add(dynamic.function.name)
      }
    }
  }
  for (const meta of getMetaToolSpecs()) {
    if (!declared.has(meta.function.name)) {
      specs.push(meta)
      declared.add(meta.function.name)
    }
  }
  return specs
}

const scoreEntry = (entry: CatalogEntry, query: string): number => {
  const q = query.toLowerCase().trim()
  if (!q) {
    return 0
  }
  const name = entry.name.toLowerCase()
  const desc = entry.description.toLowerCase()
  let score = 0
  for (const token of q.split(/[\s,]+/)) {
    if (!token) {
      continue
    }
    if (name.includes(token)) {
      score += 3
    } else if (name.includes(token.replace(/s$/, ''))) {
      score += 2
    }
    if (desc.includes(token)) {
      score += 1
    }
  }
  return score
}

export type MetaToolResult = { ok: boolean; summary: string; output: string }

export const runToolSearch = (query: string, sessionKey?: string): MetaToolResult => {
  const catalog = buildToolCatalog()
  const q = query.trim()
  if (!q) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty search query.' }
  }
  const matches = catalog
    .map((entry) => ({ entry, score: scoreEntry(entry, q) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((item) => item.entry)
  if (matches.length === 0) {
    return {
      ok: true,
      summary: `No tools match "${q.slice(0, 40)}"`,
      output: `No available tool matches "${q}". Available tools: ${catalog.map((e) => e.name).join(', ')}.`,
    }
  }
  promoteTools(matches.map((entry) => entry.name), sessionKey)
  const lines = matches.map((entry) => `- ${entry.name} (${entry.kind}): ${entry.description}`)
  return {
    ok: true,
    summary: `${matches.length} tool(s) activated`,
    output: [
      `Tool search for "${q}" found ${matches.length} match(es). They are now ACTIVE and callable in your next tool calls:`,
      ...lines,
      'Call them directly — no need to describe them first.',
    ].join('\n'),
  }
}

export const runToolDescribe = (name: string, sessionKey?: string): MetaToolResult => {
  const clean = name.trim()
  const catalog = buildToolCatalog()
  const entry = catalog.find((item) => item.name === clean)
  if (!entry) {
    return {
      ok: false,
      summary: 'Unknown tool',
      output: `Tool "${clean}" is not available. Use tool_list_available to see all tools.`,
    }
  }
  promoteTools([clean], sessionKey)
  const full =
    clean in TOOL_SPECS
      ? JSON.stringify(TOOL_SPECS[clean as BuiltinToolName].spec.function.parameters, null, 2)
      : JSON.stringify(
          getPluginToolSpecs().find((spec) => spec.function.name === clean)?.function.parameters ?? {},
          null,
          2
        )
  return {
    ok: true,
    summary: `${clean} schema`,
    output: `Tool "${clean}" is now ACTIVE and callable.\n\nInput schema:\n${full}\n\nDescription: ${entry.description}.`,
  }
}

export const runToolListAvailable = (): MetaToolResult => {
  const catalog = buildToolCatalog()
  const builtin = catalog.filter((entry) => entry.kind === 'builtin')
  const plugin = catalog.filter((entry) => entry.kind === 'plugin')
  const fmt = (entries: CatalogEntry[]) => entries.map((entry) => `- ${entry.name}: ${entry.description}`).join('\n')
  const output = [
    `Available tools in this workspace (${catalog.length} total):`,
    '',
    `Built-in (${builtin.length}):`,
    fmt(builtin),
    ...(plugin.length > 0 ? ['', `Connected plugins (${plugin.length}):`, fmt(plugin)] : []),
    '',
    'Use tool_search with keywords, or tool_describe with an exact name, to activate any of them.',
  ].join('\n')
  return { ok: true, summary: `${catalog.length} tools available`, output }
}
