import type { AgentReason } from './types.js'

export type BudgetEpochState = {
  /** إجمالي الخطوات المسموحة حاليًا (يتوسع مع العصور) */
  maxSteps: number
  /** ميزانية المحاولات المشتقة (75% من الخطوات، أدنى 12) — تُعاد مشتقتها مع كل امتداد */
  attempts: number
  /** عدد عصور الامتداد المنفذة */
  epochs: number
  /** علامة التقدم لحظة آخر عصر (تنفيذ/تسليم) — باب العصر التالي */
  markExecuted: number
  markFiles: number
}

export const deriveAttemptBudget = (maxSteps: number): number => Math.max(12, Math.ceil(maxSteps * 0.75))

export const initBudgetEpochs = (baseMaxSteps: number): BudgetEpochState => ({
  maxSteps: baseMaxSteps,
  attempts: deriveAttemptBudget(baseMaxSteps),
  epochs: 0,
  markExecuted: 0,
  markFiles: 0,
})

export type ExtendBudgetInput = {
  /** ميزانية عصر جديد (من computeStepBudget — نفس دالة التعقيد الموجودة) */
  nextTranche: number
  /** التقدم الحقيقي: عدد التنفيذات والتسليمات الآن */
  executed: number
  files: number
  /** الوقت المتبقي قبل جدار الزمن (ms) — يلزم دقيقتان على الأقل لعصر قابل للاستخدام */
  deadlineRemainingMs: number
  /** الإعدادات: الامتداد الديناميكي مفعّل؟ امتداد التقدم مفعّل؟ */
  dynamicBudget: boolean
  progressExtension: boolean
  /** أُلغيت المهمة من المستخدم؟ */
  aborted: boolean
}

export type ExtendBudgetOutcome =
  | { extended: true; state: BudgetEpochState; reason: AgentReason | string }
  | { extended: false; reason: AgentReason | string }

export const tryExtendBudget = (state: BudgetEpochState, input: ExtendBudgetInput): ExtendBudgetOutcome => {
  if (input.aborted) {
    return { extended: false, reason: 'task aborted by user — no budget extension' }
  }
  if (!input.dynamicBudget || !input.progressExtension) {
    return { extended: false, reason: 'progress-based budget extension is disabled in engine settings' }
  }
  const progressed = input.executed > state.markExecuted || input.files > state.markFiles
  if (!progressed) {
    return {
      extended: false,
      reason: 'no real progress since the last budget epoch (no new executions or deliveries) — extension refused to avoid burning cycles',
    }
  }
  if (input.deadlineRemainingMs < 120_000) {
    return {
      extended: false,
      reason: 'less than 2 minutes of wall-clock budget remain — finalizing honestly instead of starting a new epoch',
    }
  }
  const next: BudgetEpochState = {
    maxSteps: state.maxSteps + Math.max(16, input.nextTranche),
    attempts: deriveAttemptBudget(state.maxSteps + Math.max(16, input.nextTranche)),
    epochs: state.epochs + 1,
    markExecuted: input.executed,
    markFiles: input.files,
  }
  return {
    extended: true,
    state: next,
    reason: `budget epoch ${next.epochs}: +${next.maxSteps - state.maxSteps} steps (total ${next.maxSteps}) — real progress continuing`,
  }
}
