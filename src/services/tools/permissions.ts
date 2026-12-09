import { create } from 'zustand'

/** أدوات القراءة فقط (وضع Read Only يسمح بها وحدها؛ آمنة للتوازي) */
export const READONLY_TOOLS: ReadonlySet<string> = new Set([
  'web_search',
  'read_link',
  'list_project_files',
  'read_project_file',
  'search_files',
  'file_metadata',
  'zip_inspect',
  'code_analysis',
  'image_analyze',
  'gif_extract_frames',
  'gif_preview',
  'memory_search',
  'tool_search',
  'tool_describe',
  'tool_list_available',
  'project_analyze',
  'task_context',
  'change_impact',
  'verify_edit',
  'process_list',
  'compact_context',
  'semantic_search',
  'skill_list',
])

export const HARD_CONFIRM_EVEN_IN_FULL: ReadonlySet<string> = new Set([
  'delete_file', // حذف ملف/مجلد حقيقي — غير قابل للاسترجاع
  'process_kill', // قتل عملية نظام حقيقية
  'api_request', // شبكة خارجية: POST يُعتمد دائماً (كتابة خارجية فعلية)؛ GET/HEAD قراءة — معفاة من الأرضية الصلبة (تظل خاضعة لسياسة الأداة) — الجولة 6
  'remote_terminal', // تنفيذ أوامر على نظام خارجي
  'remote_python', // تنفيذ كود على نظام خارجي
  'remote_node', // تنفيذ كود على نظام خارجي
  'git_command', // عمليات Git على مستودع خارجي (push/reset غير قابلة للتراجع)
  'remote_execute', // تنفيذ عام على نظام خارجي
])

export type PermissionMode = 'readonly' | 'standard' | 'full'

export const PERMISSION_MODES: readonly PermissionMode[] = ['readonly', 'standard', 'full']

export const migratePermissionMode = (
  saved: { agentMode?: unknown; permissionLevel?: unknown; permissionMode?: unknown }
): PermissionMode => {
  if (typeof saved.permissionMode === 'string') {
    const savedMode = saved.permissionMode
    if (savedMode === 'readonly' || savedMode === 'standard' || savedMode === 'full') {
      return savedMode
    }
    if (savedMode === 'ask_all' || savedMode === 'guarded') {
      return 'standard'
    }
  }
  if (saved.permissionLevel === 'readonly') {
    return 'readonly'
  }
  if (saved.permissionLevel === 'full') {
    return 'full'
  }
  if (saved.agentMode === 'approval') {
    return 'standard'
  }
  if (saved.agentMode === 'supervised') {
    return 'standard'
  }
  return DEFAULT_MODE
}

type PermissionState = {
  permissionMode: PermissionMode
}

const KEY = 'gemocode:agent-engine'
const DEFAULT_MODE: PermissionMode = 'standard'

const readMode = (): PermissionMode => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) {
      return DEFAULT_MODE
    }
    return migratePermissionMode(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    return DEFAULT_MODE
  }
}

/** مخزن الوضع الموحد — يُكتب داخل نفس مفتاح إعدادات المحرك (gemocode:agent-engine)
 *  كي تبقى بقية الإعدادات (الاستعادة/الضغط/المهل) في مكانها دون تغيير */
export const usePermissionMode = create<PermissionState>(() => ({ permissionMode: readMode() }))

export const setPermissionMode = (mode: PermissionMode) => {
  usePermissionMode.setState({ permissionMode: mode })
  try {
    const raw = localStorage.getItem(KEY)
    const state = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    state.permissionMode = mode
    delete state.agentMode
    delete state.permissionLevel
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
  }
}

export const getPermissionMode = (): PermissionMode => usePermissionMode.getState().permissionMode

export type ToolPolicy = { enabled: boolean; permission: string; hardAsk?: boolean }
export type ToolOrigin = 'builtin' | 'plugin' | 'mcp' | 'subagent'

export type PermissionDecision = {
  /** run: نفذ مباشرة · approve: مرر بمركز الإشعارات · block: ارفض ولا تنفذ */
  action: 'run' | 'approve' | 'block'
  reason: string
}

/**
 * الجولة 6 — استثناء قراءة api_request مركزي هنا (كان في مسار البث فقط):
 *   GET/HEAD = جلب قراءة بلا كتابة خارجية → يُنفَّذ مباشرة في كل المسارات
 *   (الوكلاء الفرعيون كانوا يعتمدون كل GET رغم هذا التصميم). سياسة ask تُطبَّق
 *   على POST فقط — والافتراضي المصنعي لـapi_request هو ask، فبدون هذا الاستثناء
 *   لكل GET كان سيُولَّد احتكاك اعتماد جديد (انحدار سلوكي). deny يمنح كل شيء أعلاه.
 */
const apiRequestReadFetch = (name: string, args?: Record<string, unknown>): boolean =>
  name === 'api_request' &&
  ['GET', 'HEAD'].includes(String((args as { method?: unknown } | undefined)?.method ?? 'GET').toUpperCase())

export const resolvePermission = (
  name: string,
  policy: ToolPolicy,
  origin: ToolOrigin = 'builtin',
  args?: Record<string, unknown>
): PermissionDecision => {
  if (!policy.enabled || policy.permission === 'deny') {
    return { action: 'block', reason: 'tool disabled or denied (per-tool policy)' }
  }
  const mode = getPermissionMode()
  if (mode === 'readonly') {
    if (!READONLY_TOOLS.has(name)) {
      return { action: 'block', reason: `blocked by Read Only mode ("${name}" is not a read-only tool)` }
    }
    return { action: policy.permission === 'ask' ? 'approve' : 'run', reason: 'read-only tool allowed' }
  }
  const readFetch = origin === 'builtin' && apiRequestReadFetch(name, args)
  if (readFetch) {
    // جلب قراءة آمنة — التصميم الأصلي لمسار البث محفوظاً مركزياً: GET/HEAD تُنفَّذ
    // مباشرة (deny أو تعطيل الأداة يحجبان أعلاه؛ سياسة ask تُطبَّق على POST فقط)
    return { action: 'run', reason: 'read-only api fetch (GET/HEAD) — hard floor and per-tool ask waived' }
  }
  if (mode === 'full') {
    if (origin === 'mcp') {
      return { action: 'approve', reason: 'MCP tools are external by origin — approval kept even in Full Access' }
    }
    if (HARD_CONFIRM_EVEN_IN_FULL.has(name)) {
      return {
        action: 'approve',
        reason: 'irreversible or externally-effecting tool — approval kept even in Full Access',
      }
    }
    if (policy.hardAsk) {
      return { action: 'approve', reason: 'sensitive plugin capability — approval kept even in Full Access' }
    }
    return { action: 'run', reason: 'Full Access runs configured tools directly (hard floor still applies)' }
  }
  if (origin === 'mcp') {
    return { action: 'approve', reason: 'MCP tools are external by origin — approval kept (mode-independent hard floor)' }
  }
  if (HARD_CONFIRM_EVEN_IN_FULL.has(name)) {
    return {
      action: 'approve',
      reason: 'irreversible or externally-effecting tool — approval kept (mode-independent hard floor)',
    }
  }
  if (policy.hardAsk) {
    return { action: 'approve', reason: 'sensitive plugin capability — approval kept (mode-independent hard floor)' }
  }
  if (policy.permission === 'ask') {
    return { action: 'approve', reason: 'per-tool policy is ask' }
  }
  return { action: 'run', reason: 'per-tool policy allows direct execution' }
}

export const EXECUTION_TOOLS: ReadonlySet<string> = new Set([
  'remote_terminal',
  'remote_python',
  'remote_node',
  'git_command',
  'remote_execute',
])

export const executionToolsAreNonReadOnly = (): boolean => {
  for (const tool of EXECUTION_TOOLS) {
    if (READONLY_TOOLS.has(tool)) {
      return false
    }
  }
  return true
}
