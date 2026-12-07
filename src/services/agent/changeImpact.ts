/**
 * Change Impact Analysis（v1.19.0 · P2 — Change Impact Analysis）:
 * قبل تطبيق التغيير: حدّد الملفات المعدّلة مباشرة، المتأثرة غير المباشرة،
 * الواجهات/العقود المشتركة، مخاطر الكسر المحتملة، والاختبارات وأهداف البناء ذات الصلة.
 * بعد التحرير: افحص الـ diff الفعلي وتحقق من الاعتماديات المتأثرة —
 * «تعديل الملف بلا أخطاء نحو» لا يعني «المشروع أُصلح».
 *
 * - فرق الصادرات (before/after) يحدد العقود المحذوفة/المعدّلة؛
 * - كسر محتمل = صادرة محذوفة يستهلكها أحد المعتمدين (بمطابقة استيراد/استخدام)؛
 * - التحقق بعد التحرير: إعادة تحليل الوحدة + التأكد من أن حوافها ما زالت تحلّ
 *   (import مكسور = ملف هدف حُذف أو أعيدت تسميته) + تشغيل الاختبارات المرتبطة.
 */

import {
  buildProjectGraph,
  dependentsClosure,
  relatedTests,
  extractExports,
  detectLanguage,
  isTestPath,
  type ProjectFile,
  type ProjectGraph,
} from './projectGraph.js'

export type ExportDiff = {
  added: string[]
  removed: string[]
  unchangedCount: number
}

export type ImpactReport = {
  path: string
  beforeExports: string[]
  afterExports: ExportDiff
  directDependents: string[]
  indirectDependents: string[]
  sharedInterface: boolean
  breakingRisks: { exportName: string; importers: string[] }[]
  relatedTestPaths: string[]
  /** خطوات التحقق الإلزامية بعد التطبيق */
  verificationChecklist: string[]
}

/** فرق الصادرات بين نسختين من نفس الملف */
export const diffExports = (before: readonly string[], after: readonly string[]): ExportDiff => {
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  return {
    added: after.filter((n) => !beforeSet.has(n)),
    removed: before.filter((n) => !afterSet.has(n)),
    unchangedCount: after.filter((n) => beforeSet.has(n)).length,
  }
}

/** أسماء الاستيراد داخل ملف (لمطابقة الكسر: أي اسم يستهلكه المعتمد) */
const importedNamesIn = (path: string, graph: ProjectGraph): Set<string> => {
  const node = graph.nodes.get(path)
  if (!node) return new Set()
  const names = new Set<string>()
  // لا نعيد تحليل النص هنا (يُحفظ في importSpecifiers فقط) — نستخدم أسماء
  // الصادرات الخاصة بالوحدات المستوردة (استهلاك محتمل) — نهج محافظ لا يفوّت كسرًا.
  for (const dep of node.resolvedImports) {
    for (const exp of graph.nodes.get(dep)?.exports ?? []) {
      names.add(exp)
    }
  }
  return names
}

/** تحليل أثر تغيير مسار — beforeContent بعد التطبيق (null = ملف جديد) */
export const analyzeChangeImpact = (
  graph: ProjectGraph,
  input: {
    path: string
    beforeContent: string | null
    afterContent: string
  },
): ImpactReport => {
  const language = detectLanguage(input.path)
  const beforeExports = input.beforeContent !== null ? extractExports(language, input.beforeContent) : []
  const afterExports = extractExports(language, input.afterContent)
  const diff = diffExports(beforeExports, afterExports)
  const closureAll = dependentsClosure(graph, [input.path])
  // المعتمدون الإنتاجيون وحدهم في القائمة (ملفات الاختبارات تُبلَّغ في relatedTestPaths
  // الخاصة بها — لا تختلط الأدوار)
  const closure = {
    direct: closureAll.direct.filter((p) => !isTestPath(p)),
    indirect: closureAll.indirect.filter((p) => !isTestPath(p)),
    all: closureAll.all,
  }
  const tests = relatedTests(graph, [input.path])
  const importers = graph.reverse.get(input.path) ?? []
  const sharedInterface = importers.length >= 2

  const breakingRisks: { exportName: string; importers: string[] }[] = []
  for (const removed of diff.removed) {
    const consumers = importers.filter((dep) => importedNamesIn(dep, graph).has(removed))
    breakingRisks.push({ exportName: removed, importers: consumers.length > 0 ? consumers : importers })
  }
  // تغيّر ملف مشترك بلا كسر صادرات يبقى خطرًا سلوكيًا (≥2 مستورد)
  if (sharedInterface && breakingRisks.length === 0 && input.beforeContent !== null) {
    breakingRisks.push({ exportName: '(behavior)', importers })
  }

  const checklist = [
    input.beforeContent === null
      ? `New file "${input.path}": ensure imports referencing it resolve and no name collisions with siblings.`
      : `Re-read "${input.path}" after the edit and confirm the actual diff matches the intent.`,
    closure.direct.length > 0
      ? `Read and verify the ${closure.direct.length} direct dependent(s): ${closure.direct.slice(0, 8).join(', ')}.`
      : 'No direct dependents — verify the file itself still parses and runs.',
    tests.length > 0
      ? `Run the related tests: ${tests.slice(0, 8).join(', ')}.`
      : 'No related tests found — state explicitly that verification by tests was not possible.',
    breakingRisks.length > 0
      ? 'Breaking-risk exports detected — confirm each consumer is updated or the removal is intentional.'
      : 'No removed exports — contract preserved.',
  ]

  return {
    path: input.path,
    beforeExports: beforeExports.slice(0, 60),
    afterExports: diff,
    directDependents: closure.direct,
    indirectDependents: closure.indirect,
    sharedInterface,
    breakingRisks,
    relatedTestPaths: tests,
    verificationChecklist: checklist,
  }
}

export type PostEditVerification = {
  path: string
  parses: boolean
  importsResolve: { broken: string[] }
  dependentsIntact: boolean
  testsSuggested: string[]
  verdict: 'verified' | 'warnings' | 'broken'
  notes: string[]
}

/** فحص نحوي مقتضب (أقواس متوازنة + لا قوالب نصفية) — بديل صدق عن مدّعي "يترجم" */
export const quickSyntaxCheck = (language: string, content: string): boolean => {
  if (language === 'json') {
    try {
      JSON.parse(content)
      return true
    } catch {
      return false
    }
  }
  if (language === 'css' || language === 'scss' || language === 'html' || language === 'md') {
    return content.trim().length > 0
  }
  // إزالة السلاسل والتعليقات قبل عدّ الأقواس (تقدير صادق، ليس محلّلًا كاملًا)
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/#[^\n]*/g, (m) => (language === 'py' || language === 'rs' ? '' : m))
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\[\s\S])*`/g, '``')
  let balance = 0
  for (const ch of stripped) {
    if (ch === '{' || ch === '(' || ch === '[') balance += 1
    else if (ch === '}' || ch === ')' || ch === ']') balance -= 1
    if (balance < -2) return false
  }
  // كود سليم = توازن تام (0) — نص منشور ناقص يبقى غير متوازن
  return balance === 0
}

/** التحقق بعد التحرير: أعد تحليل الملف (تدريجيًا) وتأكد أن كل شيء ما زال مترابطًا */
export const verifyAfterEdit = (
  previousGraph: ProjectGraph,
  files: readonly ProjectFile[],
  changedPath: string,
): { graph: ProjectGraph; verification: PostEditVerification } => {
  const graph = buildProjectGraph(files, previousGraph)
  const node = graph.nodes.get(changedPath)
  const notes: string[] = []
  if (!node) {
    return {
      graph,
      verification: {
        path: changedPath,
        parses: false,
        importsResolve: { broken: [] },
        dependentsIntact: false,
        testsSuggested: [],
        verdict: 'broken',
        notes: ['file disappeared from the workspace after the edit — verify deletion intent'],
      },
    }
  }
  const file = files.find((f) => f.path === changedPath)
  const parses = file ? quickSyntaxCheck(node.language, file.content) : true
  const broken: string[] = []
  // كسر فعلي: spec نسبي لا يحلّ إلى أي ملف موجود
  const filePaths = new Set(files.map((f) => f.path))
  for (const spec of node.importSpecifiers) {
    if (spec.startsWith('.')) {
      const target = spec.replace(/^\.\//, '')
      const dir = changedPath.includes('/') ? changedPath.slice(0, changedPath.lastIndexOf('/')) : ''
      const base = normalizeSpec(`${dir}/${target}`)
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.json`, `${base}/index.ts`, `${base}/index.tsx`, `${base}.css`, `${base}.vue`, `${base}.py`]
      if (!candidates.some((c) => filePaths.has(c))) {
        broken.push(spec)
      }
    }
  }
  const dependents = graph.reverse.get(changedPath) ?? []
  const dependentsIntact = dependents.every((dep) => {
    const depNode = graph.nodes.get(dep)
    return depNode ? depNode.resolvedImports.every((r) => graph.nodes.has(r)) : false
  })
  const testsSuggested = relatedTests(graph, [changedPath])
  if (!parses) notes.push('syntax balance check failed — likely broken edit')
  if (broken.length > 0) notes.push(`unresolved relative imports: ${broken.join(', ')}`)
  if (!dependentsIntact) notes.push('some dependents now reference missing modules')
  const verdict: PostEditVerification['verdict'] =
    !parses || broken.length > 0 ? 'broken' : notes.length > 0 ? 'warnings' : 'verified'
  if (verdict === 'verified') {
    notes.push('file re-analyzed: parses, imports resolve, dependents intact')
  }
  return {
    graph,
    verification: {
      path: changedPath,
      parses,
      importsResolve: { broken },
      dependentsIntact,
      testsSuggested,
      verdict,
      notes,
    },
  }
}

const normalizeSpec = (p: string): string => {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

/** نص التقرير القابل للحقن (P2 wiring — أداة change_impact) */
export const impactReportPrompt = (report: ImpactReport): string => {
  const indirectPreview =
    report.indirectDependents.length > 0
      ? report.indirectDependents.slice(0, 10).join(', ') + (report.indirectDependents.length > 10 ? ` (+${report.indirectDependents.length - 10} more)` : '')
      : 'none'
  const lines: string[] = [
    `CHANGE IMPACT — ${report.path}`,
    `Exports: +${report.afterExports.added.length} -${report.afterExports.removed.length} (unchanged ${report.afterExports.unchangedCount})`,
    `Direct dependents (${report.directDependents.length}): ${report.directDependents.slice(0, 10).join(', ') || 'none'}`,
    `Indirect dependents (${report.indirectDependents.length}): ${indirectPreview}`,
    report.sharedInterface ? 'SHARED module — changes propagate to multiple importers.' : 'Single-consumer module.',
  ]
  for (const risk of report.breakingRisks.slice(0, 8)) {
    lines.push(`RISK: export "${risk.exportName}" ← consumers: ${risk.importers.slice(0, 6).join(', ') || 'unknown'}`)
  }
  if (report.relatedTestPaths.length > 0) {
    lines.push(`Related tests: ${report.relatedTestPaths.slice(0, 8).join(', ')}`)
  } else {
    lines.push('Related tests: NONE — you must state that test verification was not available.')
  }
  lines.push('Verification checklist:')
  for (const item of report.verificationChecklist) {
    lines.push(`  * ${item}`)
  }
  return lines.join('\n')
}
