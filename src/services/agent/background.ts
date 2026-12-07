/**
 * Background Tasks（v1.18.0 · مهام خلفية طويلة الأمد — الوكيل المستقل）:
 * طابور حالة نقي (آلة حالات قابلة للاختبار حتميًا) — التنفيذ الفعلي داخل Web
 * Worker عند التوصيل في stream.ts (بنمط موظف pyodide القائم)، والنطاق هنا يحكم:
 * سقف تزامن 2، جدار زمني لكل مهمة، إلغاء بروتوكولي (النتيجة المقرنة Cancelled)،
 * ورمز استئناف من نقاط التفتيش (checkpoints.ts نطاقها الثمانية الخلفية المنفصلة).
 *
 * صفر اعتماديات — Node مباشرة؛ العقد بنيوي ولا يلمس أي سلوك قائم.
 */

export type BackgroundStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

export type BackgroundTask = {
  id: string
  goal: string
  status: BackgroundStatus
  createdAt: number
  startedAt?: number
  endedAt?: number
  /** جدار زمني بالميلي (افتراضي loopDeadlineMinutes القائم × 60k) */
  deadlineMs: number
  /** ميزانية خطوات مستقلة عن الجلسة الحية */
  stepBudget: number
  stepsUsed: number
  /** رمز الاستئناف من آخر نقطة تفتيش (sanitizeTrailForResume عند التوصيل) */
  resumeToken?: string
  /** سبب النهاية (تشخيص صادق) */
  outcome?: string
}

export type BackgroundQueueError =
  | 'queue_paused'
  | 'concurrency_cap'
  | 'unknown_task'
  | 'not_running'
  | 'budget_exhausted'

/** سقف التزامن (المخاطر: استهلاك موارد — بند 7 من جدول المخاطر) */
export const MAX_CONCURRENT_BACKGROUND = 2
export const DEFAULT_BG_DEADLINE_MS = 30 * 60 * 1000
export const DEFAULT_BG_STEP_BUDGET = 64

export type BackgroundQueue = {
  tasks: BackgroundTask[]
  enqueue: (goal: string, opts?: { deadlineMs?: number; stepBudget?: number; now?: number }) => BackgroundTask
  /** يرفع ما يمكن رفعه من الطابور (سقف التزامن) ويعيد المعرفات المنطلقة */
  pump: (now?: number) => string[]
  advance: (id: string, now?: number) => { ok: true } | { ok: false; error: BackgroundQueueError }
  /** استهلاك خطوة: يرصد الميزانية ويكشف الاستنفاد */
  spendStep: (id: string) => { ok: true; remaining: number } | { ok: false; error: BackgroundQueueError }
  cancel: (id: string, now?: number) => { ok: true } | { ok: false; error: BackgroundQueueError }
  pause: (id: string) => { ok: true } | { ok: false; error: BackgroundQueueError }
  resume: (id: string, token: string, now?: number) => { ok: true } | { ok: false; error: BackgroundQueueError }
  /** جدار زمني: المهام المتجاوزة تفشل بoutcome واضح (لا تعليق صامت) */
  enforceDeadlines: (now: number) => string[]
  byStatus: (status: BackgroundStatus) => BackgroundTask[]
  /** رموز استئناف للمهام التي كانت تعمل (بعد إغلاق الصفحة) */
  resumable: () => BackgroundTask[]
}

let seqCounter = 0

export const createBackgroundQueue = (): BackgroundQueue => {
  const tasks: BackgroundTask[] = []

  const find = (id: string): BackgroundTask | undefined => tasks.find((t) => t.id === id)

  const finish = (task: BackgroundTask, status: 'done' | 'failed' | 'cancelled', outcome: string, now: number) => {
    task.status = status
    task.outcome = outcome
    task.endedAt = now
  }

  const pump = (now: number = Date.now()): string[] => {
    const started: string[] = []
    for (const task of tasks) {
      if (task.status !== 'queued') {
        continue
      }
      const running = tasks.filter((t) => t.status === 'running').length
      if (running >= MAX_CONCURRENT_BACKGROUND) {
        break
      }
      task.status = 'running'
      task.startedAt = now
      started.push(task.id)
    }
    return started
  }

  return {
    tasks,
    enqueue: (goal, opts = {}, ) => {
      seqCounter += 1
      const task: BackgroundTask = {
        id: `bg_${seqCounter}`,
        goal: goal.slice(0, 200),
        status: 'queued',
        createdAt: opts.now ?? Date.now(),
        deadlineMs: opts.deadlineMs ?? DEFAULT_BG_DEADLINE_MS,
        stepBudget: opts.stepBudget ?? DEFAULT_BG_STEP_BUDGET,
        stepsUsed: 0,
      }
      tasks.push(task)
      return task
    },
    pump,
    advance: (id, _now) => {
      const task = find(id)
      if (!task) return { ok: false, error: 'unknown_task' }
      if (task.status !== 'running') return { ok: false, error: 'not_running' }
      return { ok: true }
    },
    spendStep: (id) => {
      const task = find(id)
      if (!task) return { ok: false, error: 'unknown_task' }
      if (task.status !== 'running') return { ok: false, error: 'not_running' }
      task.stepsUsed += 1
      if (task.stepsUsed > task.stepBudget) {
        finish(task, 'failed', 'budget_exhausted', Date.now())
        return { ok: false, error: 'budget_exhausted' }
      }
      return { ok: true, remaining: task.stepBudget - task.stepsUsed }
    },
    cancel: (id, now = Date.now()) => {
      const task = find(id)
      if (!task) return { ok: false, error: 'unknown_task' }
      if (task.status === 'done' || task.status === 'failed' || task.status === 'cancelled') {
        return { ok: false, error: 'not_running' }
      }
      finish(task, 'cancelled', 'user_cancelled (protocol result paired — no orphan tool calls)', now)
      return { ok: true }
    },
    pause: (id) => {
      const task = find(id)
      if (!task || task.status !== 'running') return { ok: false, error: 'not_running' }
      task.status = 'paused'
      return { ok: true }
    },
    resume: (id, token, now = Date.now()) => {
      const task = find(id)
      if (!task) return { ok: false, error: 'unknown_task' }
      if (task.status !== 'paused') return { ok: false, error: 'not_running' }
      // رمز الاستئناف إلزامي — لا استئناف بلا نقطة تفتيش صالحة
      if (!token || token.length < 4) {
        return { ok: false, error: 'not_running' }
      }
      task.resumeToken = token
      task.status = 'running'
      task.startedAt = now
      return { ok: true }
    },
    enforceDeadlines: (now) => {
      const expired: string[] = []
      for (const task of tasks) {
        if (task.status === 'running' && task.startedAt !== undefined && now - task.startedAt > task.deadlineMs) {
          finish(task, 'failed', `deadline exceeded (${Math.round(task.deadlineMs / 60000)}min)`, now)
          expired.push(task.id)
        }
      }
      return expired
    },
    byStatus: (status) => tasks.filter((t) => t.status === status),
    resumable: () => tasks.filter((t) => t.status === 'paused' || (t.status === 'running' && t.resumeToken)),
  }
}
