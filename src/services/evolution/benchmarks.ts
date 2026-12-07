/**
 * Benchmarks（v1.18.0 · القياس المستمر وبوابة الانحدار — التحسين الذاتي المُدار）:
 * يلف أجنحة القياس النقية ويقارن بخط أساس مخزن — بعد كل ترويج يُشغَّل، وأي انحدار
 * يفتح تراجعًا (promotion.rollback) — البوابة الأداء للمراحل السبع من البرومبت.
 * المقاييس النقية هنا (زمن استرجاع/فحص سياسة/دقة ذهبية) — جناح المتصفح يبقى e2e.
 */

export type BenchmarkCase = {
  label: string
  /** تنفيذ القياس: يعيد درجة 0–1 (دقة) أو زمنًا بالميلي حسب kind */
  run: () => number | Promise<number>
  kind: 'score' | 'latency_ms'
  /** خط الأساس المخزن لنفس الوحدة */
  baseline: number
  /** هامش السماح (score: أقل درجة مقبولة؛ latency_ms: أعلى زمن مسموح) */
  tolerance: number
}

export type BenchmarkResult = {
  label: string
  kind: BenchmarkCase['kind']
  value: number
  baseline: number
  /** نسبة التغير مقابل الأساس (موجب = تحسن للنوعين) */
  deltaPct: number
  pass: boolean
  note?: string
}

export type BenchmarkReport = {
  results: BenchmarkResult[]
  pass: boolean
  regressions: string[]
  durationMs: number
}

const compare = (c: BenchmarkCase, value: number): { pass: boolean; deltaPct: number } => {
  if (c.kind === 'score') {
    const deltaPct = c.baseline === 0 ? 0 : ((value - c.baseline) / c.baseline) * 100
    return { pass: value >= c.baseline - c.tolerance, deltaPct }
  }
  // زمن: أقل أفضل
  const deltaPct = c.baseline === 0 ? 0 : ((c.baseline - value) / c.baseline) * 100
  return { pass: value <= c.baseline + c.tolerance, deltaPct }
}

/** تشغيل الجناح: كل الحالات تُشغل (لا توقف عند أول فشل) — التقرير كامل للعرض */
export const runBenchmarks = async (cases: readonly BenchmarkCase[]): Promise<BenchmarkReport> => {
  const t0 = Date.now()
  const results: BenchmarkResult[] = []
  const regressions: string[] = []
  for (const c of cases) {
    let value: number
    try {
      value = await c.run()
    } catch (err) {
      const result: BenchmarkResult = {
        label: c.label,
        kind: c.kind,
        value: 0,
        baseline: c.baseline,
        deltaPct: 0,
        pass: false,
        note: `benchmark threw: ${String(err)}`,
      }
      results.push(result)
      regressions.push(c.label)
      continue
    }
    const { pass, deltaPct } = compare(c, value)
    results.push({ label: c.label, kind: c.kind, value, baseline: c.baseline, deltaPct, pass })
    if (!pass) {
      regressions.push(c.label)
    }
  }
  return {
    results,
    pass: regressions.length === 0,
    regressions,
    durationMs: Date.now() - t0,
  }
}

/**
 * حالات جاهزة من خط الأساس الوثائقي: مصانع تلف حالة قياس بمدخل تشغيلي فعلي —
 * (استرجاع < 60ms وفق وثيقة القبول، فحص سياسة < 10ms، درجة ذهبية بلا تراجع).
 */
export const retrievalLatencyCase = (run: () => number): BenchmarkCase => ({
  label: 'retrieval-200-entries',
  kind: 'latency_ms',
  baseline: 0.04,
  tolerance: 59.96,
  run,
})

export const policyCheckLatencyCase = (run: () => number): BenchmarkCase => ({
  label: 'policy-screen-2kb',
  kind: 'latency_ms',
  baseline: 0.03,
  tolerance: 9.97,
  run,
})

export const goldenScoreCase = (label: string, run: () => number, baseline: number): BenchmarkCase => ({
  label,
  kind: 'score',
  baseline,
  tolerance: 0.02,
  run,
})
