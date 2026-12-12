import type { TranslationKey } from '../../i18n/index.js'
import { translate } from '../../i18n/index.js'
import type { AgentReason, AgentStageId, AgentStepPart } from '../tools/types.js'
import type { Step } from './view.js'

export type ActivityStatus = 'pending' | 'active' | 'completed' | 'failed' | 'cancelled' | 'skipped'

export type ActivityOperation =
  | 'file.create'
  | 'file.write'
  | 'file.edit'
  | 'file.delete'
  | 'file.move'
  | 'file.copy'
  | 'file.read'
  | 'file.scan'
  | 'file.download'
  | 'terminal.script'
  | 'terminal.test'
  | 'web.search'
  | 'web.read'
  | 'browser.preview'
  | 'image.generate'
  | 'image.edit'
  | 'research'
  | 'plan'
  | 'thinking'
  | 'narration'
  | 'subagent.delegate'
  | 'verification'
  | 'recovery'
  | 'approval'
  | 'integration'
  | 'knowledge.search'
  | 'memory.write'
  | 'memory.search'
  | 'context.compact'
  | 'skill.write'
  | 'skill.list'
  | 'discovery'
  | 'other'

export type ActivityEventType =
  | 'tool_lifecycle'
  | 'engine_stage'
  | 'server_tool'
  | 'model_thinking'
  | 'model_narration'
  | 'research_progress'
  | 'plan_progress'
  | 'image_progress'

/** عقد الحدث الموحّد — يُشتق من بلوك حقيقي واحد (لا أحداث مُصنّعة) */
export type ActivityEvent = {
  eventId: string
  toolCallId?: string
  eventType: ActivityEventType
  operation: ActivityOperation
  /** المورد الحقيقي: اسم ملف / استعلام / عنوان صفحة / تفصيل المرحلة */
  resource?: string
  status: ActivityStatus
  timestamp: number
  endedAt?: number
  durationMs?: number
  /** نتيجة التنفيذ الحقيقية كما كتبها المحرك (ملخّص + diff + معاينة ملف) */
  result?: AgentStepPart['result']
  error?: string
  /** الخطوة الخام التي وُلد منها الحدث (للتفاصيل التفاعلية الغنية) */
  step?: Step
  /** المرحلة الأصلية (أحداث engine_stage فقط) */
  stage?: AgentStageId
  /** عدد مصادر البحث الحقيقية (أحداث server_tool من نوع search) */
  sourceCount?: number
  /** اكتشاف/تنسيق داخلي — يُحجب من العرض ما لم يفشل */
  internal?: boolean
}

export type ActivityIcon =
  | 'thinking'
  | 'plan'
  | 'search'
  | 'search-x'
  | 'globe'
  | 'book'
  | 'monitor'
  | 'file-code'
  | 'file-image'
  | 'file-text'
  | 'file-question'
  | 'folder-plus'
  | 'folder'
  | 'terminal'
  | 'flask'
  | 'image'
  | 'users'
  | 'shield'
  | 'wand'
  | 'life-buoy'
  | 'lock'
  | 'download'
  | 'brain'
  | 'database'
  | 'compress'
  | 'sparkles'
  | 'puzzle'

/** أدوات الاكتشاف الداخلي: تنسيق أنابيب الوكيل — لا قيمة مستخدم مواجهة */
export const DISCOVERY_TOOLS: ReadonlySet<string> = new Set([
  'tool_search',
  'tool_list_available',
  'tool_describe',
])

/** مراحل الأنابيب الميكانيكية: لا تُعرض للمستخدم في النمطين (Part 2) —
 *  تشمل tool_execution لتحصين بيانات التاريخ القديمة أيضاً */
export const HIDDEN_STAGES: ReadonlySet<AgentStageId> = new Set<AgentStageId>([
  'tool_selection',
  'observation',
  'evaluation',
  'judgment',
  'final_response',
  'tool_execution',
])

export type ActivityLabel =
  | { kind: 'key'; key: TranslationKey; params?: Record<string, string> }
  | { kind: 'text'; text: string }

/** اسم ملف للعرض: مسار نسبي قصير — لا مسارات مطلقة حساسة (Part 6) */
export const displayPath = (path: string): string => {
  const value = path.replace(/\\/g, '/').trim()
  if (/^([a-zA-Z]:\/|\/|~\/)/.test(value)) {
    return value.split('/').slice(-2).join('/')
  }
  return value.slice(0, 80)
}

const asText = (value: unknown, max: number): string => String(value ?? '').slice(0, max)

/** نوع الملف → أيقونة ملموسة (Part 4): كود / صورة / مستند */
export const fileIcon = (path: string): ActivityIcon => {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].includes(ext)) {
    return 'file-image'
  }
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'rtf'].includes(ext)) {
    return 'file-text'
  }
  return 'file-code'
}

type ToolMapping = { operation: ActivityOperation; icon: ActivityIcon; label: ActivityLabel }

/** خريطة الأداة → عملية + أيقونة + تسمية ديناميكية من المورد الحقيقي (Part 5/6) */
export const humanToolAction = (rawTool: string): string => {
  const mapped = toolActivity(rawTool, { input: {}, status: 'running' })
  return mapped.label.kind === 'key'
    ? translate(mapped.label.key, mapped.label.params)
    : mapped.label.text
}

export const toolActivity = (tool: string, step: Pick<AgentStepPart, 'input' | 'status'>): ToolMapping => {
  const input = step.input ?? {}
  const path = displayPath(asText(input.path, 120))
  const settledDone = step.status === 'done'
  const fileOp = (
    operation: ActivityOperation,
    icon: ActivityIcon,
    keys: { run: TranslationKey; done: TranslationKey },
    resource: string
  ): ToolMapping => ({
    operation,
    icon,
    label: {
      kind: 'key',
      key: settledDone ? keys.done : keys.run,
      params: resource ? { file: resource } : undefined,
    },
  })
  switch (tool) {
    case 'write_file':
      return fileOp('file.create', fileIcon(path), { run: 'actCreatingFile', done: 'actCreatedFile' }, path)
    case 'edit_file':
    case 'apply_patch':
      return fileOp('file.edit', fileIcon(path), { run: 'actEditingFile', done: 'actEditedFile' }, path)
    case 'delete_file':
      return fileOp('file.delete', 'file-question', { run: 'actDeletingFile', done: 'actDeletedFile' }, path)
    case 'move_file':
      return fileOp('file.move', 'folder', { run: 'actMovingFile', done: 'actMovedFile' }, path)
    case 'copy_file':
      return fileOp('file.copy', 'folder', { run: 'actCopyingFile', done: 'actCopiedFile' }, path)
    case 'create_directory':
      return fileOp('file.create', 'folder-plus', { run: 'actCreatingFolder', done: 'actCreatedFolder' }, path)
    case 'read_project_file':
      return fileOp('file.read', fileIcon(path), { run: 'actReadingFile', done: 'actReadFile' }, path)
    case 'file_metadata':
      return fileOp('file.read', 'file-question', { run: 'actReadingFile', done: 'actReadFile' }, path)
    case 'list_project_files':
      return { operation: 'file.scan', icon: 'folder', label: { kind: 'key', key: settledDone ? 'actScannedFiles' : 'actScanningFiles' } }
    case 'search_files':
      return { operation: 'file.scan', icon: 'search', label: { kind: 'key', key: settledDone ? 'actSearchedFiles' : 'actSearchingFiles' } }
    case 'zip_inspect':
      return { operation: 'file.read', icon: 'folder', label: { kind: 'key', key: settledDone ? 'actInspectedArchive' : 'actInspectingArchive' } }
    case 'python_run':
    case 'run_js':
      return { operation: 'terminal.script', icon: 'terminal', label: { kind: 'key', key: settledDone ? 'actRanScript' : 'actRunningScript' } }
    case 'run_tests':
      return { operation: 'terminal.test', icon: 'flask', label: { kind: 'key', key: settledDone ? 'actRanTests' : 'actRunningTests' } }
    case 'code_analysis':
      return { operation: 'knowledge.search', icon: 'brain', label: { kind: 'key', key: settledDone ? 'actAnalyzedCode' : 'actAnalyzingCode' } }
    case 'web_search':
      return { operation: 'web.search', icon: 'search', label: { kind: 'key', key: settledDone ? 'actSearchedWeb' : 'actSearchingWeb' } }
    case 'semantic_search':
      return { operation: 'knowledge.search', icon: 'brain', label: { kind: 'key', key: settledDone ? 'actSearchedKnowledge' : 'actSearchingKnowledge' } }
    case 'read_link':
      return { operation: 'web.read', icon: 'book', label: { kind: 'key', key: settledDone ? 'actReadPage' : 'actReadingPage' } }
    case 'web_download':
      return fileOp('file.download', 'download', { run: 'actDownloadingFile', done: 'actDownloadedFile' }, path || asText(input.url, 60))
    case 'image_generate':
      return { operation: 'image.generate', icon: 'image', label: { kind: 'key', key: settledDone ? 'actCreatedImage' : 'actCreatingImage' } }
    case 'image_edit':
    case 'image_variation':
    case 'image_upscale':
      return { operation: 'image.edit', icon: 'image', label: { kind: 'key', key: settledDone ? 'actEditedImage' : 'actEditingImage' } }
    case 'image_analyze':
      return { operation: 'image.edit', icon: 'image', label: { kind: 'key', key: settledDone ? 'actAnalyzedImage' : 'actAnalyzingImage' } }
    case 'image_export':
    case 'gif_export':
      return { operation: 'image.edit', icon: 'image', label: { kind: 'key', key: settledDone ? 'actExportedImage' : 'actExportingImage' } }
    case 'gif_generate':
      return { operation: 'image.generate', icon: 'image', label: { kind: 'key', key: settledDone ? 'actCreatedAnimation' : 'actCreatingAnimation' } }
    case 'preview_run':
      return { operation: 'browser.preview', icon: 'monitor', label: { kind: 'key', key: settledDone ? 'actOpenedPreview' : 'actOpeningPreview' } }
    case 'delegate_task':
    case 'agent_delegate': {
      const role = asText(input.role, 24)
      return {
        operation: 'subagent.delegate',
        icon: 'users',
        label: {
          kind: 'key',
          key: settledDone ? 'actDelegated' : 'actDelegating',
          params: role ? { role } : undefined,
        },
      }
    }
    case 'memory_save':
      return { operation: 'memory.write', icon: 'database', label: { kind: 'key', key: settledDone ? 'actSavedMemory' : 'actSavingMemory' } }
    case 'memory_search':
      return { operation: 'memory.search', icon: 'database', label: { kind: 'key', key: settledDone ? 'actSearchedMemory' : 'actSearchingMemory' } }
    case 'compact_context':
      return { operation: 'context.compact', icon: 'compress', label: { kind: 'key', key: settledDone ? 'actCompactedContext' : 'actCompactingContext' } }
    case 'skill_save':
      return { operation: 'skill.write', icon: 'wand', label: { kind: 'key', key: settledDone ? 'actSavedSkill' : 'actSavingSkill' } }
    case 'skill_list':
      return { operation: 'skill.list', icon: 'wand', label: { kind: 'key', key: settledDone ? 'actListedSkills' : 'actListingSkills' } }
    case 'api_request':
      return { operation: 'integration', icon: 'puzzle', label: { kind: 'key', key: settledDone ? 'actCalledApi' : 'actCallingApi' } }
    case 'github_search':
    case 'gdrive_search':
    case 'gmail_search':
    case 'notion_search':
    case 'onedrive_search':
    case 'slack_search':
      return { operation: 'integration', icon: 'puzzle', label: { kind: 'key', key: settledDone ? 'actSearchedApp' : 'actSearchingApp' } }
    case 'github_read_file':
    case 'gdrive_read_file':
    case 'gmail_read':
    case 'onedrive_read':
      return { operation: 'integration', icon: 'puzzle', label: { kind: 'key', key: settledDone ? 'actReadApp' : 'actReadingApp' } }
    case 'gif_generate_assemble':
      return { operation: 'image.generate', icon: 'image', label: { kind: 'key', key: settledDone ? 'actCreatedAnimation' : 'actCreatingAnimation' } }
    default:
      return {
        operation: 'other',
        icon: 'puzzle',
        label: { kind: 'text', text: tool.replace(/_/g, ' ') },
      }
  }
}

/** صياغة مدة بالمللي ثانية مباشرة: «42s» / «3m 12s» — لرأس الجدول الحي */
export const formatDurationMs = (durationMs: number): string => {
  const seconds = Math.max(0, Math.round(durationMs / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/**
 * v0.8.0 — مصدر واحد لمدة التفكير: من أول بداية حقيقية إلى آخر نهاية حقيقية،
 * وإن لم تنتهِ بعد تُحسب حتى `now` (البث الحي). كان الحساب مكرراً في
 * ActivityTimeline (قلب البلوكات + طرح محلي) وفي رأس الجدول — الآن دالة واحدة
 * يستخدمها الاثنان، فلا يختلف الرقمان بين الصف والرأس.
 */
export const thinkingSpanMs = (
  blocks: ReadonlyArray<{ startedAt?: number; endedAt?: number }>,
  now = Date.now()
): number | undefined => {
  let first = Number.POSITIVE_INFINITY
  let last = 0
  for (const block of blocks) {
    if (typeof block.startedAt === 'number' && block.startedAt > 0) {
      first = Math.min(first, block.startedAt)
    }
    if (typeof block.endedAt === 'number' && block.endedAt > 0) {
      last = Math.max(last, block.endedAt)
    }
  }
  if (!Number.isFinite(first)) {
    return undefined
  }
  return Math.max(0, (last > 0 ? last : now) - first)
}

const stepStatus = (status: AgentStepPart['status'], streaming: boolean): ActivityStatus => {
  if (status === 'running') {
    return streaming ? 'active' : 'failed'
  }
  if (status === 'done') {
    return 'completed'
  }
  if (status === 'failed') {
    return 'failed'
  }
  const reason = status as AgentReason
  if (reason === 'user_cancelled' || reason === 'aborted' || reason === 'interrupted') {
    return 'cancelled'
  }
  return 'failed'
}

const stageStatus = (status: 'active' | 'done' | 'failed', streaming: boolean): ActivityStatus => {
  if (status === 'active') {
    return streaming ? 'active' : 'completed'
  }
  return status === 'done' ? 'completed' : 'failed'
}

const eventFromAgentStep = (step: AgentStepPart, streaming: boolean): ActivityEvent => {
  const status = stepStatus(step.status, streaming)
  const isDiscovery = DISCOVERY_TOOLS.has(step.tool)
  const mapped = toolActivity(step.tool, step)
  return {
    eventId: step.id,
    toolCallId: step.id,
    eventType: 'tool_lifecycle',
    operation: isDiscovery ? 'discovery' : mapped.operation,
    resource: step.label || undefined,
    status: isDiscovery && status === 'completed' ? 'skipped' : status,
    timestamp: step.startedAt,
    endedAt: step.endedAt,
    durationMs: step.endedAt ? Math.max(0, step.endedAt - step.startedAt) : undefined,
    result: step.result,
    error: status === 'failed' ? step.result?.summary || step.result?.detail?.slice(0, 200) : undefined,
    step: { type: 'agent_tool', key: step.id, block: step },
    internal: isDiscovery,
  }
}

type StageBlock = { id: string; stage: AgentStageId; status: 'active' | 'done' | 'failed'; detail?: string; startedAt: number; endedAt?: number }

const stageMapping = (
  stage: AgentStageId
): { operation: ActivityOperation; icon: ActivityIcon; key: TranslationKey } | null => {
  switch (stage) {
    case 'planning':
      return { operation: 'plan', icon: 'plan', key: 'actPlanning' }
    case 'permission_check':
      return { operation: 'approval', icon: 'lock', key: 'actApproval' }
    case 'delegation':
      return { operation: 'subagent.delegate', icon: 'users', key: 'actDelegatingStage' }
    case 'error_recovery':
      return { operation: 'recovery', icon: 'life-buoy', key: 'actRecovering' }
    case 'verification':
      return { operation: 'verification', icon: 'shield', key: 'actVerifying' }
    default:
      return null
  }
}

const eventFromStage = (block: StageBlock, streaming: boolean): ActivityEvent | null => {
  const mapped = stageMapping(block.stage)
  if (!mapped) {
    return null
  }
  const status = stageStatus(block.status, streaming)
  if (mapped.operation === 'approval' && status === 'completed') {
    return null
  }
  return {
    eventId: block.id,
    eventType: 'engine_stage',
    operation: mapped.operation,
    stage: block.stage,
    resource: block.detail,
    status,
    timestamp: block.startedAt,
    endedAt: block.endedAt,
    durationMs: block.endedAt ? Math.max(0, block.endedAt - block.startedAt) : undefined,
    error: status === 'failed' ? block.detail : undefined,
  }
}

export type ActivityItem = {
  /** معرّف مستقر — أحداث مكرّرة لا تُنشئ صفوفاً جديدة (Part 9) */
  id: string
  operation: ActivityOperation
  icon: ActivityIcon
  status: ActivityStatus
  startedAt?: number
  endedAt?: number
  label: ActivityLabel
  /** وصف قصير (الاستعلام الحي / المورد / تفصيل المرحلة) */
  description?: string
  /** params إضافية للتسميات المركّبة (عدادات حقيقية) */
  params?: Record<string, string>
  /** الحدث الخام — للتفاصيل القابلة للفتح وتفكيك diff/الملف/الروابط */
  event?: ActivityEvent
  /** أعضاء المجموعة (عمليات ملفات متتالية — Part 7) */
  children?: ActivityItem[]
}

export type ActivitySummary = {
  actions: number
  files: number
  searches: number
  durationMs: number
}

export type ActivityTimeline = {
  items: ActivityItem[]
  /** العملية الحية (رأس النشاط) — null عندما لا نشاط ملموس */
  active: ActivityItem | null
  /** عدد العمليات المكتملة (رأس النشاط) */
  doneCount: number
  summary: ActivitySummary | null
  /** لا حاوية فارغة (Part 1) */
  empty: boolean
}

const FILE_GROUP_OPERATIONS: ReadonlySet<ActivityOperation> = new Set([
  'file.create',
  'file.write',
  'file.edit',
  'file.delete',
  'file.move',
  'file.copy',
  'file.download',
])

const GROUP_MIN = 3

/** صياغة المدة من طوابع حقيقية فقط: «42s» / «3m 12s» */
export const formatActivityDuration = (startedAt: number, endedAt?: number): string => {
  const seconds = Math.max(1, Math.round(((endedAt ?? Date.now()) - startedAt) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const itemFromEvent = (event: ActivityEvent): ActivityItem | null => {
  switch (event.eventType) {
    case 'tool_lifecycle': {
      const block = (event.step as Extract<Step, { type: 'agent_tool' }>).block
      const mapped = toolActivity(block.tool, block)
      return {
        id: event.eventId,
        operation: event.operation,
        icon: mapped.icon,
        status: event.status,
        startedAt: event.timestamp,
        endedAt: event.endedAt,
        label: mapped.label,
        description: event.resource,
        event,
      }
    }
    case 'engine_stage': {
      const mapped = stageMapping(event.stage ?? 'planning')
      if (!mapped) {
        return null
      }
      // R2 — تسمية استشفاء صادقة: تفصيل المرحلة يحمل السبب الحقيقي، فنعيّن
      // التسمية منه بدل التعميم بـ«Recovering from an error» الذي يُوحي بعطب
      // في النموذج وهو سليم (حدّ معدل / انقطاء شبكة).
      const recoveryLabel = (() => {
        if (event.operation !== 'recovery' || !event.resource) {
          return { key: mapped.key, description: event.resource as string | undefined }
        }
        if (/^rate limit/i.test(event.resource)) {
          return { key: 'actRateLimitWait' as TranslationKey, description: event.resource }
        }
        if (/^connection lost|^reconnect/i.test(event.resource)) {
          return { key: 'actReconnectWait' as TranslationKey, description: event.resource }
        }
        return { key: mapped.key, description: event.resource }
      })()
      const approvalLabel =
        event.operation === 'approval' && event.status !== 'active' && event.status !== 'pending'
          ? {
              label: { kind: 'key' as const, key: 'actActionBlocked' as TranslationKey },
              description: event.resource,
            }
          : event.operation === 'approval' && event.resource
            ? {
                label: {
                  kind: 'key' as const,
                  key: 'actApprovalTool' as TranslationKey,
                  params: { tool: humanToolAction(event.resource.slice(0, 40)) },
                },
                description: undefined,
              }
            : {
                label: { kind: 'key' as const, key: recoveryLabel.key },
                description: recoveryLabel.description,
              }
      return {
        id: event.eventId,
        operation: event.operation,
        icon: mapped.icon,
        status: event.status,
        startedAt: event.timestamp,
        endedAt: event.endedAt,
        label: approvalLabel.label,
        description: approvalLabel.description,
        event,
      }
    }
    case 'server_tool': {
      const step = event.step!
      if (step.type === 'search') {
        const wip = event.status === 'active'
        return {
          id: event.eventId,
          operation: event.operation,
          icon: event.status === 'failed' ? 'search-x' : 'search',
          status: event.status,
          startedAt: event.timestamp,
          label: {
            kind: 'key',
            key: wip
              ? 'actSearchingWeb'
              : event.status === 'failed'
                ? 'actSearchFailed'
                : step.results.length > 0
                  ? 'actFoundSources'
                  : 'actSearchNoResults',
            params: wip ? undefined : { count: String(step.results.length) },
          },
          description: wip ? step.queries[0] : undefined,
          event,
        }
      }
      const pages = step.type === 'open' ? step.pages : step.type === 'read_link' ? step.links : undefined
      const allFailed =
        pages !== undefined && pages.length > 0 && pages.every((page) => page.status === 'failed')
      return {
        id: event.eventId,
        operation: 'web.read',
        icon: allFailed ? 'search-x' : 'globe',
        status: allFailed ? 'failed' : event.status,
        startedAt: event.timestamp,
        label: { kind: 'key', key: allFailed ? 'actPagesFailed' : 'actReadingPages' },
        description: pages?.[0]?.title,
        event,
      }
    }
    case 'image_progress': {
      const step = event.step as Extract<Step, { type: 'image' }>
      const running = event.status === 'active'
      return {
        id: event.eventId,
        operation: 'image.generate',
        icon: 'image',
        status: event.status,
        startedAt: step.block.startedAt,
        label: {
          kind: 'key',
          key: running ? 'actCreatingImage' : event.status === 'failed' ? 'actImageFailed' : 'actCreatedImage',
        },
        event,
      }
    }
    case 'research_progress': {
      const step = event.step as Extract<Step, { type: 'research' }>
      return {
        id: event.eventId,
        operation: 'research',
        icon: 'book',
        status: event.status,
        startedAt: step.block.startedAt,
        endedAt: step.block.endedAt,
        label: {
          kind: 'key',
          key:
            event.status === 'active'
              ? 'actResearching'
              : event.status === 'failed'
                ? 'actResearchFailed'
                : 'actResearched',
        },
        params: { count: String(step.block.sources) },
        event,
      }
    }
    case 'plan_progress': {
      const step = event.step as Extract<Step, { type: 'plan' }>
      return {
        id: event.eventId,
        operation: 'plan',
        icon: 'plan',
        status: event.status,
        startedAt: step.block.startedAt,
        endedAt: step.block.endedAt,
        label: { kind: 'key', key: 'actPlanning' },
        params: {
          done: String(step.block.items.filter((item) => item.status === 'done' || item.status === 'failed').length),
          total: String(step.block.items.length),
        },
        event,
      }
    }
    case 'model_thinking':
      return {
        id: event.eventId,
        operation: 'thinking',
        icon: 'thinking',
        status: 'completed',
        label: { kind: 'key', key: 'messageThinking' },
        event,
      }
    case 'model_narration':
      return {
        id: event.eventId,
        operation: 'narration',
        icon: 'sparkles',
        status: 'completed',
        label: { kind: 'key', key: 'actNarration' },
        event,
      }
    default:
      return null
  }
}

export const deriveActivityTimeline = (
  steps: Step[],
  options: { streaming: boolean; variant: 'chat' | 'agent' }
): ActivityTimeline => {  const { streaming, variant } = options
  const events: ActivityEvent[] = []
  const seen = new Set<string>()

  const push = (event: ActivityEvent | null) => {
    if (!event) {
      return
    }
    if (seen.has(event.eventId)) {
      return
    }
    seen.add(event.eventId)
    events.push(event)
  }

  for (const step of steps) {
    switch (step.type) {
      case 'agent_tool':
        push(eventFromAgentStep(step.block, streaming))
        break
      case 'execution':
        for (const item of step.items) {
          push(eventFromStage(item.stage, streaming))
          for (const tool of item.tools) {
            push(eventFromAgentStep(tool, streaming))
          }
        }
        break
      case 'search':
        push({
          eventId: step.key,
          eventType: 'server_tool',
          operation: step.kind === 'image_search' || step.kind === 'deep_image_search' ? 'image.generate' : 'web.search',
          resource: step.queries[0],
          status:
            step.status === 'wip'
              ? streaming
                ? 'active'
                : 'failed'
              : step.status === 'failed'
                ? 'failed'
                : 'completed',
          timestamp: events.length + 1,
          sourceCount: step.results.length,
          step,
        })
        break
      case 'open':
      case 'find':
      case 'read_link':
        push({
          eventId: step.key,
          eventType: 'server_tool',
          operation: 'web.read',
          status: 'completed',
          timestamp: events.length + 1,
          step,
        })
        break
      case 'thinking':
      case 'text':
        push({
          eventId: step.key,
          eventType: step.type === 'thinking' ? 'model_thinking' : 'model_narration',
          operation: step.type === 'thinking' ? 'thinking' : 'narration',
          status: 'completed',
          timestamp: 0,
          step,
        })
        break
      case 'image':
        push({
          eventId: step.key,
          eventType: 'image_progress',
          operation: 'image.generate',
          status: step.block.image.url ? 'completed' : streaming ? 'active' : 'failed',
          timestamp: step.block.startedAt ?? 0,
          step,
        })
        break
      case 'research':
        push({
          eventId: step.key,
          eventType: 'research_progress',
          operation: 'research',
          status:
            step.block.phase === 'done'
              ? 'completed'
              : step.block.phase === 'failed'
                ? 'failed'
                : streaming
                  ? 'active'
                  : 'failed',
          timestamp: step.block.startedAt,
          endedAt: step.block.endedAt,
          step,
        })
        break
      case 'plan':
        push({
          eventId: step.key,
          eventType: 'plan_progress',
          operation: 'plan',
          status:
            step.block.state === 'draft'
              ? 'pending'
              : step.block.state === 'cancelled'
                ? 'cancelled'
                : 'completed',
          timestamp: step.block.startedAt,
          endedAt: step.block.endedAt,
          step,
        })
        break
      case 'plugin_auth':
        push({
          eventId: step.key,
          eventType: 'engine_stage',
          operation: 'approval',
          status: 'pending',
          timestamp: step.block.createdAt,
          resource: step.block.app,
          step,
        })
        break
    }
  }

  const presentable = events.filter(
    (event) => !event.internal || event.status === 'failed'
  )

  const collapsed: ActivityEvent[] = []
  /** أحداث استوعبها الانهيار/الدمج — تُستثنى من عدّاد الملخص مرة واحدة */
  const absorbed = new Set<string>()
  for (const event of presentable) {
    const last = collapsed.at(-1)
    if (
      event.eventType === 'engine_stage' &&
      event.stage === 'verification' &&
      event.status === 'completed' &&
      last?.eventType === 'engine_stage' &&
      last.stage === 'verification' &&
      last.status === 'completed'
    ) {
      absorbed.add(event.eventId)
      collapsed[collapsed.length - 1] = {
        ...last,
        eventId: `verify-merged-${last.eventId}-${collapsed.length}`,
        endedAt: event.endedAt ?? last.endedAt,
        durationMs: Math.max(0, (event.endedAt ?? last.endedAt ?? 0) - last.timestamp),
        resource: event.resource ?? last.resource,
      }
      continue
    }
    collapsed.push(event)
  }

  const items: ActivityItem[] = []
  let fileRun: ActivityItem[] = []
  let verifyBridge: ActivityItem[] = []
  const flushFileRun = () => {
    if (fileRun.length >= GROUP_MIN) {
      const created = fileRun.filter((item) => item.operation === 'file.create').length
      items.push({
        id: `group-${fileRun[0].id}-${fileRun.length}`,
        operation: 'file.edit',
        icon: created === fileRun.length ? 'folder-plus' : 'file-code',
        status: 'completed',
        startedAt: fileRun[0].startedAt,
        endedAt: fileRun.at(-1)?.endedAt,
        label: {
          kind: 'key',
          key: created === fileRun.length ? 'actGroupCreated' : created > 0 ? 'actGroupUpdated' : 'actGroupEdited',
          params: { count: String(fileRun.length) },
        },
        children: fileRun,
      })
    } else {
      items.push(...fileRun)
    }
    fileRun = []
    items.push(...verifyBridge)
    verifyBridge = []
  }
  for (const event of collapsed) {
    const item = itemFromEvent(event)
    if (!item) {
      continue
    }
    const isCompletedFileOp =
      variant === 'agent' &&
      FILE_GROUP_OPERATIONS.has(event.operation) &&
      event.status === 'completed'
    const isCompletedVerification =
      event.eventType === 'engine_stage' &&
      event.stage === 'verification' &&
      event.status === 'completed'
    if (isCompletedFileOp) {
      fileRun.push(item)
      continue
    }
    if (isCompletedVerification && fileRun.length > 0) {
      const lastBridge = verifyBridge.at(-1)
      if (lastBridge?.event?.eventType === 'engine_stage' && lastBridge.event.stage === 'verification') {
        absorbed.add(event.eventId)
        verifyBridge[verifyBridge.length - 1] = {
          ...lastBridge,
          endedAt: item.endedAt ?? lastBridge.endedAt,
          description: item.description ?? lastBridge.description,
          event: {
            ...lastBridge.event,
            endedAt: item.event?.endedAt ?? lastBridge.event.endedAt,
            resource: item.event?.resource ?? lastBridge.event.resource,
          },
        }
      } else {
        verifyBridge.push(item)
      }
      continue
    }
    flushFileRun()
    items.push(item)
  }
  flushFileRun()

  const activeCandidates = presentable
    .filter((event) => event.status === 'active' || event.status === 'pending')
    .map((event) => itemFromEvent(event))
    .filter((item): item is ActivityItem => item !== null)
  const active =
    activeCandidates.find((item) => item.operation === 'approval') ??
    activeCandidates.filter((item) => item.operation !== 'thinking' && item.operation !== 'narration').at(-1) ??
    activeCandidates.at(-1) ??
    null

  const external = collapsed.filter(
    (event) =>
      !absorbed.has(event.eventId) &&
      event.eventType !== 'model_thinking' &&
      event.eventType !== 'model_narration' &&
      !event.internal
  )
  const completedExternal = external.filter((event) => event.status === 'completed')
  const summary: ActivitySummary | null =
    completedExternal.length > 0
      ? {
          actions: completedExternal.length,
          files: completedExternal.filter((event) => FILE_GROUP_OPERATIONS.has(event.operation)).length,
          searches: completedExternal.filter((event) => event.operation === 'web.search').length,
          durationMs: Math.max(
            0,
            (external.at(-1)?.endedAt ?? external.at(-1)?.timestamp ?? 0) - (external[0]?.timestamp ?? 0)
          ),
        }
      : null

  return {
    items,
    active,
    doneCount: completedExternal.length,
    summary,
    empty: items.length === 0,
  }
}

/* ==================== الجولة 15 — النظام الموحّد: رأس المدة + الأمر + التحرية ==================== */

/** حالة رأس الجدول: تعمل الآن / عملت / اكتملت / فشلت / أُلغيت — من طوابع حقيقية فقط */
export type ActivityHeaderPhase = 'working' | 'worked' | 'completed' | 'failed' | 'cancelled'

export type ActivityHeader = {
  phase: ActivityHeaderPhase
  /** المدة الحقيقية: أول حدث ← آخر نهاية (أو الآن أثناء البث) */
  durationMs: number
  /** لا توجد أحداث ملموسة — لا رأس إطلاقاً */
  empty: boolean
}

/**
 * رأس الجدول من الأحداث الحقيقية: البث = working (تُحدَّث بالنبضة)، النهاية =
 * worked (مدة ≥ 2s) أو completed (أقصر)، والنتيجة الفعلية للرسالة (خطأ/إيقاف
 * مستخدم) تسبق كليهما — لا نجاح مُصنَّع ولا مدة مختلقة.
 */
export const deriveActivityHeader = (
  steps: Step[],
  options: { streaming: boolean; outcome?: 'failed' | 'cancelled'; /** زمن النبضة الحية — يجعل الرأس يتقدم ثانية بثانية */
  now?: number }
): ActivityHeader => {
  const { streaming, outcome, now = Date.now() } = options
  let first = Number.POSITIVE_INFINITY
  let last = 0
  for (const step of steps) {
    // كتلة واحدة (معظم الخطوات) أو بلوكات متعددة (التفكير) — الطوابع حقيقية فقط
    const spans: Array<{ startedAt?: number; endedAt?: number }> = []
    if ('block' in step) {
      spans.push((step.block as { startedAt?: number; endedAt?: number }) ?? {})
    }
    if ('blocks' in step) {
      for (const block of (step.blocks as Array<{ startedAt?: number; endedAt?: number }>) ?? []) {
        spans.push(block ?? {})
      }
    }
    for (const span of spans) {
      const started = span.startedAt
      const ended = span.endedAt
      if (typeof started === 'number' && started > 0) {
        first = Math.min(first, started)
      }
      if (typeof ended === 'number' && ended > 0) {
        last = Math.max(last, ended)
      } else if (typeof started === 'number' && started > 0) {
        last = Math.max(last, started)
      }
    }
  }
  if (!Number.isFinite(first) || last <= 0) {
    /* v2.2 — لا اكتمال كاذب لرد منقطع: رد أُلغي/فشل قبل أول طابع زمني
       (قطع المستخدم قبل أول بلوك) يعرض نتيجته الفعلية، لا «Completed». */
    if (!streaming && outcome) {
      return { phase: outcome, durationMs: 0, empty: true }
    }
    return { phase: streaming ? 'working' : 'completed', durationMs: 0, empty: true }
  }
  const durationMs = Math.max(0, (streaming ? now : last) - first)
  const phase: ActivityHeaderPhase = streaming
    ? 'working'
    : outcome === 'failed'
      ? 'failed'
      : outcome === 'cancelled'
        ? 'cancelled'
        : durationMs >= 2000
          ? 'worked'
          : 'completed'
  return { phase, durationMs, empty: false }
}

/** مفاتيح الإدخال التي تحمل الأمر الفعلي (بترتيب الأولوية) */
const COMMAND_INPUT_KEYS = ['command', 'cmd', 'script', 'code', 'expression'] as const

/**
 * الأمر المنفَّذ فعلياً من إدخال الخطوة الخام — لا اختراع: يُقرأ من المفتاح
 * الحقيقي الأول الموجود، ويُعيد null لأدوات الملفات/البحث (تفاصيلها ليست أوامر).
 */
export const commandOfStep = (step?: Step): string | null => {
  if (!step || step.type !== 'agent_tool') {
    return null
  }
  const input = step.block.input ?? {}
  for (const key of COMMAND_INPUT_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return null
}

/* تحرية الأسرار: مفاتيح API/توكنات/كلمات مرور لا تُعرض في الأمر أو المخرجات.
   القيم الطويلة تُستبدل بـ «…» مع إبقاء أول 4 أحرف للتمييز فقط. */
const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\bghp_[A-Za-z0-9]{8,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}/g,
  /\bglpat-[A-Za-z0-9_-]{8,}/g,
  /\bxox[bpas]-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{8,}/g,
  /(authorization|api[-_]?key|token|password|secret|bearer)\s*[:=]\s*\S+/gi,
]

export const redactSecrets = (text: string): string => {
  let out = text
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match) => {
      const head = match.slice(0, 4)
      return `${head}…`
    })
  }
  return out
}

/** الحالة الطرفية لأداة تنفيذ: exited / running / failed — كلمة حقيقية لا زخرفة */
export const executionStatusOf = (
  status: ActivityStatus
): 'exited' | 'running' | 'failed' | 'cancelled' =>
  status === 'completed'
    ? 'exited'
    : status === 'active' || status === 'pending'
      ? 'running'
      : status === 'cancelled' || status === 'skipped'
        ? 'cancelled'
        : 'failed'

/** رمز الخروج الحقيقي إن وُجد في المخرجات — وإلا فلا رقم مختلق */
export const exitCodeOf = (detail: string, status: ActivityStatus): number | null => {
  const match = detail.match(/exit(?:\s*code)?\s*[:=]?\s*(\d{1,4})/i)
  if (match?.[1]) {
    return Number(match[1])
  }
  if (status === 'completed') {
    return 0
  }
  if (status === 'failed') {
    return 1
  }
  return null
}
