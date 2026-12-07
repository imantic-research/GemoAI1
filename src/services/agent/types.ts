import type { TranslationKey } from '../../i18n/index.js'

// ---------- Layer 1: Phase ----------

export type AgentPhase =
  | 'idle'
  | 'planning'
  | 'working'
  | 'streaming'
  | 'waiting'
  | 'done'
  | 'blocked'

export const AGENT_PHASES: readonly AgentPhase[] = [
  'idle',
  'planning',
  'working',
  'streaming',
  'waiting',
  'done',
  'blocked',
]

// ---------- Layer 2: Reason ----------

export type AgentReason =
  | 'completed'
  | 'user_cancelled' // Cancelled أُلغي التنفيذ
  | 'interrupted' // Interrupted انقطع التنفيذ
  | 'aborted' // Aborted تم إيقاف التنفيذ
  | 'timed_out' // Timed Out انتهت مهلة التنفيذ
  | 'provider_error' // Provider Error حدث خطأ في مزود النموذج
  | 'network_error' // Network Error حدث خطأ في الاتصال
  | 'context_limit' // Context Limit Reached تم بلوغ حد السياق
  | 'resource_exhausted' // Resource Exhausted نفاد الموارد
  | 'recovery_failed' // Recovery Failed فشلت الاستعادة
  | 'unavailable' // Storage Unavailable التخزين غير متاح

export const AGENT_REASONS: readonly AgentReason[] = [
  'completed',
  'user_cancelled',
  'interrupted',
  'aborted',
  'timed_out',
  'provider_error',
  'network_error',
  'context_limit',
  'resource_exhausted',
  'recovery_failed',
  'unavailable',
]

// ---------- Layer 3: Presentation ----------

export type AgentTone = 'neutral' | 'progress' | 'success' | 'warning' | 'danger' | 'waiting'

export type AgentReasonPresentation = {
  en: string
  ar: string
  zh: string
  tone: AgentTone
  icon: StatusIconName
}

export type StatusIconName =
  | 'cancelled'
  | 'interrupted'
  | 'timeout'
  | 'provider'
  | 'network'
  | 'context'
  | 'resource'
  | 'aborted'
  | 'recovery'
  | 'check'

export const REASON_PRESENTATION: Record<AgentReason, AgentReasonPresentation> = {
  completed: { en: 'Completed', ar: 'اكتمل التنفيذ', zh: '已完成', tone: 'success', icon: 'check' },
  user_cancelled: {
    en: 'Cancelled',
    ar: 'أُلغي التنفيذ',
    zh: '已取消',
    tone: 'neutral',
    icon: 'cancelled',
  },
  interrupted: {
    en: 'Interrupted',
    ar: 'انقطع التنفيذ',
    zh: '执行中断',
    tone: 'warning',
    icon: 'interrupted',
  },
  aborted: { en: 'Aborted', ar: 'تم إيقاف التنفيذ', zh: '已中止', tone: 'warning', icon: 'aborted' },
  timed_out: {
    en: 'Timed Out',
    ar: 'انتهت مهلة التنفيذ',
    zh: '执行超时',
    tone: 'warning',
    icon: 'timeout',
  },
  provider_error: {
    en: 'Provider Error',
    ar: 'حدث خطأ في مزود النموذج',
    zh: '模型服务出错',
    tone: 'danger',
    icon: 'provider',
  },
  network_error: {
    en: 'Network Error',
    ar: 'حدث خطأ في الاتصال',
    zh: '网络连接出错',
    tone: 'danger',
    icon: 'network',
  },
  context_limit: {
    en: 'Context Limit Reached',
    ar: 'تم بلوغ حد السياق',
    zh: '已达到上下文上限',
    tone: 'danger',
    icon: 'context',
  },
  resource_exhausted: {
    en: 'Resource Exhausted',
    ar: 'نفاد الموارد',
    zh: '资源耗尽',
    tone: 'danger',
    icon: 'resource',
  },
  recovery_failed: {
    en: 'Recovery Failed',
    ar: 'فشلت الاستعادة',
    zh: '恢复失败',
    tone: 'danger',
    icon: 'recovery',
  },
  unavailable: {
    en: 'Storage Unavailable',
    ar: 'التخزين غير متاح',
    zh: '存储不可用',
    tone: 'warning',
    icon: 'resource',
  },
}

export type PhasePresentation = {
  activeKey: TranslationKey
  tone: AgentTone
}

export const PHASE_PRESENTATION: Record<AgentPhase, PhasePresentation> = {
  idle: { activeKey: 'agentPhaseIdle', tone: 'neutral' },
  planning: { activeKey: 'agentPhasePlanning', tone: 'progress' },
  working: { activeKey: 'agentPhaseWorking', tone: 'progress' },
  streaming: { activeKey: 'agentPhaseStreaming', tone: 'progress' },
  waiting: { activeKey: 'agentPhaseWaiting', tone: 'waiting' },
  done: { activeKey: 'agentPhaseDone', tone: 'success' },
  blocked: { activeKey: 'agentPhaseBlocked', tone: 'danger' },
}

export type BuiltinToolName =
  | 'web_search'
  | 'read_link'
  | 'image_generate'
  | 'python_run'
  | 'write_file'
  | 'run_js'
  | 'list_project_files'
  | 'read_project_file'
  | 'web_download'
  | 'delegate_task'
  | 'agent_delegate'
  | 'tool_search'
  | 'tool_describe'
  | 'tool_list_available'
  | 'edit_file'
  | 'delete_file'
  | 'move_file'
  | 'copy_file'
  | 'create_directory'
  | 'file_metadata'
  | 'zip_inspect'
  | 'search_files'
  | 'apply_patch'
  | 'code_analysis'
  | 'run_tests'
  | 'image_edit'
  | 'image_analyze'
  | 'image_upscale'
  | 'image_variation'
  | 'image_export'
  | 'gif_generate'
  | 'gif_assemble'
  | 'gif_extract_frames'
  | 'gif_edit'
  | 'gif_optimize'
  | 'gif_preview'
  | 'gif_export'
  | 'memory_save'
  | 'memory_search'
  | 'compact_context'
  | 'api_request'
  | 'preview_run'
  | 'semantic_search'
  | 'skill_save'
  | 'skill_list'
  /** تنفيذ أمر Terminal حقيقي داخل Sandbox بعيد (يتطلب تهيئة Sandbox Provider) */
  | 'remote_terminal'
  /** تنفيذ Python حقيقي مع pip داخل Sandbox بعيد (Pyodide المحلي محفوظ) */
  | 'remote_python'
  /** تنفيذ Node.js حقيقي مع npm داخل Sandbox بعيد (run_js المحلي محفوظ) */
  | 'remote_node'
  /** عمليات Git حقيقية داخل Sandbox بعيد (status/diff/log/branch/add/commit/checkout) */
  | 'git_command'
  /** P0: فهم المشروع كوحدة — جذور/أطر/رسم اعتماديات/مكونات مشتركة (قراءة فقط) */
  | 'project_analyze'
  /** P1: حزمة سياق المهمة — وحدات/عقود/اختبارات ذات صلة بميزانية (قراءة فقط) */
  | 'task_context'
  /** P2: تحليل أثر التغيير قبل التطبيق — متأثرون/كسور محتملة/اختبارات (قراءة فقط) */
  | 'change_impact'
  /** P2/P5: تحقق بعد التحرير — إعادة تحليل حقيقية وواردات ومعتمدون (قراءة فقط) */
  | 'verify_edit'
  /** P4: تحقق متصفح حقيقي على ملفات المشروع — تفاعل/أخطاء/شبكة/لقطة */
  | 'browser_verify'
  /** P3/P5: بدء التطبيق الفعلي — خادم dev حقيقي عبر الباكند المحلي */
  | 'start_app'
  /** P6: قائمة العمليات الحقيقية الجارية (قراءة فقط) */
  | 'process_list'
  /** P6: إيقاف عملية حقيقية (تأثير جانبي — ليس قراءة فقط) */
  | 'process_kill'

export type PluginToolName =
  | 'github_search'
  | 'github_read_file'
  | 'github_write_file'
  | 'gdrive_search'
  | 'gdrive_read_file'
  | 'gmail_search'
  | 'gmail_read'
  | 'notion_search'
  | 'onedrive_search'
  | 'onedrive_read'
  | 'slack_search'

export type AgentToolName = BuiltinToolName | PluginToolName

export type AgentStepPart = {
  type: 'agent_step'
  id: string
  tool: AgentToolName
  input: Record<string, unknown>
  label: string
  status: 'running' | 'done' | 'failed' | AgentReason
  round?: number
  startedAt: number
  endedAt?: number
  result?: {
    summary: string
    detail?: string
    file?: { name: string; language: string; content: string; truncated: boolean }
  }
  subSteps?: { tool: string; label: string; status: 'running' | 'done' | 'failed' }[]
}

export type ResearchStepPart = {
  type: 'research_step'
  id: string
  phase: 'planning' | 'searching' | 'reading' | 'analyzing' | 'writing' | 'done' | 'failed'
  queries: string[]
  searched: number
  read: number
  sources: number
   startedAt: number
  endedAt?: number
  reason?: AgentReason
  researchers?: { role: string; queries: string[]; status: 'running' | 'done' | 'failed'; steps: number }[]
  verification?: {
    corroborated: string[]
    conflicts: { topic: string; detail: string }[]
    gaps: string[]
  }
  sourceMap?: { title: string; url: string; site: string; citedBy: number }[]
}

export type PlanStepPart = {
  type: 'plan_step'
  id: string
  title: string
  items: {
    text: string
    status: 'pending' | 'active' | 'done' | 'failed'
    tools?: string[]
    retries?: number
  }[]
  state: 'draft' | 'approved' | 'running' | 'done' | 'cancelled'
  startedAt: number
  endedAt?: number
}

export type PluginAuthPart = {
  type: 'plugin_auth'
  id: string
  app: string
  tool: string
  createdAt: number
}

export type AgentStageId =
  | 'planning'
  | 'tool_selection'
  | 'permission_check'
  | 'tool_execution'
  | 'delegation'
  | 'observation'
  | 'evaluation'
  | 'judgment'
  | 'error_recovery'
  | 'verification'
  | 'final_response'
  | 'completion'

export const AGENT_STAGES: readonly AgentStageId[] = [
  'planning',
  'tool_selection',
  'permission_check',
  'tool_execution',
  'delegation',
  'observation',
  'evaluation',
  'judgment',
  'error_recovery',
  'verification',
  'final_response',
  'completion',
]

export const STAGE_NUMBER: Record<AgentStageId, number> = {
  planning: 5,
  tool_selection: 6,
  permission_check: 7,
  tool_execution: 8,
  delegation: 9,
  observation: 10,
  evaluation: 11,
  judgment: 12,
  error_recovery: 13,
  verification: 14,
  final_response: 15,
  completion: 16,
}

export type AgentStagePart = {
  type: 'agent_stage'
  id: string
  stage: AgentStageId
  status: 'active' | 'done' | 'failed'
  round?: number
  detail?: string
  startedAt: number
  endedAt?: number
}
