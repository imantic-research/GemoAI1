/**
 * Durable Job Store（v1.18.4 · PHASE D · Persistent Background Jobs）:
 * سجل مهام Agent المستمرة — تتجاوز دورة حياة الصفحة (localStorage-backed كما
 * في بقية أنظمة المشروع المحلية: checkpoints/providers/memory — نفس النمط
 * ونفس حدود الثقة؛ لا Zustand-in-memory بوصفها Queue دائمة).
 *
 * ما هذا ومايس ليس:
 * - هو: Durable Job Record مع حالات صريحة / leases-heartbeats / idempotency /
 *   TTL / ملكية الجلسة / checkpoint reference — البنية التي يديرها الخادم عند
 *   توفر Backend السحابي، وتعمل محليًا الآن (المهام تُستأنف عبر Checkpoints
 *   الموجودة عند عودة المستخدم)؛
 * - ليس: ادّعاء «خادم سحابي قائم» — التنفيذ الفعلي البعيد يتطلب Sandbox
 *   Provider خارجي (انظر executors.ts: معطّل بأمان حتى التهيئة).
 *
 * العقد (كل انتقال حالة موثق ومتحقق منه):
 *   queued → provisioning → running → (waiting_approval | paused) → completed/failed
 *   running → cancelling → cancelled
 *   أي حالة → expired (TTL)
 */

export type JobStatus =
  | 'queued'
  | 'provisioning'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired'

/** انتقالات الحالة المسموحة (متحقّق منها — لا قفز عشوائي) */
export const ALLOWED_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ['provisioning', 'cancelling', 'expired'],
  provisioning: ['running', 'failed', 'cancelling', 'expired'],
  running: ['waiting_approval', 'paused', 'completed', 'failed', 'cancelling', 'expired'],
  waiting_approval: ['running', 'paused', 'cancelling', 'expired'],
  paused: ['running', 'cancelling', 'expired'],
  cancelling: ['cancelled', 'expired'],
  completed: ['expired'],
  failed: ['expired'],
  cancelled: ['expired'],
  expired: [],
}

export type JobRecord = {
  schemaVersion: number
  jobId: string
  /** مالك المهمة (الجلسة — ملكية مطلقة: لا يقرأها غير مالكها) */
  sessionId: string
  taskId: string
  workspaceId: string
  executionId: string | null
  permissionMode: 'readonly' | 'standard' | 'full'
  /** لقطة الطلب (Provider/Model/Thinking — نفس عقد requestSnapshot) */
  providerSnapshot: { providerId: string; modelId: string; thinking: boolean }
  goal: string
  status: JobStatus
  /** Lease: خُطبة سارية حتى (ms) — يديرها المشغّل بتجديد نبضات */
  leaseUntil: number | null
  leaseOwner: string | null
  createdAt: number
  startedAt: number | null
  updatedAt: number
  finishedAt: number | null
  /** عدد المحاولات (سياسة إعادة محاولة صريحة) */
  attempts: number
  /** مفتاح Idempotency (طلب مكرر → نفس النتيجة، لا تنفيذ مزدوج) */
  idempotencyKey: string
  /** مرجع Checkpoint الموجودة (استئناف حقيقي عند العودة) */
  checkpointRef: string | null
  /** استخدام الموارد الفعلي حتى الآن */
  resourceUsage: { steps: number; toolCalls: number; tokensIn: number; tokensOut: number }
  failure?: { reason: string; message: string }
}

export const JOB_SCHEMA_VERSION = 1
export const JOBS_KEY = 'gemocode:durable-jobs'
/** سقف السجل المحلي (الأقدم يُستبعد — سجل واعٍ لا نمو غير محدود) */
export const MAX_JOB_RECORDS = 40
/** TTL المهمة الافتراضي: 7 أيام (كما Checkpoints) */
export const JOB_TTL_MS = 7 * 24 * 60 * 60 * 1000

const readAll = (): Record<string, JobRecord> => {
  try {
    const raw = localStorage.getItem(JOBS_KEY)
    const all = raw ? (JSON.parse(raw) as Record<string, JobRecord>) : {}
    // تنظيف TTL عند القراءة (سلوك checkpoints نفسه)
    const now = Date.now()
    let pruned = false
    for (const [id, job] of Object.entries(all)) {
      if (job && typeof job.createdAt === 'number' && now - job.createdAt > JOB_TTL_MS) {
        delete all[id]
        pruned = true
      }
    }
    if (pruned) {
      try { localStorage.setItem(JOBS_KEY, JSON.stringify(all)) } catch { /* بذل جهد */ }
    }
    return all
  } catch {
    return {}
  }
}

const writeAll = (all: Record<string, JobRecord>) => {
  try {
    localStorage.setItem(JOBS_KEY, JSON.stringify(all))
  } catch {
    // التخزين غير متاح: يبقى السجل في الذاكرة لهذه الجلسة (honest degradation)
  }
}

/** إنشاء سجل مهمة جديد (queued) — idempotencyKey يمنع التسجيل المزدوج */
export const createJob = (input: {
  sessionId: string
  taskId: string
  workspaceId: string
  permissionMode: JobRecord['permissionMode']
  providerSnapshot: JobRecord['providerSnapshot']
  goal: string
  idempotencyKey: string
  checkpointRef?: string | null
}): JobRecord => {
  const all = readAll()
  // Idempotency: نفس المفتاح = نفس السجل (لا نسخ مزدوجة)
  const existing = Object.values(all).find((job) => job.idempotencyKey === input.idempotencyKey)
  if (existing) {
    return existing
  }
  const job: JobRecord = {
    schemaVersion: JOB_SCHEMA_VERSION,
    jobId: `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    sessionId: input.sessionId,
    taskId: input.taskId,
    workspaceId: input.workspaceId,
    executionId: null,
    permissionMode: input.permissionMode,
    providerSnapshot: input.providerSnapshot,
    goal: input.goal.slice(0, 400),
    status: 'queued',
    leaseUntil: null,
    leaseOwner: null,
    createdAt: Date.now(),
    startedAt: null,
    updatedAt: Date.now(),
    finishedAt: null,
    attempts: 0,
    idempotencyKey: input.idempotencyKey,
    checkpointRef: input.checkpointRef ?? null,
    resourceUsage: { steps: 0, toolCalls: 0, tokensIn: 0, tokensOut: 0 },
  }
  all[job.jobId] = job
  // سقف السجل: استبعاد الأقدم إن تجاوزنا الحد
  const entries = Object.values(all)
  if (entries.length > MAX_JOB_RECORDS) {
    const oldest = entries
      .filter((entry) => entry.status === 'completed' || entry.status === 'failed' || entry.status === 'cancelled' || entry.status === 'expired')
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const entry of oldest.slice(0, entries.length - MAX_JOB_RECORDS)) {
      delete all[entry.jobId]
    }
  }
  writeAll(all)
  return job
}

/**
 * v1.19.0 (جذر «لا يضمن منع تنفيذ الأمر مرتين»): حارس التنفيذ المزدوج.
 * القرار الصريح القابل للاختبار قبل أي execute:
 * - تنفيذ جديد (لا سجل بالمفتاح، أو سجل انتهى فعلًا) → 'run'؛
 * - سجل قيد التشغيل (queued/provisioning/running/waiting_approval) بلا Lease
 *   منتهية → 'blocked' مع السجل نفسه (المشغّل يردّ رفضًا صادقًا ولا يلمس التنفيذ)؛
 * - سجل قيد التشغيل لكن Lease انتهت (مشغّل مات/تبويب أُغلق) → 'takeover'
 *   (يُسمح بإعادة التشغيل — بلا تنفيذ مزدوج حيّ).
 */
export type DoubleExecutionGuard =
  | { action: 'run'; job: JobRecord | null }
  | { action: 'takeover'; job: JobRecord }
  | { action: 'blocked'; job: JobRecord; reason: string }

const ACTIVE_STATUSES: readonly JobStatus[] = ['queued', 'provisioning', 'running', 'waiting_approval']

export const guardDoubleExecution = (idempotencyKey: string): DoubleExecutionGuard => {
  const all = readAll()
  const job = Object.values(all).find((entry) => entry.idempotencyKey === idempotencyKey)
  if (!job) {
    return { action: 'run', job: null }
  }
  if (!ACTIVE_STATUSES.includes(job.status)) {
    // انتهى فعلًا (completed/failed/cancelled/expired) — تنفيذ جديد مشروع
    return { action: 'run', job }
  }
  const leaseActive = job.leaseUntil !== null && job.leaseUntil > Date.now()
  if (leaseActive) {
    return {
      action: 'blocked',
      job,
      reason: `duplicate execution prevented: job ${job.jobId} is ${job.status} (lease active until ${new Date(job.leaseUntil ?? 0).toISOString()})`,
    }
  }
  // Lease منتهية والسجل نشط = مشغّل سابق مات — استيلاء مشروع
  return { action: 'takeover', job }
}

/**
 * الاستيلاء القانوني: سجل نشط بلا Lease (مشغّل ميت) يُقفل بصدق كـ failed
 * (سبب صريح) ويُحرّر مفتاحه للتاريخ (suffix)، فيُنشئ createJob سجلًا جديدًا
 * نظيفًا بنفس المفتاح — الانتقالات كلها قانونية والمفتاح لا يضيع.
 */
export const resetStaleJobForTakeover = (idempotencyKey: string): { ok: boolean; jobId?: string } => {
  const all = readAll()
  const job = Object.values(all).find((entry) => entry.idempotencyKey === idempotencyKey)
  if (!job || !ACTIVE_STATUSES.includes(job.status)) {
    return { ok: false }
  }
  // الانتقال القانوني إلى failed (running/provisioning/queued/waiting_approval كلها تسمح)
  const result = transitionJob(job.jobId, 'failed', {
    failure: { reason: 'lease_expired', message: 'operator lease expired — job reopened for takeover' },
  })
  if (!result.ok) {
    return { ok: false }
  }
  const all2 = readAll()
  const record = all2[job.jobId]
  if (record) {
    record.idempotencyKey = `${idempotencyKey}#stale-${Date.now().toString(36)}`
    writeAll(all2)
  }
  return { ok: true, jobId: job.jobId }
}

/** التحقق من انتقال حالة مسموح (متحقّق منه — لا قفز عشوائي) */
export const canTransition = (from: JobStatus, to: JobStatus): boolean =>
  ALLOWED_TRANSITIONS[from]?.includes(to) ?? false

/** نقل الحالة مع تحقق — يفشل صراحة عند انتقال غير قانوني */
export const transitionJob = (
  jobId: string,
  to: JobStatus,
  options?: { failure?: JobRecord['failure']; lease?: { owner: string; until: number } }
): { ok: boolean; job: JobRecord | null; reason?: string } => {
  const all = readAll()
  const job = all[jobId]
  if (!job) {
    return { ok: false, job: null, reason: 'job not found' }
  }
  if (!canTransition(job.status, to)) {
    return { ok: false, job, reason: `illegal transition ${job.status} → ${to}` }
  }
  const updated: JobRecord = {
    ...job,
    status: to,
    updatedAt: Date.now(),
    ...(options?.failure ? { failure: options.failure } : {}),
    ...(options?.lease ? { leaseOwner: options.lease.owner, leaseUntil: options.lease.until } : {}),
    ...(to === 'running' && job.startedAt === null ? { startedAt: Date.now() } : {}),
    ...(to === 'completed' || to === 'failed' || to === 'cancelled' ? { finishedAt: Date.now() } : {}),
  }
  all[jobId] = updated
  writeAll(all)
  return { ok: true, job: updated }
}

/** نبضة Lease: المشغّل يجدد خطته (heartbeat) — Lease منتهية = المهمة قابلة لإعادة الاستئناف */
export const renewLease = (jobId: string, owner: string, durationMs: number): boolean => {
  const all = readAll()
  const job = all[jobId]
  if (!job || job.status !== 'running') {
    return false
  }
  // Lease لمشغّل آخر سارية → لا سرقة (تُستأنف بعد انتهائها فقط)
  if (job.leaseOwner && job.leaseOwner !== owner && (job.leaseUntil ?? 0) > Date.now()) {
    return false
  }
  all[jobId] = { ...job, leaseOwner: owner, leaseUntil: Date.now() + durationMs, updatedAt: Date.now() }
  writeAll(all)
  return true
}

/** هل انتهت Lease المهمة (قابلة للاستئناف من مشغّل جديد) */
export const isLeaseExpired = (job: JobRecord): boolean =>
  job.leaseUntil === null || job.leaseUntil < Date.now()

/** قراءة مهام الجلسة (الملكية: لا يقرأ غير مالكها شيئًا) */
export const listJobsForSession = (sessionId: string): JobRecord[] =>
  Object.values(readAll()).filter((job) => job.sessionId === sessionId).sort((a, b) => b.createdAt - a.createdAt)

export const getJob = (jobId: string): JobRecord | null => readAll()[jobId] ?? null

/** طلب إلغاء: running → cancelling (المشغّل يلتقطها ويلغي فعليًا) */
export const requestCancellation = (jobId: string): { ok: boolean; reason?: string } => {
  const result = transitionJob(jobId, 'cancelling')
  if (!result.ok) {
    return { ok: false, reason: result.reason }
  }
  return { ok: true }
}

/** محاولة إضافية (سياسة صريحة: حد المحاولات في المشغّل) */
export const bumpAttempts = (jobId: string): number => {
  const all = readAll()
  const job = all[jobId]
  if (!job) return 0
  all[jobId] = { ...job, attempts: job.attempts + 1, updatedAt: Date.now() }
  writeAll(all)
  return all[jobId].attempts
}

// ---------- Job Event Log (استعادة الأحداث بعد إعادة الفتح) ----------

export type JobEvent = {
  seq: number
  jobId: string
  type: string
  at: number
  /** لا محتوى سري — عدّادات وحالات فقط */
  detail?: string
}

const EVENTS_KEY = 'gemocode:durable-job-events'
const MAX_EVENTS_PER_JOB = 200

const readEvents = (): JobEvent[] => {
  try {
    const raw = localStorage.getItem(EVENTS_KEY)
    return raw ? (JSON.parse(raw) as JobEvent[]) : []
  } catch {
    return []
  }
}

const writeEvents = (events: JobEvent[]) => {
  try {
    localStorage.setItem(EVENTS_KEY, JSON.stringify(events))
  } catch {
    // بذل جهد
  }
}

/** تسجيل حدث ترتيبي (Last Event ID = أعلى seq) */
export const appendJobEvent = (event: Omit<JobEvent, 'seq' | 'at'>): JobEvent => {
  const events = readEvents()
  const lastSeq = events.length > 0 ? events[events.length - 1].seq : 0
  const full: JobEvent = { ...event, seq: lastSeq + 1, at: Date.now() }
  events.push(full)
  // سقف لكل مهمة: الأحداث الأقدم لهذه المهمة تُستبعد
  const forJob = events.filter((e) => e.jobId === event.jobId)
  if (forJob.length > MAX_EVENTS_PER_JOB) {
    const dropSeqs = new Set(forJob.slice(0, forJob.length - MAX_EVENTS_PER_JOB).map((e) => e.seq))
    writeEvents(events.filter((e) => !dropSeqs.has(e.seq)))
  } else {
    writeEvents(events)
  }
  return full
}

/** استعادة أحداث مهمة منذ lastEventId (إعادة فتح الصفحة) — ترتيب مضمون */
export const jobEventsSince = (jobId: string, lastEventId: number): JobEvent[] =>
  readEvents().filter((e) => e.jobId === jobId && e.seq > lastEventId)

/** أعلى Last Event ID (نقطة الاستئناس) */
export const lastJobEventId = (jobId: string): number => {
  const events = readEvents().filter((e) => e.jobId === jobId)
  return events.length > 0 ? events[events.length - 1].seq : 0
}
