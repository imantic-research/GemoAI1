/**
 * Tool Metrics（v1.18.0 · مقاييس جودة الأدوات）:
 * نجاح/زمن/إلغاء لكل أداة — تغذي قرارات المنسق وعرض Tool Manager، وتكتب لاحقًا
 * في usage/store القائم عند التوصيل. نوافذ ثابتة (آخر 200 تشغيل لكل أداة) —
 * قياس نظيف بلا نمو غير محدود. صفر اعتماديات.
 */

export type ToolRunRecord = {
  tool: string
  ok: boolean
  ms: number
  cancelled?: boolean
  at: number
}

export type ToolStats = {
  tool: string
  runs: number
  successRate: number
  avgMs: number
  p95Ms: number
  cancels: number
}

export type ToolMetricsStore = {
  record: (run: ToolRunRecord) => void
  stats: (tool: string) => ToolStats | null
  worst: (n?: number) => ToolStats[]
  all: () => ToolStats[]
  reset: () => void
}

/** نافذة القياس الثابتة لكل أداة */
export const METRICS_WINDOW = 200

const percentile95 = (sortedMs: number[]): number => {
  if (sortedMs.length === 0) return 0
  const idx = Math.min(sortedMs.length - 1, Math.floor(0.95 * sortedMs.length))
  return sortedMs[idx]
}

const statsOf = (tool: string, runs: ToolRunRecord[]): ToolStats => {
  const ms = runs.map((r) => Math.max(0, r.ms)).sort((a, b) => a - b)
  const okCount = runs.filter((r) => r.ok).length
  return {
    tool,
    runs: runs.length,
    successRate: runs.length > 0 ? okCount / runs.length : 0,
    avgMs: runs.length > 0 ? Math.round(ms.reduce((a, b) => a + b, 0) / runs.length) : 0,
    p95Ms: percentile95(ms),
    cancels: runs.filter((r) => r.cancelled === true).length,
  }
}

export const createToolMetrics = (): ToolMetricsStore => {
  const byTool = new Map<string, ToolRunRecord[]>()
  return {
    record: (run) => {
      if (!run.tool) {
        return
      }
      const list = byTool.get(run.tool) ?? []
      list.push({ ...run, at: run.at ?? Date.now() })
      if (list.length > METRICS_WINDOW) {
        list.shift()
      }
      byTool.set(run.tool, list)
    },
    stats: (tool) => {
      const runs = byTool.get(tool)
      return runs && runs.length > 0 ? statsOf(tool, runs) : null
    },
    worst: (n = 3) =>
      [...byTool.keys()]
        .map((t) => statsOf(t, byTool.get(t)!))
        .sort((a, b) => a.successRate - b.successRate || b.avgMs - a.avgMs)
        .slice(0, n),
    all: () => [...byTool.keys()].sort().map((t) => statsOf(t, byTool.get(t)!)),
    reset: () => byTool.clear(),
  }
}

/** مخزن افتراضي للعملية (يُستخدم عند التوصيل مع usage/store) */
export const toolMetrics = createToolMetrics()
