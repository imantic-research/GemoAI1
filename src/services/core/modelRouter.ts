/**
 * Model Router（v1.18.0 · التوجيه التكيفي للنماذج — نواة الذكاء الموحدة）:
 * قرار توجيه شفاف وقابل للقياس: ملاءمة المهمة × حد الجهد المدعوم × التكلفة المقدرة
 * × زمن الاستجابة (EWMA مسجل) — بثلاث سياسات معلنة (quality / balanced / cheap).
 *
 * حدود صارمة (من البرومبت):
 * - المرحلة الأولى وضع مراقبة (applied: false) — يسجل ولا يبدل نموذجًا أبدًا.
 * - لا تبديل صامت للمزود: أي تنفيذ فعلي للتوجيه يتطلب إعدادًا صريحًا في engineSettings.
 * - صفر اعتماديات: التكلفة والقدرات تدخل كبيانات (candidates) من capabilities.ts /
 *   estimateCost عبر الطبقة المستدعية — لا استيراد لوحدات ثقيلة.
 */

export type RoutePolicy = 'quality' | 'balanced' | 'cheap'
export type RouteTaskKind = 'chat' | 'reasoning' | 'coding' | 'research' | 'tool_heavy'

export type RouteCandidate = {
  providerId: string
  modelId: string
  /** مهود التفكير المدعومة (null = لا يدعم reasoning_effort) */
  effortSupport: ReadonlySet<string> | null
  /** تكلفة مقدرة لكل 1K توكن مختلط (دولار) — من estimateCost عند التوصيل */
  estCostPer1k: number
  /** درجة ملاءمة أساسية للمهام (0–1؛ مصفوفة capabilities عند التوصيل) */
  qualityTier: number
}

export type RouteDecision = {
  taskId: string
  providerId: string
  modelId: string
  /** الجهد المطلوب للمهمة (null = النموذج لا يدعم التفكير الممتد) */
  effort: string | null
  estCostUsd: number
  policy: RoutePolicy
  /** الدرجة النهائية 0–1 (تشخيص شفاف) */
  score: number
  /** وضع المراقبة: false = لم يُطبق (سلوك v1.17 دون تغيير) */
  applied: boolean
  /** سبب القرار المختصر (يظهر في التشخيص) */
  reason: string
}

export type RouteInput = {
  taskId: string
  kind: RouteTaskKind
  /** تعقيد المهمة 1–3 (من طول النص/المرفقات/الجهد المطلوب) */
  complexity: number
  /** الرموز المقدرة (دخل + خرج متوقع) لحساب التكلفة */
  estTokens: number
}

/** زمن الاستجابة: EWMA لكل نموذج (تسجل من usage عند التوصيل) */
export type LatencyTable = Map<string, { ewmaMs: number; samples: number }>

export const createLatencyTable = (): LatencyTable => new Map()

/** تسجيل عينة زمن: EWMA بعامل 0.3 (نفس روح backoff العددي في v1.17) */
export const recordLatency = (table: LatencyTable, modelId: string, ms: number): void => {
  const cur = table.get(modelId)
  if (!cur) {
    table.set(modelId, { ewmaMs: ms, samples: 1 })
    return
  }
  cur.ewmaMs = cur.ewmaMs * 0.7 + ms * 0.3
  cur.samples += 1
}

/** الجهد المطلوب حسب التعقيد (فقط للنماذج التي تدعمه) */
const effortFor = (complexity: number): string =>
  complexity >= 3 ? 'high' : complexity === 2 ? 'medium' : 'low'

/** أوزان السياسات: ملاءمة / جهد / تكلفة / زمن (مجموعها 1) */
const WEIGHTS: Record<RoutePolicy, { fit: number; effort: number; cost: number; latency: number }> = {
  quality: { fit: 0.5, effort: 0.25, cost: 0.1, latency: 0.15 },
  balanced: { fit: 0.35, effort: 0.2, cost: 0.25, latency: 0.2 },
  cheap: { fit: 0.15, effort: 0.05, cost: 0.5, latency: 0.3 },
}

const kindFitBias: Record<RouteTaskKind, number> = {
  chat: 0.0,
  reasoning: 0.15,
  coding: 0.1,
  research: 0.05,
  tool_heavy: 0.1,
}

const maxCost = (candidates: readonly RouteCandidate[]): number =>
  Math.max(...candidates.map((c) => c.estCostPer1k), 1e-9)

const latencyOf = (table: LatencyTable, modelId: string): number => table.get(modelId)?.ewmaMs ?? 0

const maxLatency = (lat: LatencyTable, candidates: readonly RouteCandidate[]): number =>
  Math.max(...candidates.map((c) => latencyOf(lat, c.modelId)), 1e-9)

/**
 * قرار التوجيه الحتمي (مرتب بعدة مفاتيح لضمان الثبات): أعلى درجة، ثم الأرخص،
 * ثم الأسرع مسجلًا، ثم ترتيب الإدخال — لا عشوائية إطلاقًا.
 * applied: false دائمًا في هذه المرحلة (مراقبة فقط) — التنفيذ براية صريحة.
 */
export const routeFor = (
  input: RouteInput,
  candidates: readonly RouteCandidate[],
  policy: RoutePolicy,
  latency: LatencyTable,
  opts: { apply?: boolean } = {}
): RouteDecision | null => {
  if (candidates.length === 0) {
    return null
  }
  const w = WEIGHTS[policy]
  const costCeil = maxCost(candidates)
  const latCeil = maxLatency(latency, candidates)
  const wantedEffort = effortFor(input.complexity)
  const scored = candidates.map((c) => {
    const fit = Math.min(1, c.qualityTier + kindFitBias[input.kind])
    const effortOk = c.effortSupport === null || c.effortSupport.has(wantedEffort) ? 1 : 0.4
    const cost = 1 - Math.min(1, c.estCostPer1k / costCeil)
    const lat = latencyOf(latency, c.modelId)
    const latScore = latCeil > 1e-9 ? 1 - Math.min(1, lat / latCeil) : 1
    const score = w.fit * fit + w.effort * effortOk + w.cost * cost + w.latency * latScore
    return { c, score, effortOk }
  })
  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score
    if (a.c.estCostPer1k !== b.c.estCostPer1k) return a.c.estCostPer1k - b.c.estCostPer1k
    const la = latencyOf(latency, a.c.modelId)
    const lb = latencyOf(latency, b.c.modelId)
    if (la !== lb) return la - lb
    return 0
  })
  const best = scored[0]
  const effort = best.c.effortSupport && best.effortOk === 1 ? wantedEffort : null
  const estCostUsd = (best.c.estCostPer1k * input.estTokens) / 1000
  const reason = `${policy}/${input.kind}: score=${best.score.toFixed(3)} fit=${Math.min(
    1,
    best.c.qualityTier + kindFitBias[input.kind]
  ).toFixed(2)} effort=${effort ?? 'none'}`
  return {
    taskId: input.taskId,
    providerId: best.c.providerId,
    modelId: best.c.modelId,
    effort,
    estCostUsd,
    policy,
    score: best.score,
    // وضع المراقبة الافتراضي: لا يبدل شيئًا — يوثق القرار المقترح فقط
    applied: opts.apply === true,
    reason,
  }
}

/** حدود السقف اليومي الاختياري (المخاطر: استهلاك المهام الخلفية) */
export const DAILY_COST_BUDGET_USD = 5
