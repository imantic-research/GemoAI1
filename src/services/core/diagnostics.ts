import { toolMetrics } from '../agent/toolMetrics.js'
import { streamHealth, type StreamHealthReport } from '../agent/streamingMetrics.js'
// v1.18.4.1 (تكامل حقيقي — كان capabilityRegistry بلا مستهلك إنتاجي واحد):
// تقرير القدرات الثلاثي للموديل النشط يدخل لقطة التشخيص (مثلث الحقيقة بمصادره).
import { getActiveModelCapabilities } from '../providers/capabilityRegistry.js'

/**
 * Unified Diagnostics（v1.18.4 · Observability）:
 * نافذة تشخيص موحّدة تجمع الأحداث الحقيقية من محركات النظام القائمة —
 * بلا مفاتيح ولا محتوى ملفات ولا بيانات شخصية (أزمنة/عدّادات/حالات فقط).
 *
 * يجيب عمليًا عن أسئلة التكليف:
 * - لماذا فشل مزوّد؟ (نجاح الأدوات حسب المزوّد)
 * - لماذا تأخر البث؟ (TTFT/p95)
 * - لماذا لم تعمل أداة؟ (worst tools)
 * - هل التنفيذ محلي أم بعيد؟ (آخر عمليات التنفيذ)
 * - لماذا فشل Resume؟ (أحداث المهام الدائمة)
 */

export type DiagnosticsSnapshot = {
  at: number
  streaming: StreamHealthReport
  tools: {
    worst: { tool: string; runs: number; successRate: number; avgMs: number; p95Ms: number; cancels: number }[]
    allTools: number
  }
  executions: {
    /** آخر عمليات التنفيذ الموحّدة (local/remote) — أزمنة ونتائج فقط */
    recent: { executor: 'local' | 'remote'; kind: string; ok: boolean; durationMs: number; at: number }[]
  }
  /** v1.18.4.1: قدرات الموديل النشط (سجل القدرات الموحّد — مثلث الحقيقة) */
  capabilities: {
    modelId: string
    reasoning: string
    toolCalling: string
    contextWindow: number | null
  } | null
  events: { source: string; type: string; at: number; detail: string }[]
}

/** نافذة أحداث التشخيص (آخر 120 — لا نمو غير محدود) */
const EVENT_WINDOW = 120
const events: { source: string; type: string; at: number; detail: string }[] = []

export const recordDiagnosticEvent = (source: string, type: string, detail: string): void => {
  events.push({ source, type, at: Date.now(), detail: detail.slice(0, 200) })
  if (events.length > EVENT_WINDOW) {
    events.shift()
  }
}

/** آخر عمليات التنفيذ الموحّدة (خزّان صغير بلا محتوى) */
const EXEC_WINDOW = 60
const executions: { executor: 'local' | 'remote'; kind: string; ok: boolean; durationMs: number; at: number }[] = []

export const recordExecutionDiagnostic = (record: {
  executor: 'local' | 'remote'
  kind: string
  ok: boolean
  durationMs: number
}): void => {
  executions.push({ ...record, at: Date.now() })
  if (executions.length > EXEC_WINDOW) {
    executions.shift()
  }
}

/** لقطة التشخيص الموحّدة — يقرأها عرض التشخيص (لا يحمل أي أسرار بالبنية) */
export const diagnosticsSnapshot = (): DiagnosticsSnapshot => {
  const health = streamHealth()
  const all = toolMetrics.all()
  const worst = toolMetrics.worst(5).map((stat) => ({
    tool: stat.tool,
    runs: stat.runs,
    successRate: Math.round(stat.successRate * 100) / 100,
    avgMs: stat.avgMs,
    p95Ms: stat.p95Ms,
    cancels: stat.cancels,
  }))
  // v1.18.4.1: سجل القدرات يُقرأ هنا (المستهلك الإنتاجي الوحيد المطلوب له):
  // قدرة الموديل النشط تدخل اللقطة — failsafe إن تعذر البناء (بيانات ناقصة)
  let capabilities: DiagnosticsSnapshot['capabilities'] = null
  try {
    const report = getActiveModelCapabilities()
    capabilities = report
      ? {
          modelId: report.modelId,
          reasoning: report.reasoning,
          toolCalling: report.toolCalling,
          contextWindow: report.contextWindow,
        }
      : null
  } catch {
    capabilities = null
  }
  return {
    at: Date.now(),
    streaming: health,
    tools: { worst, allTools: all.length },
    executions: { recent: [...executions].slice(-10).reverse() },
    capabilities,
    events: [...events].slice(-20).reverse(),
  }
}

export const resetDiagnostics = (): void => {
  events.length = 0
  executions.length = 0
}
