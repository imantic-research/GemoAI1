/**
 * v1.57.0 — Stream Phases (مرحلة أولى من تفكيك stream.ts · بلا تغيير سلوك):
 *
 * streamReply كان صندوقًا واحدًا ضخمًا (4,400+ سطر). التفكيك يمرّ على خمسة فواصل
 * واضحة داخل الدالة الأم، وهذه الوحدة تقتطع الطبقات *الخالصة* القابلة للاختبار
 * من كل فاصل (نفس المدخلات → نفس المخرجات → نفس السلوك حرفيًا):
 *
 *   1. تجميع الطلب (Request Assembly)     → deriveStepBudget / STEPS constants
 *   2. تحليل البثّ (Stream Analysis)      → evaluateWatchdogTick (قرار نبضة التقدم)
 *   3. حلقة الأدوات (Tool Loop)           → (المشترَك مع toolContract/toolResult)
 *   4. ما بعد المعالجة (Post-processing)  → (المشترَك مع verificationLayer/qualityGate)
 *   5. الحفظ (Saving / Finalize)          → (المشترَك مع checkpoints/persist)
 *
 * كل دالة هنا: بلا React، بلا zustand، بلا DOM — تُختبر في Node مباشرة
 * (scripts/test-v157-stream-phases.mjs). الجانب ذو الأثر الجانبي يبقى في stream.ts
 * كطبقة تنفيذ رقيقة تستدعي القرارات الخالصة من هنا.
 */

import type { UserMessage } from '../types.js'

// ---------- v1.48.1 Auto-Continue（نفس ثوابت stream.ts — مصدر واحد） ----------
/** سلسلة续写 depth limit (نفس القيمة في stream.ts — لا تكرار مغلوط) */
export const MAX_AUTO_CONTINUE_ROUNDS = 5
/** مؤخّرة إطلاق续写 بعد触顶 (نفس القيمة) */
export const AUTO_CONTINUE_DELAY_MS = 350

/** خصائص الإعدادات التي يقرؤها مُشتقّ الميزانية (نفس الشكل المستهلك فعليًا) */
export type StepBudgetSettings = {
  dynamicStepBudget: boolean
}

/** المدخلات الخالصة لمشتقّ ميزانية الخطوات */
export type StepBudgetInput = {
  settings: StepBudgetSettings
  question: Pick<UserMessage, 'content' | 'files'>
  /** نفس EffortLevel في providers/capabilities (نسخة خفيفة بلا استيراد ثقيل) */
  agentEffort: 'minimal' | 'low' | 'medium' | 'high' | undefined
}

/**
 * deriveStepBudget — الطبقة الخالصة لـ computeStepBudget في stream.ts:
 * 16–128 خطوة حسب طول الطلب/المرفقات/الجهد. نفس الأوزان حرفيًا:
 *   قاعدة 32؛ ‎+12‎ لطول >500؛ ‎+16‎ لطول >1500؛ ‎+12‎ لمرفقات؛ ‎+24‎ high؛ ‎−12‎ low.
 */
export const deriveStepBudget = ({ settings, question, agentEffort }: StepBudgetInput): number => {
  if (!settings.dynamicStepBudget) {
    return 32
  }
  let budget = 32
  const text = question.content
  if (text.length > 500) budget += 12
  if (text.length > 1500) budget += 16
  if (question.files.length > 0) budget += 12
  if (agentEffort === 'high') budget += 24
  if (agentEffort === 'low') budget -= 12
  return Math.max(16, Math.min(128, budget))
}

// ---------- v1.57.0 Turn Watchdog (تعليق الجذور — الطبقة الخالصة) ----------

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
  /** صمت كامل فوق 90s بلا أي مرحلة نشطة = جمود حقيقي — أجهض بـ timeout قابل لإعادة المحاولة */
  | { action: 'hard-stall'; seconds: number }

export type WatchdogTickInput = {
  aborted: boolean
  /** إطار rAF مُعلّق لم يُرسم بعد */
  pendingFrame: boolean
  /** ms منذ آخر flush حقيقي (بايت/مرحلة/قلب) */
  quietMs: number
  /** المراحل النشطة الحالية (agent_stage blocks) */
  activeStages: WatchdogStageLike[]
}

/**
 * evaluateWatchdogTick — القرار الخالص لكل نبضة (كل ثانية):
 *   1) إطار معلّق + rAF مُجاعَد → flush فورًا (هذا هو إصلاح «يعلق ثم يوريك أنه كمل»:
 *      واجهة كانت تتجمد في split-screen/الخلفية رغم أن visibilityState=visible).
 *   2) صمت >12s مع مراحل نشطة → تحديث detail بالثواني الحقيقية («name · waiting 27s»)
 *      — بلا خطوات وهمية، فقط إثبات صادق أن المحرك ما زال ينتظر.
 *   3) صمت >90s بلا أي مرحلة نشطة → hard-stall: كل نقاط الانتظار المعروفة محدودة
 *      (سور الأدوات، موافقة 60s، SSE idle 45s، backoff محدود) — إن سكت كل شيء فالمحرك
 *      جمود فعلي؛ الإحباط بـ timeout يسمح للتعافي/إعادة المحاولة بأخذ المبادرة.
 *
 * التعقيد O(عدد المراحل النشطة) — تُستدعى كل ثانية، فلا مساحات ولا تحويلات ثقيلة.
 */
export const evaluateWatchdogTick = ({
  aborted,
  pendingFrame,
  quietMs,
  activeStages,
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
  if (activeStages.length > 0) {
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

/**
 * annotateStalledStages — الطبقة الخالصة لتحديث المراحل (نفس الخريطة في stream.ts):
 * يُعيد blocks الجديدة إن وُجد تحديث، أو null إن لم يتغيّر شيء (المستهلك يتجنب flush الفارغ).
 */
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
