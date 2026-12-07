/**
 * Background Runner（v1.19.0 · توصيل background.ts بمستهلك إنتاجي حقيقي):
 * الطابور (createBackgroundQueue: سقف تزامن 2 / ميزانية خطوات / جدار زمني /
 * إلغاء بروتوكولي / استئناف بنقطة تفتيش) يحكم الآن مهامًا خلفية حقيقية تُنفَّذ
 * عبر نفس مسار الإرسال الحي الموجود (sendPlainMessageToNewSession) — لا محرك
 * ثانٍ ولا محاكاة عمال Web Worker.
 *
 * الدخول: الأمر الصريح `@background <goal>` من المستخدم (مثل @agent) — مع
 * إعداد backgroundTasks مفعّل (افتراضيًا معطل — لا سلوك جديد يُفرض على أحد).
 * الإكمال يُخطر عبر مركز الإشعارات الحقيقي، والحالة قابلة للاستعلام.
 */

import { createBackgroundQueue, type BackgroundTask } from './background.js'

const queue = createBackgroundQueue()
const timers = new Map<string, ReturnType<typeof setInterval>>()
const completions = new Map<string, { ok: boolean; summary: string }>()

/** ضخّ دوري: جدار زمني + رفع المهام المكفوفة (سقف 2 متزامنة) */
const pump = () => {
  for (const id of queue.enforceDeadlines(Date.now())) {
    const task = queue.tasks.find((t) => t.id === id)
    if (task) {
      completions.set(id, { ok: false, summary: task.outcome ?? 'deadline exceeded' })
      notifyCompletion(task)
    }
  }
  const started = queue.pump()
  for (const id of started) {
    launch(id)
  }
}

let pumping = false
const ensurePump = () => {
  if (pumping) return
  pumping = true
  timers.set('__pump__', setInterval(() => {
    pump()
    const active = queue.byStatus('running').length + queue.byStatus('queued').length
    if (active === 0) {
      const t = timers.get('__pump__')
      if (t) clearInterval(t)
      timers.delete('__pump__')
      pumping = false
    }
  }, 2_000))
}

/** تنفيذ فعلي: نفس مسار الإرسال الحي في جلسة جديدة — بلا محرك ثانٍ */
const launch = async (id: string) => {
  const task = queue.tasks.find((t) => t.id === id)
  if (!task) return
  try {
    const { sendPlainMessageToNewSession } = await import('../chat/store/send.js')
    const sent = sendPlainMessageToNewSession(task.goal)
    if (!sent) {
      queue.cancel(id, Date.now())
      completions.set(id, { ok: false, summary: 'could not start a session (app busy or importing)' })
      return
    }
    // متابعة الانتهاء: استطلاع حالة الرد الجديد حتى settle (خطوات حقيقية تُنفق من الميزانية)
    void (async () => {
      const { get } = await import('../chat/store/core.js')
      let settled = false
      const watch = setInterval(() => {
        const session = get().sessionCache[sent.sessionId]
        const reply = session?.messages.find((m) => m.id === sent.replyId) as
          | { status?: 'pending' | 'streaming' | 'done' | 'stopped' | 'failed' }
          | undefined
        const step = queue.spendStep(id)
        if (!step.ok) {
          clearInterval(watch)
          settled = true
          completions.set(id, { ok: false, summary: 'budget exhausted' })
          notifyCompletion(task)
          return
        }
        if (reply && (reply.status === 'done' || reply.status === 'stopped' || reply.status === 'failed')) {
          clearInterval(watch)
          if (!settled) {
            settled = true
            const ok = reply.status === 'done'
            const finalTask = queue.tasks.find((t) => t.id === id)
            if (finalTask) {
              finalTask.status = ok ? 'done' : 'failed'
              finalTask.outcome = ok ? 'completed' : `reply status: ${reply.status}`
              finalTask.endedAt = Date.now()
            }
            completions.set(id, { ok, summary: ok ? 'completed' : `reply status: ${reply.status}` })
            notifyCompletion(task)
          }
        }
      }, 1_500)
      timers.set(id, watch)
    })()
  } catch {
    queue.cancel(id, Date.now())
    completions.set(id, { ok: false, summary: 'runner crashed while starting the task' })
  }
}

const notifyCompletion = (_task: BackgroundTask) => {
  void import('../notifications/store.js')
    .then(({ notifySystem }) => {
      notifySystem(
        { key: 'backgroundTaskDoneTitle' },
        { key: 'backgroundTaskDoneBody' }
      )
    })
    .catch(() => undefined)
}

/** بدء مهمة خلفية حقيقية (الأمر @background) — يعيد المهمة أو سبب الرفض الصادق */
export const startBackgroundTask = (goal: string): { ok: true; task: BackgroundTask } | { ok: false; reason: string } => {
  const clean = goal.trim()
  if (clean.length < 8) {
    return { ok: false, reason: 'goal too short — describe the task in one sentence at least' }
  }
  const task = queue.enqueue(clean)
  ensurePump()
  pump()
  return { ok: true, task }
}

export const listBackgroundTasks = (): BackgroundTask[] =>
  [...queue.tasks].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)

export const cancelBackgroundTask = (id: string): boolean => queue.cancel(id, Date.now()).ok

export const backgroundTaskOutcome = (id: string): { ok: boolean; summary: string } | undefined => completions.get(id)
