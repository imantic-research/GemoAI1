import { create } from 'zustand'

/**
 * Unified Permission System（v9.7.1 · دمج نظامي الصلاحيات والتنفيذ في نظام واحد）：
 * قبل 9.7.1 كان هناك مقبضان منفصلان يتحكمان بنفس الشيء:
 * - Permission Level v9.7.0（readonly / workspace / full）
 * - Agent Execution Mode v9.6（autonomous / supervised / approval）
 * المستخدم طلب توحيدهما —— v1.1.1 收敛为最终三档（用户规格）：
 * Read Only / Standard / Full Access —— 单一决策点 resolvePermission
 * 是引擎唯一读取的权限权威（store.ts 执行门 + 声明层 + 批次分类同源）。
 *
 * العلاقة مع الصلاحيات التفصيلية (Integrations → Tools) طبقة دقيقة:
 * deny = لا يُعلن للموديل أصلاً؛ ask = موافقة إشعار؛ auto/allow = تنفيذ.
 * الوضع الموحد يعلوها ولا يخفضها أبداً (الأشد يفوز دائماً).
 */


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


/**
 * أدوات لا يجوز لـFull Access تخطي موافقتها — مبرر تقني صريح (ليست «حدًا
 * شكليًا»): كل واحدة فيها إمّا أثر خارجي على نظامٍ خارج مساحة العمل (الصندوق
 * البعيد، شبكة API بكتابة) أو عملية غير قابلة للاسترجاع (حذف ملفات حقيقية،
 * قتل عملية حقيقية). هذه هي «قيود الأمان الخاصة بالعمليات الحساسة» التي
 * لا يُسمح لأي وضعٍ بتجاوزها — البقية كلها تعمل في Full بلا موافقات.
 * استثناء واحد مضبوط في نقطة القرار: api_request بـGET/HEAD قراءة صافية
 * (لا body ولا رؤوس توثيق) ويُعفى في كل الأوضاع (المنطق عند المستدعي منذ v1.22.0).
 */
export const HARD_CONFIRM_EVEN_IN_FULL: ReadonlySet<string> = new Set([
  'delete_file', // حذف ملف/مجلد حقيقي — غير قابل للاسترجاع
  'process_kill', // قتل عملية نظام حقيقية
  'api_request', // شبكة خارجية (الكتابة POST/PUT/DELETE؛ القراءة GET/HEAD معفاة)
  'remote_terminal', // تنفيذ أوامر على نظام خارجي
  'remote_python', // تنفيذ كود على نظام خارجي
  'remote_node', // تنفيذ كود على نظام خارجي
  'git_command', // عمليات Git على مستودع خارجي (push/reset غير قابلة للتراجع)
  'remote_execute', // تنفيذ عام على نظام خارجي
])


/**
 * readonly : قراءة فقط —— كل أداة كتابة/توليد/إرسال تُرفض.
 * standard : قياسي (الافتراضي الآمن) —— سياسة كل أداة (auto/allow/ask) كما هي مضبوطة؛
 *            الكتابة محصورة داخل مساحة العمل المسموحة.
 * full     : وصول كامل (خطر) —— يخطف موافقات ask تلقائياً (deny يبقى مرفوضاً).
 */
export type PermissionMode = 'readonly' | 'standard' | 'full'

export const PERMISSION_MODES: readonly PermissionMode[] = ['readonly', 'standard', 'full']

/**
 * هجرة تلقائية إلى الوضع الموحد ثلاثي الدرجات (v1.1.1)。
 * القيم القديمة الخمس (وما قبلها الثنائي القديم agentMode + permissionLevel) تُسقِط
 * إلى أقرب درجة نهائية: readonly > full > ask_all/guarded → standard.
 * الأشد يفوز عند التعارض: readonly > full > standard.
 */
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


export type ToolPolicy = { enabled: boolean; permission: string; /** v1.25.0: قدرة حساسة (أرضية صلبة حتى في Full) */ hardAsk?: boolean }
/** أصل الأداة (v1.25.0): builtin / plugin / mcp / subagent — يوحّد سلوك الأرضية الصلبة على كل المسارات */
export type ToolOrigin = 'builtin' | 'plugin' | 'mcp' | 'subagent'

export type PermissionDecision = {
  /** run: نفذ مباشرة · approve: مرر بمركز الإشعارات · block: ارفض ولا تنفذ */
  action: 'run' | 'approve' | 'block'
  reason: string
}

/**
 * قرار واحد لكل استدعاء أداة（最终三档：Read Only / Standard / Full Access）:
 * 1. الوضع الموحد أولاً (readonly يرفض غير القرائية؛ full يخطف ask للعمليات
 *    المعتادة فقط)؛
 * 2. ثم السياسة التفصيلية للأداة (deny/enabled=false حجب، ask موافقة) —— الأشد يفوز؛
 * 3. v1.25.0 الأرضية الصلبة: Full Access لا يخطط موافقة الأدوات غير القابلة
 *    للاسترجاع/الخارجية (HARD_CONFIRM_EVEN_IN_FULL) ولا أدوات MCP (أصل خارجي
 *    غير مصنف) ولا أي سياسة موسومة hardAsk (قدرات الإضافات الحساسة).
 *    الأدوات المجهولة لا تصل هنا أصلًا: بوابة isKnownTool تمنعها قبل القرار —
 *    لا «سماح تلقائي لغير المعروف» في أي وضع.
 */
export const resolvePermission = (
  name: string,
  policy: ToolPolicy,
  origin: ToolOrigin = 'builtin'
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


/** أدوات التنفيذ الحقيقية (v1.18.4) — لا يجوز إدراجها في READONLY_TOOLS أبدًا */
export const EXECUTION_TOOLS: ReadonlySet<string> = new Set([
  'remote_terminal',
  'remote_python',
  'remote_node',
  'git_command',
  'remote_execute',
])

/**
 * تدقيق ثابت: لا يجوز أن تتقاطع أدوات التنفيذ مع قائمة القراءة فقط.
 * يُستدعى في الاختبارات (بوابة 1.18.4) — أي إضافة مستقبلية خاطئة تكسر البوابة فورًا.
 */
export const executionToolsAreNonReadOnly = (): boolean => {
  for (const tool of EXECUTION_TOOLS) {
    if (READONLY_TOOLS.has(tool)) {
      return false
    }
  }
  return true
}
