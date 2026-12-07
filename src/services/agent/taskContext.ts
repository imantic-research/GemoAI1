/**
 * Task Context Builder（v1.19.0 · P1 — Task-Aware Context Construction）:
 * قبل تحرير أي مشروع: حدّد الوحدات ذات الصلة بالمهمة، تتبّع المستدعين والاعتماديات،
 * اقرأ الواجهات/العقود، افحص الاختبارات المرتبطة، وكوّن حزمة سياق خاصة بالمهمة —
 * بميزانية صريحة (tokens) لا بقراءة المستودع كله في كل طلب.
 *
 * - اختيار الأهداف: من نص المهمة (مسارات مذكورة صراحةً) + أسماء وحدات مذكورة؛
 * - BFS على الرسم البياني (dependencies + reverse dependents) بميزانية؛
 * - العقود: أسماء الصادرات لكل وحدة (من projectGraph) + مقاطع interface مقتطفة؛
 * - المورد المشترك: تحذير صريح إذا كان الهدف مكونًا/حالة مشتركة (≥2 مستورد)؛
 * - حزمة السياق = عناصر مرتبة بالأولوية (الهدف > مباشر > اختبارات > غير مباشر).
 */

import {
  dependenciesClosure,
  dependentsClosure,
  relatedTests,
  describeProject,
  type ProjectGraph,
} from './projectGraph.js'
import { estimateTextTokens } from './tokenEstimate.js'

export type TaskContextEntry = {
  path: string
  reason: 'target' | 'dependency' | 'dependent' | 'test' | 'shared'
  exports: string[]
  /** مقتطف العقد (أول عبارات interface/type + توقيع الدوال) — مقتطع بميزانية */
  contractExcerpt: string | null
}

export type TaskContextPackage = {
  goal: string
  targets: string[]
  entries: TaskContextEntry[]
  relatedTestPaths: string[]
  sharedWarnings: string[]
  projectSummary: string
  budget: { limitTokens: number; usedTokens: number; droppedForBudget: string[] }
}

export const DEFAULT_TASK_CONTEXT_TOKENS = 8_000

/** استخراج مسارات مذكورة صراحة في نص المهمة */
export const extractTargetPathsFromText = (
  text: string,
  graph: ProjectGraph,
): string[] => {
  const targets = new Set<string>()
  // مسارات صريحة (src/foo.ts أو foo.tsx أو backend/x.py)
  for (const m of text.matchAll(/(?:^|[\s'"`(])([\w./-]+\.(?:tsx?|jsx?|mjs|vue|py|go|rs|css|scss|html))/g)) {
    const raw = m[1].replace(/^[./]+/, '')
    for (const candidate of [raw, normalizeWithExtensions(graph, raw)]) {
      if (graph.nodes.has(candidate)) {
        targets.add(candidate)
        break
      }
    }
  }
  // أسماء ملفات مجردة (Button.tsx / app.py) تُطابق بأسماء base فريدة
  for (const m of text.matchAll(/\b([A-Za-z_][\w-]*\.(?:tsx?|jsx?|vue|py|go|rs))\b/g)) {
    const base = m[1]
    const hits = [...graph.nodes.keys()].filter((p) => p.split('/').pop() === base)
    if (hits.length === 1) {
      targets.add(hits[0])
    }
  }
  return [...targets].slice(0, 12)
}

const normalizeWithExtensions = (_graph: ProjectGraph, raw: string): string => raw

/** مقتطف العقد: interface/type/def/fn الرؤوس فقط (لا جسم) — بحد أقصى للسطور */
export const extractContractExcerpt = (content: string, maxLines = 24): string | null => {
  const lines: string[] = []
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (
      /^(?:export\s+)?(?:declare\s+)?(?:interface|type|abstract\s+class|class|def|class|func|fn|pub\s+fn|pub\s+struct|type|const|let|var)\b/.test(trimmed) ||
      /^(?:export\s+)?(?:async\s+)?function\s+/.test(trimmed)
    ) {
      lines.push(trimmed.slice(0, 160))
    }
    if (lines.length >= maxLines) break
  }
  return lines.length > 0 ? lines.join('\n') : null
}

export type TaskContextInput = {
  goal: string
  /** مسارات مستهدفة صريحة (من الأداة أو المستخدم)؛ فارغة → استخراج من النص */
  targetPaths?: string[]
  limitTokens?: number
  /** محتوى الملفات المتاحة (يُقرأ بالفعل من مساحة العمل — لا إعادة قراءة هنا) */
  readFile?: (path: string) => string | null
}

/** بناء حزمة سياق المهمة — BFS بميزانية، بلا قراءة كاملة للمستودع */
export const buildTaskContext = (
  graph: ProjectGraph,
  input: TaskContextInput,
): TaskContextPackage => {
  const limit = input.limitTokens ?? DEFAULT_TASK_CONTEXT_TOKENS
  const targets = (input.targetPaths?.length ? input.targetPaths : extractTargetPathsFromText(input.goal, graph))
    .filter((p) => graph.nodes.has(p))
    .slice(0, 12)

  const deps = dependenciesClosure(graph, targets, 2)
  const dependents = dependentsClosure(graph, targets)
  const tests = relatedTests(graph, targets)
  const sharedSet = new Set(graph.sharedModules)

  const priority: { path: string; reason: TaskContextEntry['reason'] }[] = [
    ...targets.map((path) => ({ path, reason: 'target' as const })),
    ...deps.direct.map((path) => ({ path, reason: 'dependency' as const })),
    // الاختبارات قبل المعتمدين العامّين — ملف الاختبار يظهر كاختبار لا كمعتمد
    ...tests.map((path) => ({ path, reason: 'test' as const })),
    ...dependents.direct.map((path) => ({ path, reason: 'dependent' as const })),
    ...deps.indirect.map((path) => ({ path, reason: 'dependency' as const })),
    ...dependents.indirect.map((path) => ({ path, reason: 'dependent' as const })),
  ]

  const entries: TaskContextEntry[] = []
  const dropped: string[] = []
  const seen = new Set<string>()
  let used = estimateTextTokens(describeProject(graph)) + estimateTextTokens(input.goal)

  for (const { path, reason } of priority) {
    if (seen.has(path)) continue
    const node = graph.nodes.get(path)
    if (!node) continue
    seen.add(path)
    const contract = input.readFile ? extractContractExcerpt(input.readFile(path) ?? '') : null
    const cost = estimateTextTokens(`${path} ${node.exports.join(',')} ${contract ?? ''}`) + 12
    if (used + cost > limit) {
      dropped.push(path)
      continue
    }
    used += cost
    entries.push({
      path,
      reason,
      exports: node.exports.slice(0, 40),
      contractExcerpt: contract,
    })
  }

  const sharedWarnings = targets
    .filter((path) => sharedSet.has(path))
    .map(
      (path) =>
        `"${path}" is SHARED (imported by ${(graph.reverse.get(path) ?? []).length} modules) — changes propagate widely; verify all importers.`,
    )

  return {
    goal: input.goal.slice(0, 400),
    targets,
    entries,
    relatedTestPaths: tests,
    sharedWarnings,
    projectSummary: describeProject(graph),
    budget: { limitTokens: limit, usedTokens: used, droppedForBudget: dropped },
  }
}

/** نص الحزمة القابل للحقن في system prompt (P1 wiring) */
export const taskContextPrompt = (pkg: TaskContextPackage): string | null => {
  if (pkg.entries.length === 0) {
    return null
  }
  const lines: string[] = [
    'TASK CONTEXT (dependency-aware package — read these files/contracts before editing):',
    `Goal: ${pkg.goal}`,
  ]
  for (const entry of pkg.entries.slice(0, 40)) {
    lines.push(
      `- [${entry.reason}] ${entry.path}` +
        (entry.exports.length > 0 ? ` — exports: ${entry.exports.slice(0, 12).join(', ')}` : '') +
        (entry.contractExcerpt ? `\n    contract:\n${entry.contractExcerpt.split('\n').map((l) => `    ${l}`).join('\n')}` : ''),
    )
  }
  if (pkg.relatedTestPaths.length > 0) {
    lines.push(`- Related tests to run after changes: ${pkg.relatedTestPaths.slice(0, 20).join(', ')}`)
  }
  for (const warning of pkg.sharedWarnings) {
    lines.push(`- WARNING: ${warning}`)
  }
  if (pkg.budget.droppedForBudget.length > 0) {
    lines.push(`- Context budget: ${pkg.budget.droppedForBudget.length} lower-priority modules omitted (${pkg.budget.usedTokens}/${pkg.budget.limitTokens} tokens)`)
  }
  lines.push('When your change affects other modules listed above, read them and verify compatibility before claiming success.')
  return lines.join('\n')
}
