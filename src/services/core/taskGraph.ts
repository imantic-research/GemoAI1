/**
 * Task Graph（v1.18.0 · رسم المهام الحي — نواة الذكاء الموحدة）:
 * DAG بعقد مهام بحالات صريحة، يدعم إعادة التخطيط الجزئي عند الفشل (لا تمس العقد
 * المنجزة)، وتتبع نسب الوكيل (منع التفويض الدائري + عمق مضبوط)، وميزانية موروثة
 * مشتركة (الابن ≤ نصف المتبقي، مقصوصة عند 8 خطوات) — عقد الملحق ب في البرومبت.
 *
 * صفر اعتماديات (Node مباشرة عبر unit-build). الحالات مغلقة: pending → active →
 * done / failed؛ revised = عقدة نتجت عن إعادة تخطيط (بديل عن pending فاشل الأصل).
 */

export type TaskNodeStatus = 'pending' | 'active' | 'done' | 'failed' | 'revised'

export type TaskNode = {
  id: string
  title: string
  tools?: string[]
  status: TaskNodeStatus
  /** عمق التفويض: 0 = الجذر (خطة الوكيل الرئيسي)، 1 = ابن، 2 = حفيد (السقف) */
  depth: 0 | 1 | 2
  parentId?: string
  /** عدد إعادة المحاولة المستهلكة للعقدة (سقف MAX_STEP_RETRIES = 1 كما في v1.17) */
  retries: number
}

export type TaskGraph = {
  goal: string
  nodes: TaskNode[]
  createdAt: number
  /** عدّاد الأنساب لتوليد معرفات حتمية قابلة للاختبار */
  nextId: number
}

/** حدود الهرمية (البرومبت: عمق ≤ 2، سقف 8 أوراق، ميزانية الابن ≤ نصف المتبقي/8) */
export const MAX_DEPTH = 2 as const
export const MAX_LEAF_TASKS = 8
export const MAX_REVISE_NODES = 5
export const CHILD_BUDGET_CAP = 8
/** ميزانية خطوات الجذر الافتراضية (توريث لاحقًا من computeStepBudget الفعلي) */
export const ROOT_BUDGET = 32

export type TaskGraphError =
  | 'unknown_node'
  | 'bad_transition'
  | 'depth_limit'
  | 'leaf_limit'
  | 'no_pending'

const createId = (graph: { nextId: number }): string => {
  const id = `t${graph.nextId}`
  graph.nextId += 1
  return id
}

/** بناء رسم من قائمة عناوين (الهدف + خطوات الخطة المعتمدة) — حتمي للاختبارات */
export const createGraph = (goal: string, titles: readonly string[]): TaskGraph => {
  const graph: TaskGraph = { goal, nodes: [], createdAt: Date.now(), nextId: 1 }
  for (const raw of titles.slice(0, 10)) {
    const title = String(raw).trim()
    if (!title) {
      continue
    }
    graph.nodes.push({ id: createId(graph), title, status: 'pending', depth: 0, retries: 0 })
  }
  return graph
}

const findNode = (graph: TaskGraph, id: string): TaskNode | undefined =>
  graph.nodes.find((node) => node.id === id)

/** انتقال الحالة المغلق: فقط pending→active، active→done/failed، failed→revised(عبر revise) */
export const advance = (graph: TaskGraph, id: string, to: 'active' | 'done' | 'failed'):
  | { ok: true; node: TaskNode }
  | { ok: false; error: TaskGraphError } => {
  const node = findNode(graph, id)
  if (!node) {
    return { ok: false, error: 'unknown_node' }
  }
  const allowed: Record<TaskNodeStatus, TaskNodeStatus[]> = {
    pending: ['active'],
    active: ['done', 'failed'],
    done: [],
    failed: [],
    revised: ['active'],
  }
  if (!allowed[node.status].includes(to)) {
    return { ok: false, error: 'bad_transition' }
  }
  if (to === 'failed') {
    node.retries += 1
  }
  node.status = to
  return { ok: true, node }
}

/** الأوراق المنجزة (لأغراض ميزانية الهرمية) */
const doneLeafCount = (graph: TaskGraph): number =>
  graph.nodes.filter((n) => n.status === 'done' && n.depth > 0).length

/**
 * قرار التفويض الهرمي: هل يمكن للعقدة parent تفويض ابنًا جديدًا؟
 * - العمق: parent.depth + 1 ≤ MAX_DEPTH
 * - الأوراق: سقف 8 أوراق إجمالية
 * - الدوائر: مستحيلة بالبناء (parentId يحدد نسبًا شجرية فقط) — يوثق هنا للفحص
 */
export const canDelegate = (graph: TaskGraph, parentId: string):
  | { ok: true }
  | { ok: false; error: TaskGraphError } => {
  const parent = findNode(graph, parentId)
  if (!parent) {
    return { ok: false, error: 'unknown_node' }
  }
  if (parent.depth + 1 > MAX_DEPTH) {
    return { ok: false, error: 'depth_limit' }
  }
  const leaves = graph.nodes.filter((n) => n.depth === parent.depth + 1 && n.parentId === parentId).length
  if (doneLeafCount(graph) + leaves + 1 > MAX_LEAF_TASKS) {
    return { ok: false, error: 'leaf_limit' }
  }
  return { ok: true }
}

/** ميزانية الابن الموروثة: min(متبقي الأب ÷ 2، 8) — الأب لا يُترك بلا وقود */
export const childBudget = (parentRemainingSteps: number): number =>
  Math.max(1, Math.min(CHILD_BUDGET_CAP, Math.floor(parentRemainingSteps / 2)))

/** إضافة ابن لعقدة (بعد canDelegate) */
export const addChild = (graph: TaskGraph, parentId: string, title: string, tools?: string[]):
  | { ok: true; node: TaskNode }
  | { ok: false; error: TaskGraphError } => {
  const verdict = canDelegate(graph, parentId)
  if (!verdict.ok) {
    return verdict
  }
  const parent = findNode(graph, parentId)!
  const node: TaskNode = {
    id: createId(graph),
    title,
    tools: tools?.slice(0, 5),
    status: 'pending',
    depth: (parent.depth + 1) as 1 | 2,
    parentId,
    retries: 0,
  }
  graph.nodes.push(node)
  return { ok: true, node }
}

/**
 * إعادة التخطيط الجزئي (عقدة فاشلة بعد استنفاد المحاولات): العقد المنجزة والنشطة
 * لا تُمس؛ كل عقد pending بعد الفاشلة تُستبدل بعقد revised جديدة (حد 5) —
 * خط الزمن يسجل المراجعة، والفاشلة تبقى في الأثر (شفافية كاملة).
 */
export const revise = (graph: TaskGraph, failedId: string, newTitles: readonly string[]):
  | { ok: true; revised: TaskNode[]; dropped: TaskNode[] }
  | { ok: false; error: TaskGraphError } => {
  const failed = findNode(graph, failedId)
  if (!failed) {
    return { ok: false, error: 'unknown_node' }
  }
  if (failed.status !== 'failed') {
    return { ok: false, error: 'bad_transition' }
  }
  const idx = graph.nodes.findIndex((n) => n.id === failedId)
  const tail = graph.nodes.slice(idx + 1)
  const dropped = tail.filter((n) => n.status === 'pending')
  if (dropped.length === 0 && newTitles.length === 0) {
    return { ok: false, error: 'no_pending' }
  }
  for (const node of dropped) {
    graph.nodes.splice(graph.nodes.indexOf(node), 1)
  }
  const revised: TaskNode[] = []
  for (const raw of newTitles.slice(0, MAX_REVISE_NODES)) {
    const title = String(raw).trim()
    if (!title) {
      continue
    }
    const node: TaskNode = {
      id: createId(graph),
      title,
      status: 'revised',
      depth: failed.depth,
      parentId: failed.parentId,
      retries: 0,
    }
    graph.nodes.push(node)
    revised.push(node)
  }
  return { ok: true, revised, dropped }
}

/** نسب العقدة (سلسلة الآباء حتى الجذر) — للتشخيص ومنع التفويض الدائري منطقيًا */
export const lineage = (graph: TaskGraph, id: string): TaskNode[] => {
  const chain: TaskNode[] = []
  let cur = findNode(graph, id)
  while (cur) {
    chain.unshift(cur)
    cur = cur.parentId ? findNode(graph, cur.parentId) : undefined
  }
  return chain
}
