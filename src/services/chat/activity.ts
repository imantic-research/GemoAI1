import type { TranslationKey } from '../../i18n/index.js'
import { translate } from '../../i18n/index.js'
import type { ToolRunReason, ProcessStageId, ToolStepPart } from '../tools/types.js'
import type { Step } from './view.js'

export type ActivityStatus = 'pending' | 'active' | 'completed' | 'failed' | 'cancelled' | 'skipped'

export type ActivityOperation =
  | 'file.download'
  | 'file.op'
  | 'web.search'
  | 'web.read'
  | 'image.generate'
  | 'research'
  | 'plan'
  | 'thinking'
  | 'verification'
  | 'recovery'
  | 'memory.write'
  | 'memory.search'
  | 'context.compact'
  | 'skill.write'
  | 'skill.list'
  | 'other'

export type ActivityEventType =
  | 'tool_lifecycle'
  | 'engine_stage'
  | 'server_tool'
  | 'model_thinking'
  | 'research_progress'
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
  result?: ToolStepPart['result']
  error?: string
  /** الخطوة الخام التي وُلد منها الحدث (للتفاصيل التفاعلية الغنية) */
  step?: Step
  /** المرحلة الأصلية (أحداث engine_stage فقط) */
  stage?: ProcessStageId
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
  | 'database'
  | 'compress'
  | 'sparkles'
  | 'puzzle'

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

export const toolActivity = (tool: string, step: Pick<ToolStepPart, 'input' | 'status'>): ToolMapping => {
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
  // Only tools registered in tools/core/registry.ts have presentation entries.
  switch (tool) {
    case 'web_search':
      return { operation: 'web.search', icon: 'search', label: { kind: 'key', key: settledDone ? 'actSearchedWeb' : 'actSearchingWeb' } }
    case 'web_open':
      return { operation: 'web.read', icon: 'globe', label: { kind: 'key', key: settledDone ? 'actReadPage' : 'actReadingPage' } }
    case 'web_download':
      return fileOp('file.download', 'download', { run: 'actDownloadingFile', done: 'actDownloadedFile' }, path || asText(input.url, 60))
    case 'http_request':
      return { operation: 'web.read', icon: 'globe', label: { kind: 'key', key: settledDone ? 'actCalledApi' : 'actCallingApi' } }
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
  // Minimum 1s: sub-second reasoning reads "Thought for 1s", never "0s".
  const seconds = Math.max(1, Math.round(durationMs / 1000))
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

const stepStatus = (status: ToolStepPart['status'], streaming: boolean): ActivityStatus => {
  if (status === 'running') {
    return streaming ? 'active' : 'skipped'
  }
  if (status === 'done') {
    return 'completed'
  }
  if (status === 'failed') {
    return 'failed'
  }
  const reason = status as ToolRunReason
  if (reason === 'user_cancelled' || reason === 'aborted' || reason === 'interrupted') {
    return 'cancelled'
  }
  return 'failed'
}

const stageStatus = (status: 'active' | 'done' | 'failed', streaming: boolean): ActivityStatus => {
  if (status === 'active') {
    return streaming ? 'active' : 'skipped'
  }
  return status === 'done' ? 'completed' : 'failed'
}

const eventFromToolStep = (step: ToolStepPart, streaming: boolean): ActivityEvent => {
  const status = stepStatus(step.status, streaming)
  const mapped = toolActivity(step.tool, step)
  return {
    eventId: step.id,
    toolCallId: step.id,
    eventType: 'tool_lifecycle',
    operation: mapped.operation,
    resource: step.label || undefined,
    // Every tool call keeps its real lifecycle: active, completed, failed.
    status,
    timestamp: step.startedAt,
    endedAt: step.endedAt,
    durationMs: step.endedAt ? Math.max(0, step.endedAt - step.startedAt) : undefined,
    result: step.result,
    error: status === 'failed' ? step.result?.summary || step.result?.detail?.slice(0, 200) : undefined,
    step: { type: 'tool', key: step.id, block: step },
  }
}

type StageBlock = { id: string; stage: ProcessStageId; status: 'active' | 'done' | 'failed'; detail?: string; startedAt: number; endedAt?: number }

const stageMapping = (
  stage: ProcessStageId
): { operation: ActivityOperation; icon: ActivityIcon; key: TranslationKey } | null => {
  switch (stage) {
    case 'planning':
      return { operation: 'plan', icon: 'plan', key: 'actPlanning' }
    case 'error_recovery':
      return { operation: 'recovery', icon: 'life-buoy', key: 'actRecovering' }
    case 'verification':
      return { operation: 'verification', icon: 'shield', key: 'actVerifying' }
    case 'completion':
      return { operation: 'verification', icon: 'shield', key: 'actCompleted' }
    case 'delegation':
      return { operation: 'plan', icon: 'plan', key: 'actPlanning' }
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

const FILE_GROUP_OPERATIONS: ReadonlySet<ActivityOperation> = new Set<ActivityOperation>([
  'file.download',
])

const GROUP_MIN = 3

const itemFromEvent = (event: ActivityEvent): ActivityItem | null => {
  switch (event.eventType) {
    case 'tool_lifecycle': {
      const block = (event.step as Extract<Step, { type: 'tool' }>).block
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
      return {
        id: event.eventId,
        operation: event.operation,
        icon: mapped.icon,
        status: event.status,
        startedAt: event.timestamp,
        endedAt: event.endedAt,
        label: { kind: 'key', key: recoveryLabel.key },
        description: recoveryLabel.description,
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
                : event.status === 'skipped'
                  ? 'actStatusSkipped'
                  : step.results.length > 0
                    ? 'actSearchedWeb'
                    : 'actSearchNoResults',
          },
          description: wip ? step.queries[0] : undefined,
          event,
        }
      }
      const pages = step.type === 'open' ? step.pages : step.type === 'read_link' ? step.links : undefined
      const patterns = step.type === 'find' ? step.patterns : undefined
      const allFailed =
        (pages !== undefined && pages.length > 0 && pages.every((page) => page.status === 'failed')) ||
        (patterns !== undefined &&
          patterns.length > 0 &&
          patterns.every((pattern) => pattern.status === 'failed'))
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
                : event.status === 'skipped'
                  ? 'actResearchSkipped'
                  : 'actResearched',
        },
        params: { count: String(step.block.sources) },
        event,
      }
    }
    case 'model_thinking':
      return {
        id: event.eventId,
        operation: 'thinking',
        icon: 'thinking',
        status: event.status === 'active' ? 'active' : 'completed',
        startedAt: event.timestamp,
        label: { kind: 'key', key: 'messageThinking' },
        event,
      }
    default:
      return null
  }
}

export const deriveActivityTimeline = (
  steps: Step[],
  options: { streaming: boolean; variant: 'compact' | 'full' }
): ActivityTimeline => {
  const { streaming, variant } = options
  const clockNow = Date.now()
  const realTime = (value: number | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : Number.NaN
  const thinkingTime = (blocks: ReadonlyArray<{ startedAt?: number; endedAt?: number }>): number => {
    let earliest = Number.NaN
    for (const block of blocks) {
      const candidate = realTime(block.startedAt) || realTime(block.endedAt)
      if (Number.isFinite(candidate) && (!Number.isFinite(earliest) || candidate < earliest)) {
        earliest = candidate
      }
    }
    return earliest
  }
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
      case 'tool':
        push(eventFromToolStep(step.block, streaming))
        break
      case 'execution':
        for (const item of step.items) {
          push(eventFromStage(item.stage, streaming))
          for (const tool of item.tools) {
            push(eventFromToolStep(tool, streaming))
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
                : 'skipped'
              : step.status === 'failed'
                ? 'failed'
                : 'completed',
          timestamp: Number.NaN,
          sourceCount: step.results.length,
          step,
        })
        break
      case 'open':
      case 'find':
      case 'read_link': {
        const statuses =
          step.type === 'open'
            ? step.pages.map((page) => page.status)
            : step.type === 'read_link'
              ? step.links.map((page) => page.status)
              : step.patterns.map((pattern) => pattern.status)
        const anyWip = statuses.includes('wip')
        const allFailed = statuses.length > 0 && statuses.every((status) => status === 'failed')
        push({
          eventId: step.key,
          eventType: 'server_tool',
          operation: 'web.read',
          status: anyWip ? (streaming ? 'active' : 'skipped') : allFailed ? 'failed' : 'completed',
          timestamp: Number.NaN,
          step,
        })
        break
      }
      case 'thinking': {
        // A thinking row is active while any of its blocks is still open.
        const open = streaming && step.blocks.some((block) => block.startedAt !== undefined && block.endedAt === undefined)
        push({
          eventId: step.key,
          eventType: 'model_thinking',
          operation: 'thinking',
          status: open ? 'active' : 'completed',
          timestamp: thinkingTime(step.blocks),
          step,
        })
        break
      }
      case 'image':
        push({
          eventId: step.key,
          eventType: 'image_progress',
          operation: 'image.generate',
          status: step.block.image.url ? 'completed' : streaming ? 'active' : 'skipped',
          timestamp: realTime(step.block.startedAt),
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
                  : 'skipped',
          timestamp: realTime(step.block.startedAt),
          endedAt: step.block.endedAt,
          step,
        })
        break
    }
  }

  // Real time only: reuse the event's own stamp, else its nearest real neighbour,
  // else the derivation clock (never a sequence index or a made-up zero).
  let lastReal = Number.NaN
  for (const event of events) {
    if (Number.isFinite(event.timestamp)) lastReal = event.timestamp
    else if (Number.isFinite(lastReal)) event.timestamp = lastReal
  }
  let nextReal = Number.NaN
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (Number.isFinite(event.timestamp)) nextReal = event.timestamp
    else if (Number.isFinite(nextReal)) event.timestamp = nextReal
  }
  for (const event of events) {
    if (!Number.isFinite(event.timestamp)) event.timestamp = clockNow
  }
  // Final order follows the real clock; equal stamps keep their block order.
  events.sort((a, b) => a.timestamp - b.timestamp)

  // One thinking event per reply, keeping the first eventId so the row never remounts.
  const thinkingEvents = events.filter((event) => event.eventType === 'model_thinking')
  const thinkingCarrier = thinkingEvents[0] ?? null
  if (thinkingCarrier && thinkingEvents.length > 1) {
    for (const extra of thinkingEvents.slice(1)) {
      if (
        thinkingCarrier.step?.type === 'thinking' &&
        extra.step?.type === 'thinking'
      ) {
        thinkingCarrier.step = {
          ...thinkingCarrier.step,
          blocks: [...thinkingCarrier.step.blocks, ...extra.step.blocks],
        }
      }
      if (extra.endedAt && (!thinkingCarrier.endedAt || extra.endedAt > thinkingCarrier.endedAt)) {
        thinkingCarrier.endedAt = extra.endedAt
      }
    }
  }

  // No silent hiding: every event the engine produced stays in the timeline.
  const presentable = events.filter((event) => event.eventType !== 'model_thinking' || event === thinkingCarrier)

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
        endedAt: event.endedAt ?? last.endedAt,
        durationMs: Math.max(0, (event.endedAt ?? last.endedAt ?? 0) - last.timestamp),
        resource: event.resource ?? last.resource,
      }
      continue
    }
    // One row for one recovery episode: retry attempts collapse into the first
    // attempt's row (start time and id stay stable while the detail updates).
    if (
      event.eventType === 'engine_stage' &&
      event.stage === 'error_recovery' &&
      last?.eventType === 'engine_stage' &&
      last.stage === 'error_recovery'
    ) {
      absorbed.add(event.eventId)
      collapsed[collapsed.length - 1] = {
        ...last,
        status: event.status,
        endedAt: event.endedAt ?? last.endedAt,
        durationMs: Math.max(0, (event.endedAt ?? last.endedAt ?? 0) - last.timestamp),
        resource: event.resource ?? last.resource,
        error: event.error ?? last.error,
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
      items.push({
        id: `group-${fileRun[0].id}`,
        operation: 'file.op',
        icon: 'file-code',
        status: 'completed',
        startedAt: fileRun[0].startedAt,
        endedAt: fileRun.at(-1)?.endedAt,
        label: {
          kind: 'key',
          key: 'actGroupEdited',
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
      variant === 'full' &&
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
    activeCandidates.filter((item) => item.operation !== 'thinking').at(-1) ??
    activeCandidates.at(-1) ??
    null

  const external = collapsed.filter(
    (event) =>
      !absorbed.has(event.eventId) &&
      event.eventType !== 'model_thinking' &&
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

/** أحدث نص حي للرأس: العملية النشطة نفسها (استعلام البحث / الصفحات / نص التفكير) ثم liveTitle. */
export const deriveActivityLiveSub = (
  steps: Step[],
  options: {
    streaming: boolean
    liveTitle?: string
    thinkingReason?: string
    thinkingEnabled?: boolean
  }
): string | undefined => {
  const { streaming, liveTitle, thinkingReason, thinkingEnabled = false } = options
  if (!streaming) {
    return undefined
  }
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]
    if (step.type === 'thinking') {
      if (!thinkingEnabled) {
        continue
      }
      const lastBlock = step.blocks.at(-1)
      const active = lastBlock?.startedAt !== undefined && lastBlock.endedAt === undefined
      if (!active) {
        continue
      }
      // A short live label only — the raw reasoning text lives in the Thinking
      // row below. Dumping it in the header overlapped the header label and
      // repeated the same words twice on one screen.
      return thinkingReason ?? translate('messageThinking')
    }
    if (step.type === 'search') {
      if (step.status !== 'wip') {
        continue
      }
      const query = step.queries.at(-1) ?? ''
      return query ? translate('actLiveSearching', { query }) : translate('actSearchingWeb')
    }
    if (step.type === 'research') {
      const block = step.block
      if (block.phase === 'done' || block.phase === 'failed') {
        continue
      }
      if (block.phase === 'searching') {
        const query = block.queries[Math.min(block.queries.length - 1, block.searched)] ?? block.queries.at(-1) ?? ''
        if (query) {
          return translate('actLiveSearching', { query })
        }
      }
      if (block.phase === 'reading') {
        const total = Math.max(block.read, block.sources, block.queries.length, 1)
        return translate('actLiveReadingPages', { done: String(block.read), total: String(total) })
      }
      if (block.phase === 'analyzing' && block.verification) {
        const verification = block.verification
        const done = verification.corroborated.length + verification.conflicts.length
        const total = Math.max(done + verification.gaps.length, 1)
        return translate('actLiveVerifying', { done: String(done), total: String(total) })
      }
      if (block.phase === 'writing') {
        return translate('researchStatusWriting')
      }
      if (block.phase === 'planning') {
        return translate('researchPhasePlanning')
      }
    }
    if (step.type === 'open' || step.type === 'read_link') {
      const pages = step.type === 'open' ? step.pages : step.links
      if (!pages.some((page) => page.status === 'wip')) {
        continue
      }
      const done = pages.filter((page) => page.status === 'done').length
      return translate('actLiveReadingPages', { done: String(done), total: String(pages.length) })
    }
    if (step.type === 'tool' && step.block.status === 'running') {
      const mapped = toolActivity(step.block.tool, step.block)
      return mapped.label.kind === 'key' ? translate(mapped.label.key, mapped.label.params) : mapped.label.text
    }
  }
  return liveTitle ?? (thinkingEnabled ? translate('messageThinking') : translate('messageResponding'))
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
  /** كل الخطوات المرئية تفكير فقط (يُبسّط العنوان إلى Thinking / Thought for …) */
  thinkingOnly?: boolean
}

/**
 * رأس الجدول من الأحداث الحقيقية: البث = working (تُحدَّث بالنبضة)، النهاية =
 * worked (مع مدة حقيقية) أو completed (بلا مدة)، والنتيجة الفعلية للرسالة
 * (خطأ/إيقاف مستخدم) تسبق كليهما — لا نجاح مُصنَّع ولا مدة مختلقة.
 */
export const deriveActivityHeader = (
  steps: Step[],
  options: { streaming: boolean; outcome?: 'failed' | 'cancelled'; /** زمن النبضة الحية — يجعل الرأس يتقدم ثانية بثانية */
  now?: number }
): ActivityHeader => {
  const { streaming, outcome, now = Date.now() } = options
  const thinkingOnly = steps.length > 0 && steps.every((step) => step.type === 'thinking')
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
       (قطع المستخدم قبل أول بلوك) يعرض نتيجته الفعلية، لا «Done». */
    if (!streaming && outcome) {
      return { phase: outcome, durationMs: 0, empty: true, thinkingOnly }
    }
    return { phase: streaming ? 'working' : 'completed', durationMs: 0, empty: true, thinkingOnly }
  }
  const durationMs = Math.max(0, (streaming ? now : last) - first)
  const phase: ActivityHeaderPhase = streaming
    ? 'working'
    : outcome === 'failed'
      ? 'failed'
      : outcome === 'cancelled'
        ? 'cancelled'
        : durationMs > 0
          ? 'worked'
          : 'completed'
  return { phase, durationMs, empty: false, thinkingOnly }
}

/** مفاتيح الإدخال التي تحمل الأمر الفعلي (بترتيب الأولوية) */
const COMMAND_INPUT_KEYS = ['command', 'cmd', 'script', 'code', 'expression'] as const

/**
 * الأمر المنفَّذ فعلياً من إدخال الخطوة الخام — لا اختراع: يُقرأ من المفتاح
 * الحقيقي الأول الموجود، ويُعيد null لأدوات الملفات/البحث (تفاصيلها ليست أوامر).
 */
export const commandOfStep = (step?: Step): string | null => {
  if (!step || step.type !== 'tool') {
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

const pluralCount = (count: number, singular: string, plural: string): string =>
  `${count} ${count === 1 ? singular : plural}`

/**
 * Concise transcript.rs-style group summary derived strictly from visible
 * timeline items (returns empty string for thinking-only / empty groups so
 * the caller can fall back to "Thinking…" / "Thought it through" / "Working…").
 */
export const deriveActivityGroupSummary = (items: ReadonlyArray<ActivityItem>): string => {
  let commands = 0
  let searches = 0
  let fetches = 0
  let failed = 0
  const edited = new Set<string>()
  let editedFallback = 0

  const visit = (item: ActivityItem) => {
    if (item.children?.length) {
      for (const child of item.children) {
        visit(child)
      }
      return
    }
    if (item.operation === 'thinking') {
      return
    }
    if (item.status === 'failed') {
      failed += 1
    }
    const step = item.event?.step
    if (commandOfStep(step)) {
      commands += 1
      return
    }
    if (FILE_GROUP_OPERATIONS.has(item.operation)) {
      if (item.description) {
        edited.add(item.description)
      } else {
        editedFallback += 1
      }
      return
    }
    if (item.operation === 'web.search' || item.operation === 'research') {
      searches += 1
      return
    }
    if (item.operation === 'web.read') {
      fetches += 1
    }
  }

  for (const item of items) {
    visit(item)
  }

  const parts: string[] = []
  const fileCount = edited.size + editedFallback
  if (commands > 0) parts.push(`ran ${pluralCount(commands, 'command', 'commands')}`)
  if (fileCount > 0) parts.push(`edited ${pluralCount(fileCount, 'file', 'files')}`)
  if (searches > 0) parts.push(`searched ${pluralCount(searches, 'time', 'times')}`)
  if (fetches > 0) parts.push(`read ${pluralCount(fetches, 'page', 'pages')}`)
  if (failed > 0) parts.push(`${failed} failed`)
  return parts.join(' · ')
}

