/**
 * Experiments（v1.18.0 · سجل التجارب — التحسين الذاتي المُدار）:
 * التجربة وحدة قياس لا قناة تغيير حر: تنويع محدد (قالب بحث / معامل مخطط / أوزان
 * استرجاع / وصف أداة)، وضع ظل يقارن على المجموعة الذهبية بلا أثر على المستخدم،
 * وتقرير أثر بالأرقام — الحد 20 تجربة نشطة (بند المخاطر).
 *
 * عقد الحاكمية: التجربة لا تلمس السلوك الحي أبدًا بنفسها؛ الترويج عبر promotion.ts
 * (آلي لغير السلوكي فقط عند تفوق مقاس بلا انحدار، وموافقة المالك للسلوكي).
 */

export type ExperimentTarget = 'search-template' | 'planner-param' | 'retrieval-weight' | 'tool-description'

export type ExperimentMode = 'shadow' | 'canary'

export type ExperimentRecord = {
  id: string
  hypothesis: string
  target: ExperimentTarget
  mode: ExperimentMode
  /** معرف القيمة الحالية المتغيرة (مثال: قالب بحث #3) */
  variantKey: string
  createdAt: number
  /** حالة التشغيل: draft → shadow → measured → promoted/rejected (الترويج في promotion) */
  status: 'draft' | 'shadow' | 'measured' | 'promoted' | 'rejected'
  /** مقاييس الأساس والمتغير على المجموعة الذهبية (متوسط درجة 0–1) */
  baselineScore?: number
  variantScore?: number
  /** عدد حالات المجموعة الذهبية المستخدمة */
  cases: number
  delta?: number
}

export const MAX_ACTIVE_EXPERIMENTS = 20

export type ExperimentStore = {
  create: (input: { hypothesis: string; target: ExperimentTarget; variantKey: string; mode?: ExperimentMode }) =>
    { ok: true; experiment: ExperimentRecord } | { ok: false; error: 'limit_reached' | 'bad_input' }
  startShadow: (id: string) => boolean
  /** تسجيل نتيجة مقارنة: متوسط درجات الأساس والمتغير على نفس الحالات */
  recordShadowResult: (id: string, baselineScore: number, variantScore: number, cases: number) =>
    { ok: true; delta: number } | { ok: false; error: 'unknown' | 'not_shadow' | 'bad_scores' }
  get: (id: string) => ExperimentRecord | undefined
  active: () => ExperimentRecord[]
  all: () => ExperimentRecord[]
}

let seq = 0

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length)

/**
 * مقارنة الوضع الظل على المجموعة الذهبية: يعيد متوسطي الأساس والمتغير والفرق —
 * لا يطبق شيئًا (السلوك الحي لم يُمس؛ هذه مقارنة على بيانات).
 */
export const shadowCompare = (
  baselineScores: number[],
  variantScores: number[]
): { baseline: number; variant: number; delta: number; ok: boolean } => {
  if (baselineScores.length === 0 || baselineScores.length !== variantScores.length) {
    return { baseline: 0, variant: 0, delta: 0, ok: false }
  }
  const baseline = mean(baselineScores)
  const variant = mean(variantScores)
  return { baseline, variant, delta: variant - baseline, ok: true }
}

export const createExperimentStore = (): ExperimentStore => {
  const list: ExperimentRecord[] = []
  return {
    create: (input) => {
      if (!input.hypothesis || input.hypothesis.trim().length < 8 || !input.variantKey) {
        return { ok: false, error: 'bad_input' }
      }
      if (list.filter((e) => e.status === 'shadow' || e.status === 'draft').length >= MAX_ACTIVE_EXPERIMENTS) {
        return { ok: false, error: 'limit_reached' }
      }
      seq += 1
      const rec: ExperimentRecord = {
        id: `exp_${seq}`,
        hypothesis: input.hypothesis.trim().slice(0, 300),
        target: input.target,
        mode: input.mode ?? 'shadow',
        variantKey: input.variantKey,
        createdAt: Date.now(),
        status: 'draft',
        cases: 0,
      }
      list.push(rec)
      return { ok: true, experiment: rec }
    },
    startShadow: (id) => {
      const rec = list.find((e) => e.id === id)
      if (!rec || rec.status !== 'draft') {
        return false
      }
      rec.status = 'shadow'
      return true
    },
    recordShadowResult: (id, baselineScore, variantScore, cases) => {
      const rec = list.find((e) => e.id === id)
      if (!rec) return { ok: false, error: 'unknown' }
      if (rec.status !== 'shadow') return { ok: false, error: 'not_shadow' }
      if (!Number.isFinite(baselineScore) || !Number.isFinite(variantScore) || cases < 1) {
        return { ok: false, error: 'bad_scores' }
      }
      rec.baselineScore = baselineScore
      rec.variantScore = variantScore
      rec.delta = variantScore - baselineScore
      rec.cases = cases
      rec.status = 'measured'
      return { ok: true, delta: rec.delta }
    },
    get: (id) => list.find((e) => e.id === id),
    active: () => list.filter((e) => e.status === 'shadow' || e.status === 'draft' || e.status === 'measured'),
    all: () => [...list],
  }
}
