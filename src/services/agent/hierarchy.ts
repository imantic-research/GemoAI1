import { childBudget, MAX_LEAF_TASKS, type TaskGraph } from '../core/taskGraph.js'

/**
 * Hierarchy（v1.23.0 · سياسة التفويض الموحدة — مصدر حقيقة واحد）:
 *
 * الجذور المُصلَحة (تدقيق v1.23.0):
 *  1. كان decideDelegation يُستدعى برسم مُصطنع من عقدة واحدة (stream.ts) —
 *     تتبع العمق/الأوراق كان شكليًا؛ الآن DelegationLedger يتتبع الشجرة الحقيقية
 *     لكل جلسة (عمق فعلي، أوراق فعلية، حالة كل تفويض، ملفات كُتبت فعلاً)؛
 *  2. كانت القاعدة الهرمية توعد الوكلاء بتفويض العمق 2 بينما الواجهة التنفيذية
 *     تسلبهم delegate_task — الآن العمقان حقيقيان: وكيل العمق 1 يستطيع تفويض
 *     أحفاد بأدوات القراءة/التنفيذ فقط (DEPTH2_ALLOWED_TOOLS)، ووكيل العمق 2
 *     لا يملك delegate_task إطلاقًا (القاعدة النصية تطابق الواجهة حرفيًا)؛
 *  3. الميزانية كانت تُحسب من ثابت — الآن من الخطوات المتبقية الفعلية للفارد.
 *
 * قاعدة واحدة تحكم كل شيء: beginDelegation (قرار) → settleDelegation (تصفية).
 * لا حدود متناقضة في ملفات منفصلة — هذه هي السياسة الوحيدة.
 */

/** عمق التفويض الأقصى (0 = الجذر؛ يسمح لسلسلة جذر → ابن → حفيد) */
export const DELEGATION_DEPTH_LIMIT = 2

/** قائمة أدوات الطبقة الثانية (مقصوصة عمدًا — بلا تفويض ولا كتابة خطرة) */
export const DEPTH2_ALLOWED_TOOLS: readonly string[] = [
  'web_search',
  'read_link',
  'list_project_files',
  'read_project_file',
  'search_files',
  'file_metadata',
  'python_run',
  'run_js',
  'semantic_search',
  'memory_search',
  'code_analysis',
] as const

export const DEPTH1_DENIED_FOR_DEPTH2 = new Set([
  'delegate_task',
  'agent_delegate',
  'write_file',
  'edit_file',
  'delete_file',
  'apply_patch',
  'move_file',
  'copy_file',
  'create_directory',
  'image_generate',
  'api_request',
])

export type HierarchyVerdict =
  | { ok: true; tools: readonly string[]; budget: number; depth: 1 | 2; delegationId: string }
  | { ok: false; reason: 'depth_limit' | 'leaf_limit' | 'budget_exhausted' }

/** تصفية أدوات الطبقة الثانية: كل ما ليس في القائمة المسموحة يُسقط صامتًا */
export const filterToolsForDepth2 = (requested: readonly string[]): string[] =>
  requested.filter((t) => DEPTH2_ALLOWED_TOOLS.includes(t) && !DEPTH1_DENIED_FOR_DEPTH2.has(t))

// ---------- سجل التفويض الحقيقي (لكل جلسة — شجرة فعليّة لا رسم مُصطنع) ----------

type LedgerNode = {
  id: string
  sessionId: string
  role: string
  depth: 1 | 2
  status: 'running' | 'done' | 'failed' | 'cancelled'
  filesWritten: string[]
  startedAt: number
  settledAt?: number
}

const ledgers = new Map<string, Map<string, LedgerNode>>()
const ledgerSeq = new Map<string, number>()

const ledgerOf = (sessionId: string): Map<string, LedgerNode> => {
  let ledger = ledgers.get(sessionId)
  if (!ledger) {
    ledger = new Map()
    ledgers.set(sessionId, ledger)
  }
  return ledger
}

/** قراءة فقط: شجرة جلسة (للتشخيص وصفحة التطور) */
export const inspectDelegationLedger = (sessionId: string): readonly LedgerNode[] =>
  [...ledgerOf(sessionId).values()]

/** إعادة تعيين (اختبارات / تنظيف) */
export const resetDelegationLedger = (sessionId: string): void => {
  ledgers.delete(sessionId)
  ledgerSeq.delete(sessionId)
}

/**
 * قرار التفويض الموحد — يُستدعى من نقطة تنفيذ delegate_task الوحيدة:
 * - parentDepth: عمق الفارد الحقيقي (0 = القائد، 1 = وكيل يفوّض حفيدًا)؛
 * - parentRemainingSteps: الخطوات المتبقية الفعلية (الميزانية موروثة نصفها)؛
 * - الحدود: عمق ≤ 2، أوراق ≤ MAX_LEAF_TASKS على مستوى الجلسة، ميزانية ≥ 1.
 */
export const beginDelegation = (
  sessionId: string,
  input: {
    role: string
    parentDepth: 0 | 1
    parentRemainingSteps: number
  }
): HierarchyVerdict => {
  const ledger = ledgerOf(sessionId)
  if (input.parentDepth + 1 > DELEGATION_DEPTH_LIMIT) {
    return { ok: false, reason: 'depth_limit' }
  }
  // سقف الأوراق على مستوى الجلسة — كان حبرًا في الرسم المُصطنع
  const leaves = [...ledger.values()].filter((node) => node.status === 'running' || node.status === 'done').length
  if (leaves + 1 > MAX_LEAF_TASKS) {
    return { ok: false, reason: 'leaf_limit' }
  }
  const budget = childBudget(input.parentRemainingSteps)
  if (budget < 1 || input.parentRemainingSteps < 1) {
    return { ok: false, reason: 'budget_exhausted' }
  }
  const seq = (ledgerSeq.get(sessionId) ?? 0) + 1
  ledgerSeq.set(sessionId, seq)
  const id = `del_${sessionId}_${seq}`
  ledger.set(id, {
    id,
    sessionId,
    role: input.role.slice(0, 40),
    depth: (input.parentDepth + 1) as 1 | 2,
    status: 'running',
    filesWritten: [],
    startedAt: Date.now(),
  })
  return {
    ok: true,
    depth: (input.parentDepth + 1) as 1 | 2,
    budget,
    delegationId: id,
    // أدوات الطبقة الثانية للعمق 2 فقط؛ العمق 1 يحصل على القائمة الكاملة للوكلاء
    tools: input.parentDepth + 1 === 2 ? filterToolsForDepth2(DEPTH2_ALLOWED_TOOLS) : DEPTH2_ALLOWED_TOOLS,
  }
}

/** تصفية نتيجة تفويض (نجاح/فشل/إلغاء) + الملفات المكتوبة فعليًا (للتنسيق والتحقق) */
export const settleDelegation = (
  sessionId: string,
  delegationId: string,
  status: 'done' | 'failed' | 'cancelled',
  filesWritten?: readonly string[]
): void => {
  const node = ledgerOf(sessionId).get(delegationId)
  if (!node) {
    return
  }
  node.status = status
  node.settledAt = Date.now()
  if (filesWritten) {
    // إزالة التكرار — الملف مرصود مرة واحدة (التنسيق والتعارض يقرآن هنا)
    node.filesWritten = [...new Set(filesWritten)].slice(0, 24)
  }
}

/** هل للجلسة تفويضات قيد التشغيل؟ (عرض النشاط الحي) */
export const hasRunningDelegations = (sessionId: string): boolean =>
  [...ledgerOf(sessionId).values()].some((node) => node.status === 'running')

/**
 * كشف تعارض الملفات بين أشقاء الدفعة المتوازية: وكيلان كتبا نفس الملف —
 * القائد يُبلَّغ صراحة ليحكم (آخر كتابة تفوز عمليًا لكن الحكم يُعلن).
 */
export const detectFileConflicts = (
  results: readonly { role: string; files: readonly string[] }[]
): { file: string; roles: string[] }[] => {
  const byFile = new Map<string, string[]>()
  for (const result of results) {
    for (const file of result.files) {
      const roles = byFile.get(file) ?? []
      roles.push(result.role)
      byFile.set(file, roles)
    }
  }
  return [...byFile.entries()]
    .filter(([, roles]) => roles.length > 1)
    .map(([file, roles]) => ({ file, roles }))
}

/** الحد المعلن للقائد (برومبت القائد — يطابق الواجهة التنفيذية حرفيًا) */
export const HIERARCHY_PROMPT_RULE =
  `You may delegate specialist subagents (depth 1, max ${MAX_LEAF_TASKS} concurrent session-wide). ` +
  `Each depth-1 subagent may itself delegate ONE more level of read/execute-only specialists ` +
  `(depth 2 — no file writes, no further delegation) with half its remaining budget. ` +
  `Never delegate a task you have not described as a self-contained goal.`

/** قاعدة الوكيل حسب عمقه — النص يطابق ما تسمح به الأدوات فعلاً */
export const subagentDelegationRule = (depth: 1 | 2): string =>
  depth === 1
    ? `6. Delegation: you may call delegate_task to spawn ONE more level of read/execute-only specialists (depth 2, max ${MAX_LEAF_TASKS} leaves session-wide). Depth-2 agents cannot write files and cannot delegate further. Delegate only when parallelism or isolation genuinely helps; otherwise finish the scope yourself.`
    : `6. Hierarchy: you are a depth-2 specialist — you have NO delegate_task and NO file-write tools. Complete your scoped read/execute task yourself and report findings.`

// TaskGraph type re-export kept for callers that import it from here
export type { TaskGraph }
