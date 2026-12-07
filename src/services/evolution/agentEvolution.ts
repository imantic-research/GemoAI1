import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { useImprovements } from '../agent/improvements.js'
import { useSkillBank } from '../agent/skills.js'
import { toolMetrics, type ToolStats } from '../agent/toolMetrics.js'
import { useMemoryBank } from '../memory/store.js'
import type { BenchmarkReport } from './benchmarks.js'

/**
 * Agent Evolution（v1.23.0 · تطور ذكاء الوكيل — سجل الأدلة الحقيقي）:
 *
 * السؤال المركزي: «كيف تحسّن وكيل Gemo قدراته ومعرفته وموثوقيته وجودة تنفيذه
 * من خلال العمل الفعلي والتحسينات المُتحقَّق منها؟» — ليس تطور التطبيق.
 *
 * دورة التحسين الحقيقية المُوثَّقة (كل حالة من مخزنها الرسمي — لا استنساخ):
 *  Observe → Collect Evidence → Analyze → Identify Weakness → Propose →
 *  Test → Evaluate → Approve → Record.
 *
 * الحالات الخمسة مُميَّزة صراحة (لا تُسمى أبدًا بما ليست):
 *  1. observed    — معرفة مرصودة (قرارات ذاكرة حقيقية)؛
 *  2. strategy    — مهارة/استراتيجية مكتسبة (Skill Bank: نسخة + استخدامات)؛
 *  3. verified    — تحسين قدرة مُتحقَّق (اقتراح مُعتمد من improvements + قياس)؛
 *  4. code-change — تغيير كود منفَّذ (بنود ملاحظات الإصدار — releaseMetrics)؛
 *  5. proposal    — اقتراح بانتظار الاعتماد (improvements pending — صفر تأثير حتى الاعتماد).
 *
 * الحدود الصادقة (موثقة في الواجهة):
 *  - لا يدرّب الوكيل النموذج الأساسي ولا يعدّل الأوزان — التعلم هنا: ذاكرة +
 *    مهارات + استراتيجيات + معرفة أدوات، عبر السياق لا عبر التدريب؛
 *  - لا درجات ذكاء مُختلقة — كل رقم من toolMetrics أو benchmark مُشغَّل فعلاً؛
 *  - الاقتراحات غير المُختبرة لا تُعرض أبدًا كقدرات مكتسبة.
 */

export type EvidenceKind = 'observed' | 'strategy' | 'verified' | 'code-change' | 'proposal'

export type OrchestrationEvidence = {
  id: string
  at: number
  sessionId: string
  role: string
  depth: 1 | 2
  ok: boolean
  steps: number
  filesWritten: string[]
  conflicts?: string[]
}

export type BenchmarkSnapshot = {
  id: string
  at: number
  /** ظروف التشغيل الموثقة — المقارنة العادلة تشترط تطابقها */
  conditions: { caseCount: number; browser: string }
  passCount: number
  total: number
  durationMs: number
  cases: { label: string; kind: string; value: number; baseline: number; pass: boolean }[]
}

type EvolutionState = {
  orchestration: OrchestrationEvidence[]
  benchmarks: BenchmarkSnapshot[]
}

const ORCHESTRATION_KEY = 'gemocode:evolution-orchestration'
const BENCHMARK_KEY = 'gemocode:evolution-benchmarks'
const MAX_ORCHESTRATION = 60
const MAX_BENCHMARKS = 12

const readJson = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw) as T
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

const writeJson = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // التخزين غير متاح — الحالة في الذاكرة فقط
  }
}

export const useAgentEvolution = create<EvolutionState>(() => ({
  orchestration: readJson(ORCHESTRATION_KEY, [] as OrchestrationEvidence[]),
  benchmarks: readJson(BENCHMARK_KEY, [] as BenchmarkSnapshot[]),
}))

const persist = () => {
  const state = useAgentEvolution.getState()
  writeJson(ORCHESTRATION_KEY, state.orchestration)
  writeJson(BENCHMARK_KEY, state.benchmarks)
}

/** تسجيل دليل تنسيق حقيقي (من مسار التسوية في stream.ts — fire-and-forget، لا يُرمي) */
export const recordOrchestrationEvidence = (input: {
  sessionId: string
  role: string
  depth: 1 | 2
  ok: boolean
  steps: number
  filesWritten: readonly string[]
  conflicts?: readonly string[]
}): void => {
  try {
    const record: OrchestrationEvidence = {
      id: `orch_${createId()}`,
      at: Date.now(),
      sessionId: input.sessionId,
      role: input.role.slice(0, 40),
      depth: input.depth,
      ok: input.ok,
      steps: Math.max(0, Math.round(input.steps)),
      // إزالة التكرار — الملف مرصود مرة (قياس صادق للتنسيق)
      filesWritten: [...new Set(input.filesWritten)].slice(0, 12),
      ...(input.conflicts && input.conflicts.length > 0 ? { conflicts: input.conflicts.slice(0, 4) } : {}),
    }
    useAgentEvolution.setState((state) => ({
      orchestration: [record, ...state.orchestration].slice(0, MAX_ORCHESTRATION),
    }))
    persist()
  } catch {
    // توثيق التطور لا يعطل التنفيذ أبدًا
  }
}

/** حفظ لقطة قياس (بنفس ظروف الجناح — أساس المقارنة قبل/بعد) */
export const recordBenchmarkRun = (report: BenchmarkReport, conditions?: { browser?: string }): void => {
  try {
    const snapshot: BenchmarkSnapshot = {
      id: `bench_${createId()}`,
      at: Date.now(),
      conditions: {
        caseCount: report.results.length,
        browser: conditions?.browser ?? (typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 80) : 'unknown'),
      },
      passCount: report.results.filter((r) => r.pass).length,
      total: report.results.length,
      durationMs: report.durationMs,
      cases: report.results.map((r) => ({ label: r.label, kind: r.kind, value: r.value, baseline: r.baseline, pass: r.pass })),
    }
    useAgentEvolution.setState((state) => ({
      benchmarks: [snapshot, ...state.benchmarks].slice(0, MAX_BENCHMARKS),
    }))
    persist()
  } catch {
    // توثيق القياس لا يعطل التشغيل
  }
}

/** مقارنة عدالة: لقطتان بظروف متطابقة (عدد الحالات نفسه) → دلتا لكل حالة */
export const compareBenchmarkRuns = (
  older: BenchmarkSnapshot,
  newer: BenchmarkSnapshot
): { label: string; kind: string; before: number; after: number; deltaPct: number }[] => {
  if (older.conditions.caseCount !== newer.conditions.caseCount) {
    return []
  }
  const out: { label: string; kind: string; before: number; after: number; deltaPct: number }[] = []
  for (const newCase of newer.cases) {
    const oldCase = older.cases.find((c) => c.label === newCase.label)
    if (!oldCase) {
      continue
    }
    const deltaPct = oldCase.value === 0 ? 0 : ((newCase.value - oldCase.value) / oldCase.value) * 100
    out.push({ label: newCase.label, kind: newCase.kind, before: oldCase.value, after: newCase.value, deltaPct })
  }
  return out
}

// ---------- لقطات مشتقة (من المخازن الرسمية — تُحسب وقت العرض لا تخزَّن) ----------

export type SkillEvidence = {
  id: string
  name: string
  description: string
  version: number
  uses: number
  origin: 'agent' | 'user'
  updatedAt: number
}

export const deriveSkillEvidence = (): SkillEvidence[] =>
  useSkillBank
    .getState()
    .skills.slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      version: skill.version,
      uses: skill.uses,
      origin: skill.origin,
      updatedAt: skill.updatedAt,
    }))

export type ProposalEvidence = {
  id: string
  kind: string
  taskSummary: string
  evidence: string
  proposedRule: string
  status: 'pending' | 'approved' | 'dismissed'
  createdAt: number
}

export const deriveProposalEvidence = (): ProposalEvidence[] =>
  useImprovements
    .getState()
    .suggestions.slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((suggestion) => ({
      id: suggestion.id,
      kind: suggestion.kind,
      taskSummary: suggestion.taskSummary,
      evidence: suggestion.evidence,
      proposedRule: suggestion.proposedRule,
      status: suggestion.status,
      createdAt: suggestion.createdAt,
    }))

export const deriveMemoryDecisions = (): { count: number } => {
  const decisions = useMemoryBank.getState().entries.filter((entry) => entry.category === 'decision')
  return { count: decisions.length }
}

export const deriveToolReliability = (): ToolStats[] =>
  toolMetrics
    .all()
    .slice()
    .sort((a, b) => a.successRate - b.successRate || b.runs - a.runs)

/** المناطق الضعيفة الصادقة: أدوات بمعدل نجاح منخفض (دنيا حقيقية من القياس) */
export const deriveWeakAreas = (): ToolStats[] => deriveToolReliability().filter((stats) => stats.runs >= 3 && stats.successRate < 0.7)
