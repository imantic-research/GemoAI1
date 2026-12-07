import { runBenchmarks, type BenchmarkCase, type BenchmarkReport } from './benchmarks.js'
import { estimateTextTokens } from '../agent/tokenEstimate.js'
import { planContextBudget, PROTECT_RANKS, type ContextElement } from '../agent/contextBudget.js'
import { cosineSparse, hashEmbed } from '../memory/vectors.js'
import { toMdAst } from '../markdown/parse.js'
import { diffLines } from '../../utils/format.js'

/**
 * Analyzing（v1.22.6 · صفحة التحليل تحت My Gemo）:
 * كل رقم في هذه الوحدة مستخرج من سجل المشروع نفسه — لا رقم مُختلق:
 *  - عدّاد الإصدارات والتحسينات محسوب آليًا من بنود CHANGELOG.md (بنود المستوى الأعلى
 *    تحت كل «## v…»؛ التكراران v1.19.0.1 / v1.22.5 المكرران في الملف عُدّا مرة واحدة)؛
 *  - توزيع السياقات تصنيف نصي لنفس البنود (مطابقة كلمات القدرة) — البند قد يُحتسب
 *    لسياقين، فالمجموع عبر السياقات ≥ إجمالي البنود، وهذا مقصود وموثق؛
 *  - قياسات Benchmark حية تشغّل الخدمات النقية الحقيقية للتطبيق عبر runBenchmarks
 *    (بوابة الانحدار نفسها المستخدمة في الترويج) — لا محاكاة ولا أرقام ثابتة.
 */

export type ReleaseMetric = {
  version: string
  /** عنوان الإصدار كما وثّقه سجل التغييرات */
  title: string
  /** عدد بنود التحسين الموثقة في هذا الإصدار */
  improvements: number
  /** التراكمي حتى هذا الإصدار (الأقدم أولًا في السلسلة الزمنية) */
  cumulative: number
}

/**
 * 18 إصدارًا موثقًا (v1.22.6 الحالي + 17 سابقًا) — 258 تحسينًا موثقًا.
 * الأرقام مولدة آليًا من CHANGELOG.md (scripts/context-metrics.mjs وقت البناء) —
 * حدّثها من السكربت عند إضافة إصدار جديد، لا تعدّلها يدويًا.
 */
export const RELEASE_METRICS: readonly ReleaseMetric[] = [
  { version: 'v1.22.6', title: 'Dark-Theme Collapsed-State Parity + Analyzing Page (Live Benchmarks)', improvements: 9, cumulative: 258 },
  { version: 'v1.22.5', title: 'Collapsed Sidebar Icon Rail (reference-image precision) + Timeline & Streaming Polish + Icon-Only Tool Chip', improvements: 10, cumulative: 249 },
  { version: 'v1.22.4', title: 'Plugins / My Gemo Back in the Sidebar (with Their Original Icons) + Popover Precision Hardening', improvements: 8, cumulative: 239 },
  { version: 'v1.22.3', title: 'Sidebar Mode Selector + Blur-Free Popovers + Anchoring Root Fix', improvements: 10, cumulative: 231 },
  { version: 'v1.22.2', title: 'Vision Evidence Waterfall + Composer Mode Selector', improvements: 9, cumulative: 221 },
  { version: 'v1.22.1', title: 'The "High-Risk Wall": Provider Content-Risk Rejections Handled Honestly', improvements: 8, cumulative: 212 },
  { version: 'v1.22.0', title: 'Live-Session Root Repairs: Real Diff Delivery, Live Preview Sync & Model Integrity', improvements: 5, cumulative: 204 },
  { version: 'v1.21.0', title: 'Complete Activity Timeline Redesign & Event System Repair', improvements: 9, cumulative: 199 },
  { version: 'v1.20.1', title: 'Chat Reliability, Capability Modality Intelligence & Adaptive Recovery', improvements: 16, cumulative: 190 },
  { version: 'v1.20.0', title: 'Agent Execution Integrity Repair (root-level runtime)', improvements: 12, cumulative: 174 },
  { version: 'v1.19.0.1', title: 'Dynamic Provider & Model Capability Intelligence (root-level architecture)', improvements: 23, cumulative: 162 },
  { version: 'v1.19.0', title: 'Project Intelligence, Multi-File Reasoning and Real Browser Execution', improvements: 24, cumulative: 139 },
  { version: 'v1.18.4.1', title: 'Root-Cause Repair Round (Effort Integrity + Memory Scoping + Authenticated Delivery)', improvements: 6, cumulative: 115 },
  { version: 'v1.18.4', title: 'Unified Root-Level Engineering Upgrade (Request Integrity + Streaming Reliability + Cloud Execution)', improvements: 32, cumulative: 109 },
  { version: 'v1.18.3', title: 'Thinking OFF Root-Level Enforcement & Streaming State Repair', improvements: 12, cumulative: 77 },
  { version: 'v1.18.2', title: 'Agent & Tools Root-Level Engineering Audit & Repair', improvements: 18, cumulative: 65 },
  { version: 'v1.18.0', title: 'Super Intelligence Core (Unified Intelligence)', improvements: 30, cumulative: 47 },
  { version: 'v1.17.0', title: 'Super Memory Intelligence + Super Agent Core', improvements: 17, cumulative: 17 },
]

export type ContextImprovement = {
  id: string
  /** تسمية السياق كما ستُعرض (المفتاح i18n اختياري — التسمية هنا ثابتة الإنجليزية) */
  label: string
  /** عدد البنود الموثقة المصنفة نصيًا لهذا السياق */
  count: number
}

/**
 * السياقات التسعة بترتيب الكثافة — تصنيف نصي لبنود CHANGELOG.md
 * (التصنيف النصي نفسه في scripts/context-metrics.mjs؛ هذه لقطة موثقة منه).
 * «تصميم الشبكات/الواجهات» يقع تحت ui + vision (توليد الويب والوسائط).
 */
export const CONTEXT_IMPROVEMENTS: readonly ContextImprovement[] = [
  { id: 'agent', label: 'Agent execution & tools', count: 113 },
  { id: 'ui', label: 'Interface & design generation', count: 98 },
  { id: 'providers', label: 'Provider & model intelligence', count: 95 },
  { id: 'reliability', label: 'Streaming & reliability', count: 66 },
  { id: 'memory', label: 'Memory & context', count: 64 },
  { id: 'security', label: 'Permissions & risk safety', count: 57 },
  { id: 'delivery', label: 'Files & delivery', count: 43 },
  { id: 'search', label: 'Search & research', count: 40 },
  { id: 'vision', label: 'Vision & media (3D / GIF / web)', count: 40 },
]

export const TOTAL_IMPROVEMENTS = RELEASE_METRICS.reduce((sum, r) => sum + r.improvements, 0)
export const RELEASE_COUNT = RELEASE_METRICS.length

/** أقدم الإصدارات أولًا لرسم منحنى التطور الزمني */
export const RELEASE_SERIES = [...RELEASE_METRICS].slice().reverse()

/** عينات واقعية يقيس عليها الجناح (نفس بنية مدخلات التطبيق الفعلية) */
const SAMPLE_MARKDOWN = [
  '# Delivery report',
  '',
  '## Summary',
  'The agent wrote **index.html** and verified it with the self-check gate.',
  '',
  '- 3 files delivered',
  '- 1 corrective round',
  '- `apply_patch` hunks: 7',
  '',
  '```html',
  '<!doctype html>',
  '<html lang="en"><head><meta charset="utf-8"></head>',
  '<body><main id="app"></main></body></html>',
  '```',
  '',
  '| File | Bytes | Status |',
  '| --- | --- | --- |',
  '| index.html | 1843 | verified |',
  '| styles.css | 921 | verified |',
].join('\n')

const SAMPLE_BUDGET: ContextElement[] = [
  { kind: 'system_instructions', content: 'You are Gemo, the crew lead. Deliver end to end. '.repeat(6), protectRank: PROTECT_RANKS.system_instructions },
  { kind: 'current_user_message', content: 'Build a responsive landing page for a mesh network startup, dark theme.', protectRank: PROTECT_RANKS.current_user_message },
  { kind: 'relevant_memory', content: 'User prefers dense layouts, teal accents, no emoji in deliverables.', protectRank: PROTECT_RANKS.relevant_memory },
  { kind: 'project_context', content: 'Workspace files: index.html, styles.css, app.js — SPA, no build step.', protectRank: PROTECT_RANKS.project_context },
  { kind: 'conversation_history', content: 'Previous round produced the hero section and the feature grid. '.repeat(4), protectRank: PROTECT_RANKS.conversation_history },
  { kind: 'tool_results', content: 'read_project_file index.html → 1843 bytes; preview_run ok in 212ms.', protectRank: PROTECT_RANKS.tool_results },
]

const SAMPLE_DIFF_BEFORE = Array.from({ length: 24 }, (_, i) => `const row_${i} = compute(${i})`).join('\n')
const SAMPLE_DIFF_AFTER = SAMPLE_DIFF_BEFORE.replace('row_12', 'row_12x').replace('compute', 'computeFast')

/**
 * جناح القياس الحي — كل حالة تشغّل خدمة نقية حقيقية (score = صحة، latency_ms = زمن).
 * خطوط الأساس محسوبة على جهاز مرجعي؛ التسامح واسع بما يكفي لعدم الاتهام الزائف،
 * وضيق بما يكفي ليلتقط انحدارًا حقيقيًا (×4 من الأساس على الأقل).
 */
export const ANALYZING_BENCHMARK_CASES: readonly BenchmarkCase[] = [
  {
    label: 'Token estimator — throughput (1.1 KB doc)',
    kind: 'latency_ms',
    baseline: 1,
    tolerance: 5,
    run: () => {
      const t0 = performance.now()
      let acc = 0
      for (let i = 0; i < 50; i += 1) acc += estimateTextTokens(SAMPLE_MARKDOWN)
      return acc >= 0 ? performance.now() - t0 : -1
    },
  },
  {
    label: 'Context budget planner — 6 elements, 32 K window',
    kind: 'latency_ms',
    baseline: 2,
    tolerance: 8,
    run: () => {
      const t0 = performance.now()
      const plan = planContextBudget(SAMPLE_BUDGET)
      return plan.allocations.length === SAMPLE_BUDGET.length ? performance.now() - t0 : -1
    },
  },
  {
    label: 'Hash embeddings + cosine — identical-text similarity',
    kind: 'score',
    baseline: 0.99,
    tolerance: 0.06,
    run: () => {
      const text = 'Gemo plans the task, executes the tools and verifies the delivery.'
      return cosineSparse(hashEmbed(text), hashEmbed(text))
    },
  },
  {
    label: 'Hash embeddings + cosine — unrelated-text separation',
    kind: 'score',
    baseline: 0.7,
    tolerance: 0.3,
    run: () => {
      const a = hashEmbed('mesh network topology design with redundant gateways')
      const b = hashEmbed('strawberry cheesecake recipe with whipped cream')
      // الفصل الصحيح: تشابه منخفض — الدرجة = 1 − |cos| (القياس الفعلي ≈ 0.76)
      return 1 - Math.min(1, Math.abs(cosineSparse(a, b)))
    },
  },
  {
    label: 'Markdown AST parser — tables, code, lists',
    kind: 'latency_ms',
    baseline: 3,
    tolerance: 12,
    run: () => {
      const t0 = performance.now()
      const ast = toMdAst(SAMPLE_MARKDOWN, { sources: undefined, disableLink: false })
      return ast.children.length > 0 ? performance.now() - t0 : -1
    },
  },
  {
    label: 'Diff engine — 24-line patch',
    kind: 'latency_ms',
    baseline: 1,
    tolerance: 6,
    run: () => {
      const t0 = performance.now()
      const diff = diffLines(SAMPLE_DIFF_BEFORE, SAMPLE_DIFF_AFTER)
      return diff.length > 0 ? performance.now() - t0 : -1
    },
  },
]

/**
 * تشغيل الجناح الحي عبر بوابة الانحدار الرسمية (runBenchmarks).
 * تسخين أحادي قبل القياس: كل حالة تُشغّل مرة تُهمل (استقرار JIT — أول تشغيل بارد
 * قد يضاعف الزمن ×4 بلا انحدار حقيقي)، ثم يُقاس التشغيل الفعلي على الحالة الدافئة.
 */
export const runAnalyzingBenchmarks = async (): Promise<BenchmarkReport> => {
  for (const c of ANALYZING_BENCHMARK_CASES) {
    try {
      await c.run()
    } catch {
      // التسخين لا يقيّم — الفشل هنا يُلتقط ويُبلّغ عنه في التشغيل الرسمي بعده
    }
  }
  return runBenchmarks(ANALYZING_BENCHMARK_CASES)
}
