import type { UserMessage } from '../types.js'

export const MAX_AUTO_CONTINUE_ROUNDS = 5
export const AUTO_CONTINUE_DELAY_MS = 350

/** خصائص الإعدادات التي يقرأها مُشتقّ الميزانية (نفس الشكل المستهلك فعليًا) */
export type StepBudgetSettings = {
  dynamicStepBudget: boolean
}

/** المدخلات الخالصة لمشتقّ ميزانية الخطوات */
export type StepBudgetInput = {
  settings: StepBudgetSettings
  question: Pick<UserMessage, 'content' | 'files'>
  /** نفس EffortLevel في reasoning/types (نسخة خفيفة بلا استيراد ثقيل) */
  effort: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined
}

export const deriveStepBudget = ({ settings, question, effort }: StepBudgetInput): number => {
  if (!settings.dynamicStepBudget) {
    return 32
  }
  let budget = 32
  const text = question.content
  if (text.length > 500) budget += 12
  if (text.length > 1500) budget += 16
  if (question.files.length > 0) budget += 12
  if (effort === 'high' || effort === 'xhigh') budget += 24
  if (effort === 'max') budget += 32
  if (effort === 'low' || effort === 'minimal') budget -= 12
  return Math.max(16, Math.min(128, budget))
}

/** عتبات القرار (نفس القيم المطبَّقة في stream.ts) */
export const WATCHDOG_TICK_MS = 1_000
export const WATCHDOG_SILENCE_MARK_MS = 12_000
export const WATCHDOG_HARD_STALL_MS = 90_000

/** شكل خفيف لصفّ المرحلة النشطة (يكفي للقرار — لا استيراد أنواع ثقيلة) */
export type WatchdogStageLike = {
  id: string
  stage: string
  status: string
  detail?: string
}

/** مخرَج قرار النبضة الواحدة */
export type WatchdogTickDecision =
  | { action: 'idle' }
  /** هناك إطار رفّ مُعلّق لم يُرسم (rAF مُجاعَد) — ادفعه الآن */
  | { action: 'flush' }
  /** صمت حقيقي فوق 12s مع مراحل نشطة — علّمها بالثواني الحقيقية (بلا تقدّم مزيّف) */
  | { action: 'annotate'; seconds: number; stages: { id: string; detail: string }[] }
  /** صمت كامل فوق 90s بلا أداة حيّة ولا مرحلة نشطة = جمود حقيقي — أجهض بـ timeout قابل لإعادة المحاولة */
  | { action: 'hard-stall'; seconds: number }

export type WatchdogTickInput = {
  aborted: boolean
  /** إطار rAF مُعلّق لم يُرسم بعد */
  pendingFrame: boolean
  /** ms منذ آخر flush حقيقي (بايت/مرحلة/قلب) */
  quietMs: number
  /** المراحل النشطة الحالية (process_stage blocks) */
  activeStages: WatchdogStageLike[]
  /**
   * S1 — عدد الأدوات التي تنفَّذ الآن داخل مهلتها المعتمدة (نبض حي).
   * مراقب تدفق النموذج لا يقتل أداة تنبض داخل سياج مهلتها: الحد النهائي
   * للأداة يفرضه سياج المنفّذ (timeoutMs × 1.5) وليس الـ watchdog.
   */
  activeToolRuns: number
}

export const evaluateWatchdogTick = ({
  aborted,
  pendingFrame,
  quietMs,
  activeStages,
  activeToolRuns,
}: WatchdogTickInput): WatchdogTickDecision => {
  if (aborted) {
    return { action: 'idle' }
  }
  if (pendingFrame) {
    return { action: 'flush' }
  }
  if (quietMs <= WATCHDOG_SILENCE_MARK_MS) {
    return { action: 'idle' }
  }
  const seconds = Math.round(quietMs / 1000)
  if (activeStages.length > 0 || activeToolRuns > 0) {
    // أداة/مرحلة حيّة: علّم بالثواني الحقيقية فقط — لا جمود أثناء عمل موثّق بنبض.
    return {
      action: 'annotate',
      seconds,
      stages: activeStages.map((stage) => ({
        id: stage.id,
        detail: `${(stage.detail ?? stage.stage).split(' · ')[0]} · waiting ${seconds}s`,
      })),
    }
  }
  if (quietMs > WATCHDOG_HARD_STALL_MS) {
    return { action: 'hard-stall', seconds }
  }
  return { action: 'idle' }
}

export const annotateStalledStages = (
  blocks: WatchdogStageLike[],
  decision: Extract<WatchdogTickDecision, { action: 'annotate' }>
): WatchdogStageLike[] | null => {
  const patches = new Map(decision.stages.map((stage) => [stage.id, stage.detail]))
  let touched = false
  const next = blocks.map((block) => {
    const detail = patches.get(block.id)
    if (block.status !== 'active' || detail === undefined) {
      return block
    }
    touched = true
    return { ...block, detail }
  })
  return touched ? next : null
}

/* ============================================================================
 * S2 — قرار الاستمرار التلقائي عند بلوغ حد التوكنات (finish_reason: length).
 * قرار صرف قابل للاختبار: لا يُعلَن اكتمال المساعد قبل انتهاء كل جولات
 * الاستمرار، ولا يُشغَّل صوت النهاية بين الجولات.
 * ==========================================================================*/
/* v2.12: the same decision now covers 'interrupted' streams (dropped without
   a completion signal) — both are truncations of partial text that heal the
   same way: resume with the partial as prefix and seam the join. */

export type AutoContinueInput = {
  /** حالة تسوية الرد الحالي قبل قرار الاستمرار */
  status: 'done' | 'stopped' | 'error'
  stopReason?: string
  prefix: boolean
  aborted: boolean
  hasRenderable: boolean
  /** عمق الاستمرار الحالي (عدد الجولات المنفذة) */
  depth: number
  /** نتيجة canContinueReply على الرد المسوَّى */
  canContinue: boolean
}

/**
 * هل يجب استئناف الرد تلقائيًا؟ (max_tokens | interrupted)
 * "length" ليست نهاية طبيعية للرد: تُستأنف ضمن سقف الجولات، وعند تعذّر
 * الاستمرار يظهر الرد بحالة اقتطاع واضحة بدل ادعاء الاكتمال.
 */
/** Truncation stop reasons the system resumes automatically from partial text. */
const AUTO_CONTINUABLE_STOP_REASONS = new Set(['max_tokens', 'interrupted'])

export const shouldAutoContinue = (input: AutoContinueInput): boolean =>
  input.status === 'done' &&
  input.stopReason !== undefined &&
  AUTO_CONTINUABLE_STOP_REASONS.has(input.stopReason) &&
  input.prefix &&
  !input.aborted &&
  input.hasRenderable &&
  input.depth < MAX_AUTO_CONTINUE_ROUNDS &&
  input.canContinue
