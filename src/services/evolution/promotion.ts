/**
 * Promotion（v1.18.0 · سياسة الترويج ودفتر التراجع — التحسين الذاتي المُدار）:
 * قناة اعتماد واحدة معلنة تحل محل «قوالب نصية معلقة» (فجوة 8): الترويج الآلي فقط
 * لغير السلوكي (معاملات كاش/قوالب) عند تفوق مقاس بلا انحدار؛ السلوكي يبقى كما في
 * v1.17: موافقة المالك في الاستوديو. كل قرار يكتب في دفتر مع نسخة سابقة جاهزة
 * للتراجع — Bounded Autonomy v2: لا قناة ثالثة، لا تغيير بلا أثر.
 */

import type { ExperimentRecord } from './experiments.js'

export type PromotionTarget = {
  key: string
  /** هل الهدف سلوكي (يغير ردود/قرارات النموذج)؟ السلوكي = موافقة مالك إلزامية */
  behavioral: boolean
  /** القيمة الحالية المعتمدة (للنسخ التراجعية) */
  currentValue: unknown
}

export type PromotionDecision = {
  key: string
  verdict: 'promoted_auto' | 'approved_by_owner' | 'rejected_regression' | 'rejected_owner_gate' | 'rejected_weak_delta'
  promotedValue: unknown
  previousValue: unknown
  delta: number
  at: number
  note: string
}

export type PromotionPolicy = {
  /** أقل فرق مطلوب للترويج الآلي (نقاط 0–1) */
  minAutoDelta: number
  /** أقصى انحدار مسموح في أي مؤشر فرعي (سالب) */
  maxRegression: number
}

export const DEFAULT_PROMOTION_POLICY: PromotionPolicy = {
  minAutoDelta: 0.03,
  maxRegression: -0.02,
}

export type PromotionLedger = {
  entries: PromotionDecision[]
  /** قرارات الترويج (بعد الفحص) — نسخ التراجع محفوظة في كل إدخال */
  promote: (
    experiment: ExperimentRecord,
    target: PromotionTarget,
    promotedValue: unknown,
    metrics: { delta: number; subScores: { label: string; delta: number }[] },
    opts: { ownerApproved?: boolean; policy?: PromotionPolicy }
  ) => PromotionDecision | null
  rollback: (key: string) => PromotionDecision | null
  history: (key?: string) => PromotionDecision[]
}

export const createPromotionLedger = (): PromotionLedger => {
  const entries: PromotionDecision[] = []
  return {
    entries,
    promote: (_experiment, target, promotedValue, metrics, opts = {}) => {
      const policy = opts.policy ?? DEFAULT_PROMOTION_POLICY
      // الانحدار أولاً: أي مؤشر فرعي تحت سقف التراجع يرفض فورًا (بوابة الأداء)
      const worst = metrics.subScores.length > 0 ? Math.min(...metrics.subScores.map((s) => s.delta)) : 0
      if (worst < policy.maxRegression) {
        const decision: PromotionDecision = {
          key: target.key,
          verdict: 'rejected_regression',
          promotedValue: target.currentValue,
          previousValue: target.currentValue,
          delta: metrics.delta,
          at: Date.now(),
          note: `sub-metric regressed ${worst.toFixed(3)} (floor ${policy.maxRegression})`,
        }
        entries.push(decision)
        return decision
      }
      const isBehavioral = target.behavioral
      if (isBehavioral && opts.ownerApproved !== true) {
        const decision: PromotionDecision = {
          key: target.key,
          verdict: 'rejected_owner_gate',
          promotedValue: target.currentValue,
          previousValue: target.currentValue,
          delta: metrics.delta,
          at: Date.now(),
          note: 'behavioral target requires owner approval (Bounded Autonomy)',
        }
        entries.push(decision)
        return decision
      }
      if (!isBehavioral && metrics.delta < policy.minAutoDelta && opts.ownerApproved !== true) {
        const decision: PromotionDecision = {
          key: target.key,
          verdict: 'rejected_weak_delta',
          promotedValue: target.currentValue,
          previousValue: target.currentValue,
          delta: metrics.delta,
          at: Date.now(),
          note: `delta ${metrics.delta.toFixed(3)} below auto floor ${policy.minAutoDelta}`,
        }
        entries.push(decision)
        return decision
      }
      const decision: PromotionDecision = {
        key: target.key,
        verdict: isBehavioral ? 'approved_by_owner' : 'promoted_auto',
        promotedValue,
        previousValue: target.currentValue,
        delta: metrics.delta,
        at: Date.now(),
        note: isBehavioral ? 'owner approved in Memory Studio' : 'non-behavioral auto promotion (measured, no regression)',
      }
      entries.push(decision)
      return decision
    },
    rollback: (key) => {
      const last = [...entries].reverse().find((e) => e.key === key && (e.verdict === 'promoted_auto' || e.verdict === 'approved_by_owner'))
      if (!last) {
        return null
      }
      const decision: PromotionDecision = {
        key,
        verdict: 'approved_by_owner',
        promotedValue: last.previousValue,
        previousValue: last.promotedValue,
        delta: -last.delta,
        at: Date.now(),
        note: `rollback of ${last.verdict} at ${new Date(last.at).toISOString()} (benchmark gate)`,
      }
      entries.push(decision)
      return decision
    },
    history: (key) => (key ? entries.filter((e) => e.key === key) : [...entries]),
  }
}
