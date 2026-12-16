import type { TranslationKey } from '../../i18n/index.js'

/**
 * Gemo Tool Runtime v3 — نظام الأدوات المستقل عن أي Agent Mode.
 *
 * الطبقة 1: طور الأداة الحي داخل الجولة (ToolPhase).
 * الطبقة 2: سبب تسوية الدورة عند الانتهاء (ToolRunReason).
 * الطبقة 3: بطاقات العرض — خطوة أداة (tool_step)، تقدم بحث (research_progress)،
 *           ومرحلة عملية (process_stage). لا وجود لأي "agent_step" أو "agent
 *           stage" بعد الآن؛ الأسماء القديمة تُطبَّع عند تحميل الجلسات القديمة.
 */

// ---------- Layer 1: Phase ----------

export type ToolPhase =
  | 'idle'
  | 'planning'
  | 'working'
  | 'streaming'
  | 'waiting'
  | 'done'
  | 'blocked'

export const TOOL_PHASES: readonly ToolPhase[] = [
  'idle',
  'planning',
  'working',
  'streaming',
  'waiting',
  'done',
  'blocked',
]

// ---------- Layer 2: Reason ----------

export type ToolRunReason =
  | 'completed' // Completed اكتمل التنفيذ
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

export const TOOL_RUN_REASONS: readonly ToolRunReason[] = [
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

export type StatusTone = 'neutral' | 'progress' | 'success' | 'warning' | 'danger' | 'waiting'

export type ReasonPresentation = {
  en: string
  ar: string
  zh: string
  tone: StatusTone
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

export const REASON_PRESENTATION: Record<ToolRunReason, ReasonPresentation> = {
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
  tone: StatusTone
}

export const PHASE_PRESENTATION: Record<ToolPhase, PhasePresentation> = {
  idle: { activeKey: 'toolPhaseIdle', tone: 'neutral' },
  planning: { activeKey: 'toolPhasePlanning', tone: 'progress' },
  working: { activeKey: 'toolPhaseWorking', tone: 'progress' },
  streaming: { activeKey: 'toolPhaseStreaming', tone: 'progress' },
  waiting: { activeKey: 'toolPhaseWaiting', tone: 'waiting' },
  done: { activeKey: 'toolPhaseDone', tone: 'success' },
  blocked: { activeKey: 'toolPhaseBlocked', tone: 'danger' },
}

/** أسماء الأدوات تُدار مركزيًا في tools/core/registry.ts — لا قوائم مكررة هنا */
export type ToolName = string

/** بطاقة خطوة أداة واحدة داخل الجولة الحالية (بديل agent_step القديم) */
export type ToolStepPart = {
  type: 'tool_step'
  id: string
  tool: ToolName
  input: Record<string, unknown>
  label: string
  status: 'running' | 'done' | 'failed' | ToolRunReason
  round?: number
  startedAt: number
  endedAt?: number
  result?: {
    summary: string
    detail?: string
    file?: { name: string; language: string; content: string; truncated: boolean }
    /** مصادر البحث كما أعادتها الأداة — تُغذّي شرائح المصادر في العرض */
    sources?: import('./core/types.js').ToolSource[]
  }
  subSteps?: { tool: string; label: string; status: 'running' | 'done' | 'failed' }[]
}

/** بطاقة تقدم البحث العميق (بديل research_step القديم) */
export type ResearchProgressPart = {
  type: 'research_progress'
  id: string
  phase: 'planning' | 'searching' | 'reading' | 'analyzing' | 'writing' | 'done' | 'failed'
  queries: string[]
  searched: number
  read: number
  sources: number
  startedAt: number
  endedAt?: number
  reason?: ToolRunReason
  researchers?: { role: string; queries: string[]; status: 'running' | 'done' | 'failed'; steps: number }[]
  verification?: {
    corroborated: string[]
    conflicts: { topic: string; detail: string }[]
    gaps: string[]
  }
  sourceMap?: { title: string; url: string; site: string; citedBy: number }[]
}

export type ProcessStageId =
  | 'planning'
  | 'tool_selection'
  | 'tool_execution'
  | 'delegation'
  | 'observation'
  | 'evaluation'
  | 'judgment'
  | 'error_recovery'
  | 'verification'
  | 'final_response'
  | 'completion'

export const PROCESS_STAGES: readonly ProcessStageId[] = [
  'planning',
  'tool_selection',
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

export const STAGE_NUMBER: Record<ProcessStageId, number> = {
  planning: 5,
  tool_selection: 6,
  tool_execution: 7,
  delegation: 9,
  observation: 10,
  evaluation: 11,
  judgment: 12,
  error_recovery: 13,
  verification: 14,
  final_response: 15,
  completion: 16,
}

/** مرحلة عملية داخل الجولة (بديل agent_stage القديم) */
export type ProcessStagePart = {
  type: 'process_stage'
  id: string
  stage: ProcessStageId
  status: 'active' | 'done' | 'failed'
  round?: number
  detail?: string
  startedAt: number
  endedAt?: number
}

/**
 * تطبيع بطاقات الرد القديمة عند تحميل جلسة محفوظة قبل إزالة نظام الوكيل:
 * الأسماء القديمة (agent_step / agent_stage / research_step) تُحوَّل إلى
 * أسمائها الجديدة مرة واحدة عند القراءة، فتعرض الجلسات القديمة سليمة
 * بلا أي مسار تنفيذ قديم حي.
 */
export const LEGACY_BLOCK_TYPE_MAP: Record<string, string> = {
  agent_step: 'tool_step',
  agent_stage: 'process_stage',
  research_step: 'research_progress',
}

export const normalizeLegacyBlockType = <B extends { type: string }>(block: B): B =>
  Object.hasOwn(LEGACY_BLOCK_TYPE_MAP, block.type)
    ? ({ ...block, type: LEGACY_BLOCK_TYPE_MAP[block.type] } as B)
    : block
