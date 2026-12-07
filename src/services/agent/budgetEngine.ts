import type { AgentReason } from './types.js'

/**
 * v1.25.0 Autonomous Budget Engine (محرك الميزانية الديناميكية — وحدة نقية):
 *
 * الجذر الذي يُصلَح: كانت الحلقة تتوقف عند AGENT_MAX_STEPS الثابت (16–128 خطوة)
 * وAGENT_ATTEMPT_BUDGET الثابت — مهمة طويلة حقيقية تُقتَل «بلا ضرورة» رغم أنها
 * تتقدم بفعالية. المستخدم طلاب صراحة: «عدم إيقاف الوكيل بسبب عدد خطوات
 * أو محاولات ثابت؛ الحفاظ على حدود مزود النموذج والموارد الفعلية فقط».
 *
 * العقد الجديد (بديل عن التوقف الصلب — ليس نظامًا موازيًا بل طبقة نقية تحل
 * المنطق المضمّن سابقًا في stream.ts):
 * - الميزانية تُحتسب ديناميكيًا من تعقيد المهمة (computeStepBudget الموجود)؛
 * - عند نفادها لا يتوقف الوكيل: يُمنح «عصر امتداد» جديد **فقط بباب تقدم حقيقي**
 *   (تنفيذ أدوات جديدة أو تسليم ملفات جديدة منذ آخر عصر — لا تكرار ولا دوران)،
 *   وشرط بقاء مورد زمني كافٍ (دقيقتان على الأقل قبل جدار الزمن)؛
 * - جدار الزمن (loopDeadlineMinutes) هو الحد الموردي الوحيد غير القابل
 *   للامتداد — حد مورد فعلي وليس رقمًا اصطناعيًا؛
 * - عصور بلا سقف عددي: دورانٌ حقيقي يوقفه حارس التكرار القائم (3/4) لا الميزانية.
 *
 * قابلية الاختبار: كل القرارات دوال نقية — اختبارات v1.25.0 تثبت الامتداد
 * والرفض والحدود بدون إقلاع المحرك كاملًا.
 */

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

/**
 * قرار عصر الامتداد — بديل الاعتباري الوحيد المسموح لعدم التوقف عند سقف خطوات:
 * يعيد true مع حالة موسعة فقط إذا وُجد تقدم حقيقي منذ آخر عصر + وقت مورد كافٍ.
 * أي رفض يعيد سببًا صادقًا يُعرَض في الخط الزمني (لا إنهاء صامت).
 */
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
