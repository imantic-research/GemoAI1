import type { OpenAIToolSpec } from '../api/openai.js'
import type { BuiltinToolName } from './types.js'
import { AGENT_TOOL_ORDER, TOOL_SPECS, toolAvailabilityGap, type ToolAvailability } from './tools.js'
import { getPluginToolSpecs } from './pluginTools.js'
import { getToolPolicy, isPluginEnabled } from '../integrations/store.js'

/**
 * Tool Discovery & Context Efficiency（v1.0.9 Adaptive Tool Declaration）
 *
 * 根因修复（用户实测：模型响应慢、token 消耗不专业）：v1.0.1 起本模块名不符实 ——
 * 「渐进式声明」实际声明全部 40+ 工具 schema（≈6,300 token）且普通对话也携带，
 * 每条消息（哪怕一句问候）固定计费 ~10K prompt token，模型注意力还被 44 个无关
 * schema 稀释。现代 agent 引擎（Claude Code ToolSearch / OpenAI function-calling
 * 最佳实践）的核心做法恰恰是：声明集 = 任务域核心 + 实际用过的 + 可检索的长尾。
 *
 * v1.0.9 三层声明（全部能力仍 100% 可达，只是不再为每条消息全额预付）：
 * 1. 普通对话（chat 模式）：轻量只读核心 7 件 + 元工具 —— 聊天场景不预付
 *    写盘 / 图像 / GIF / 预览全家桶 schema；
 * 2. Agent 首轮：任务域核心（10–14 件）+ 元工具；
 * 3. Agent 后续轮：域核心 + 本任务实际调用过的工具 + 元工具晋升命中的工具
 *    —— 声明集单调增长且字节序稳定（服务商前缀缓存友好）。
 *
 * 安全边界不变：检索只覆盖「策略允许 + 插件已连接」的真实可用工具；
 * 不暴露权限为 deny 的工具；晋升 / 使用记录只影响本轮流式会话，不落盘。
 */

export type TaskDomain = 'research' | 'coding' | 'files' | 'data' | 'media' | 'general'

/**
 * 普通对话的轻量核心（v1.0.9）：只读 / 检索 / 随手计算 —— 聊天场景的高频能力。
 * 写盘、改文件、图像、GIF、预览全家桶不预付 schema；需要时 tool_search 一步晋升。
 */
export const CHAT_CORE_TOOLS: readonly BuiltinToolName[] = [
  'web_search',
  'read_link',
  'api_request',
  'python_run',
  'run_js',
  'memory_search',
  'semantic_search',
]

/** 各任务域的核心工具（按需加载，其余靠元工具检索晋升；v9.7.0 扩充新工具） */
const DOMAIN_CORE: Record<TaskDomain, readonly BuiltinToolName[]> = {
  research: ['web_search', 'read_link', 'api_request'],
  coding: [
    'python_run',
    'run_js',
    'web_search',
    'read_link',
    'write_file',
    'edit_file',
    'read_project_file',
    'search_files',
    'run_tests',
    // v9.7.2：编码域核心补语义检索与沙盒预览（Build→Run→Fix 闭环）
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
    // v9.7.2
    'semantic_search',
    'preview_run',
  ],
  data: ['python_run', 'run_js', 'write_file', 'api_request', 'semantic_search'],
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
  // general：轻量全集（兜底，避免分类失手时能力缺失；长尾工具仍走元工具）
  general: ['web_search', 'read_link', 'python_run', 'write_file', 'list_project_files', 'memory_search', 'semantic_search'],
}

/** 分类信号词（小写子串匹配，命中计分，最高分即任务域） */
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

/** 任务域分类：问题原文 + 近期历史的信号词计分（research 域额外 +1 权重，最常见） */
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

/** 当前策略允许的内置工具全名（含插件门控与图像模型检查） */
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
    // v1.0.7：image_generate 永不因「暂无图像模型」隐藏 —— 未配置时执行器返回
    // 诚实指引（见 tools.ts），让模型如实告知用户而不是拿 SVG 顶替真图。
    const policy = getToolPolicy(name)
    if (!policy.enabled || policy.permission === 'deny') {
      continue
    }
    result.push(name)
  }
  return result
}

/** 全量可用工具的（名称 + 一行描述）目录：内置 + 插件 —— 元工具检索的数据源 */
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

// ---------- 渐进式声明集（本轮会话内存态） ----------
//
// v1.18.2（Phase 5 根修 · 会话隔离）：旧实现是模块级全局 Set —— 两个并行 Agent
// 会话（A 在流式中、用户切到 B 发消息；流控制器按会话隔离，完全合法）共享同一份
// promoted / used：B 的 resetToolDiscovery() 一上来就抹掉 A 正在用的已用集 ——
// A 的后续轮声明集骤缩，刚用过的工具「失手」；A 的晋升又会泄进 B 的声明。
// 修复：状态按会话键隔离（LRU 上限 32 —— 防无界增长），会话删除时可显式清理。

type DiscoveryState = {
  /** 晋升：元工具检索命中（或模型点名）的工具 —— 下一轮声明集加入它们 */
  promoted: Set<string>
  /** 本任务内模型实际调用过的工具（后续轮保持声明 —— 模型不会「失手」） */
  used: Set<string>
}

const DISCOVERY_SESSION_LIMIT = 32
const discoveryBySession = new Map<string, DiscoveryState>()

/** 内部：取（或建立）某会话的发现态 */
const discoveryOf = (sessionKey: string): DiscoveryState => {
  let state = discoveryBySession.get(sessionKey)
  if (!state) {
    // LRU：超过上限时淘汰最早的会话态（旧会话的重进会重新累积 —— 语义无损）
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

/** 会话默认键：调用方未传会话 id 时的兼容键（聊天模式单轮 —— 与旧全局行为最接近） */
const LEGACY_SESSION_KEY = '__default__'
const sessionKeyOf = (sessionKey: string | undefined): string =>
  sessionKey && sessionKey.trim() ? sessionKey : LEGACY_SESSION_KEY

/** 每轮流式任务开始前重置本会话的晋升集与使用记录（不动其他会话的发现态） */
export const resetToolDiscovery = (sessionKey?: string) => {
  const state = discoveryOf(sessionKeyOf(sessionKey))
  state.promoted.clear()
  state.used.clear()
}

/** 会话结束（删除）时释放发现态 —— 显式清理，不靠 LRU 兜底 */
export const clearToolDiscoverySession = (sessionKey?: string) => {
  discoveryBySession.delete(sessionKeyOf(sessionKey))
}

/** 晋升：元工具检索命中（或模型点名）的工具加入本会话下一轮声明集 */
const promoteTools = (names: string[], sessionKey?: string) => {
  const state = discoveryOf(sessionKeyOf(sessionKey))
  for (const name of names) {
    state.promoted.add(name)
  }
}

/** 引擎在工具执行路径上报使用（本会话下一轮声明集保持该工具 —— 单调增长，缓存友好） */
export const noteToolUsage = (name: string, sessionKey?: string) => {
  if (name) {
    discoveryOf(sessionKeyOf(sessionKey)).used.add(name)
  }
}

/** 三个元工具的声明 schema（定义在 TOOL_SPECS；惰性取用 —— 避免与 tools.ts 的模块初始化环） */
export const getMetaToolSpecs = (): OpenAIToolSpec[] => [
  TOOL_SPECS.tool_search.spec,
  TOOL_SPECS.tool_describe.spec,
  TOOL_SPECS.tool_list_available.spec,
]

/**
 * v1.0.9 自适应声明（Adaptive Declaration）—— 真正的渐进式发现回归：
 *
 * 声明集 =（chat 模式？聊天轻量核心 : 任务域核心）
 *         ∪ 本任务实际调用过的工具 ∪ 元工具晋升的工具
 *         ∪ 已连接插件工具 ∪ 动态（MCP）工具 ∪ 三个元工具。
 *
 * 与 buildAgentTools 同一权限口径 —— 策略 deny / 插件未连接的工具绝不出现。
 * 集合单调增长且顺序稳定（域核心 → 使用序 → 晋升序 → 插件序 → 动态序 → 元工具），
 * 前缀字节稳定 → 服务商自动前缀缓存（DeepSeek 等）跨轮命中。
 * 长尾能力通过 tool_search / tool_describe / tool_list_available 一步可达，
 * 晋升后下一轮即可直接调用 —— 能力零损失，schema 成本降 ~70%。
 *
 * v1.18.2（Phase 5）：状态按 sessionKey 隔离（详见上方「会话隔离」）；
 * v1.18.2（Phase 3）：动态（MCP）工具经 provider 进入声明 —— provider 由
 * mcpManager 注册（避免 toolDiscovery→toolRegistry 的静态环：toolRegistry 在
 * 模块求值期读 tools.ts，而 tools.ts 先于它求值会 TDZ 崩溃）。provider 返回的
 * 规格必须已经过权限过滤（deny / Read Only 阻断的不出现）。
 */

/** 动态工具规格提供者（mcpManager 注册；返回已过滤权限的可声明规格） */
let dynamicToolSpecsProvider: (() => OpenAIToolSpec[]) | null = null

export const setDynamicToolSpecsProvider = (provider: (() => OpenAIToolSpec[]) | null) => {
  dynamicToolSpecsProvider = provider
}

export const buildProgressiveTools = (
  domain: TaskDomain,
  policies: (tool: BuiltinToolName) => { enabled: boolean; permission: string },
  pluginTools: OpenAIToolSpec[],
  options?: { chatMode?: boolean; sessionKey?: string; availability?: ToolAvailability }
): OpenAIToolSpec[] => {
  const chatMode = options?.chatMode ?? false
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
    // 插件门控 —— 与 buildAgentTools 同一
    if (spec.pluginGate && !isPluginEnabled(spec.pluginGate)) {
      return
    }
    // v1.25.0：同一 توفر البوابة — المعلَن == القابل للتنفيذ (مزود غير مهيأ لا يُعلن)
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
  // 1) 基础层：chat 轻量核心 或 任务域核心（相关性最高的 schema 排最前）
  for (const name of chatMode ? CHAT_CORE_TOOLS : DOMAIN_CORE[domain]) {
    pushBuiltin(name)
  }
  // 2) 使用层：本任务实际调用过的工具（单调追加，保证模型不「失手」）
  for (const name of discovery.used) {
    if (name in TOOL_SPECS) {
      pushBuiltin(name as BuiltinToolName)
    }
  }
  // 3) 晋升层：元工具检索命中的工具
  for (const name of discovery.promoted) {
    if (name in TOOL_SPECS) {
      pushBuiltin(name as BuiltinToolName)
    }
  }
  // 4) 插件层：已连接的插件工具（用户显式接入的集成，保持声明）
  for (const plugin of pluginTools) {
    if (!declared.has(plugin.function.name)) {
      specs.push(plugin)
      declared.add(plugin.function.name)
    }
  }
  // 5) 动态层（v1.18.2）：MCP 等运行时注册工具 —— 已注册且可执行的才进来
  //    （provider 侧已过滤权限；未注册 / 已注销的绝不出现）。
  //    仅 Agent 会话：CHAT 模式保持轻量对话管线（Phase 10 —— 不给普通聊天
  //    预付外部工具 schema；用户要重度工作流时切 Agent 模式）。
  if (!chatMode && dynamicToolSpecsProvider) {
    for (const dynamic of dynamicToolSpecsProvider()) {
      if (!declared.has(dynamic.function.name)) {
        specs.push(dynamic)
        declared.add(dynamic.function.name)
      }
    }
  }
  // 6) 元工具：长尾工具的检索入口（自适应声明下永远有意义）。
  //    v1.20.0 根因修复（"400 Param Incorrect: tools contains duplicate names:
  //    tool_search"）：元工具必须过同一 declared 集合去重 —— 旧实现在此无条件
  //    push，而模型调用过 tool_search 后 noteToolUsage 会把它记进 used 集（第 2
  //    层已声明过），tool_search 命中检索结果时还会进 promoted 集（第 3 层也声明
  //    过）→ 同名声明出现两次 → 严格服务商 400 → 旧恢复层误判「服务商不支持
  //    工具」剥掉全部工具声明 → 模型只能口头回答的假完成链条。现在：声明集里
  //    任何名字（含元工具）最多出现一次；最终防线在 toolContract.dedupeToolSpecs。
  for (const meta of getMetaToolSpecs()) {
    if (!declared.has(meta.function.name)) {
      specs.push(meta)
      declared.add(meta.function.name)
    }
  }
  return specs
}

// ---------- 元工具执行 ----------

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

/** tool_search：关键词检索目录，命中即晋升（下一轮可调用）；sessionKey 定向晋升本会话 */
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

/** tool_describe：返回单个工具的完整 schema 并晋升（本会话） */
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

/** tool_list_available：按类别列出全部可用工具 */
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
