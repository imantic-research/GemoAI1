/**
 * Knowledge Graph（v1.18.0 · الرسم المعرفي — طبقة الذاكرة فوقية）:
 * عقد كيانات وحواف موسومة تُبنى تدريجيًا من الذكريات (قرارات / مشاريع / تفضيلات)،
 * واسترجاع علاقات يغذي السياق بعد المراسي — العلاقات بين المعلومات وليس المعلومات فقط.
 *
 * استخراج الكيانات حتمي خفيف (لا استدعاء نموذج هنا): علامات صريحة (قرار:، مشروع،
 * يفضل، يستخدم) + كيانات مقتبسة أو مركبة — نفس فلسفة extract.ts القائمة (0–3 حقائق).
 * صفر اعتماديات — Node مباشرة.
 */

export type KgNodeKind = 'entity' | 'project' | 'decision' | 'tech' | 'person' | 'preference'

export type KgNode = {
  id: string
  label: string
  kind: KgNodeKind
  /** ذكريات داعمة (معرفات الإدخالات التي أسست هذا العقد) */
  sources: string[]
  updatedAt: number
}

export type KgEdgeKind = 'related' | 'depends' | 'supersedes' | 'contradicts'

export type KgEdge = {
  from: string
  to: string
  kind: KgEdgeKind
  weight: number
}

export type KgStore = {
  nodes: Map<string, KgNode>
  edges: KgEdge[]
}

export const createKgStore = (): KgStore => ({ nodes: new Map(), edges: [] })

/** إشارات نوع العقد من محتوى الذكرى (حتمي، ثلاثي اللغة بأشهر الأفعال) */
const KIND_SIGNALS: { re: RegExp; kind: KgNodeKind }[] = [
  { re: /(?:قرار|قررنا|نقرر|decision|decided|决定)/iu, kind: 'decision' },
  { re: /(?:مشروع|project|项目)/iu, kind: 'project' },
  { re: /(?:يفضل|تفضيل|prefers?|preference|喜欢)/iu, kind: 'preference' },
  { re: /(?:يستخدم|نستخدم|uses?| مكتبة|framework|使用)/iu, kind: 'tech' },
]

const kindOf = (text: string): KgNodeKind => {
  for (const s of KIND_SIGNALS) {
    if (s.re.test(text)) return s.kind
  }
  return 'entity'
}

/** استخراج مرشحي كيانات من نص ذكرى: مقتبسات، ما بعد "قرار:"، أسماء مركبة قصيرة */
export const extractEntities = (text: string): string[] => {
  const out = new Set<string>()
  // مقتبسات «...» أو "..."
  for (const m of text.matchAll(/[«"]([^«»"]{2,40})[»"]/gu)) {
    out.add(m[1].trim())
  }
  // بعد علامة القرار: (قرار: X / decision: X)
  for (const m of text.matchAll(/(?:قرار|decision)\s*[:：]\s*([^.\n؛;]{2,60})/giu)) {
    out.add(m[1].trim())
  }
  // كيان تقني صريح: كلمة إنجليزية/رقمية مركبة (React18، PostgreSQL، Redis7…)
  for (const m of text.matchAll(/\b[A-Za-z][A-Za-z0-9._-]{2,20}\b/g)) {
    const token = m[0]
    if (/[A-Za-z]/.test(token) && !/^(the|and|for|with|from|this|that|uses?|prefers?|project|decision)$/i.test(token)) {
      out.add(token)
    }
  }
  return [...out].slice(0, 6)
}

/** إضافة ذكرى إلى الرسم: عقد جديدة/تحديث مصادر + حواف related بين كيانات نفس الذكرى */
export const addMemoryToGraph = (store: KgStore, entryId: string, content: string, at: number = Date.now()): void => {
  const entities = extractEntities(content)
  if (entities.length === 0) {
    return
  }
  const kind = kindOf(content)
  const nodeIds: string[] = []
  for (const label of entities) {
    const id = label.toLowerCase()
    const existing = store.nodes.get(id)
    if (existing) {
      if (!existing.sources.includes(entryId)) {
        existing.sources.push(entryId)
      }
      existing.updatedAt = at
    } else {
      store.nodes.set(id, { id, label, kind, sources: [entryId], updatedAt: at })
    }
    nodeIds.push(id)
  }
  for (let i = 0; i < nodeIds.length; i += 1) {
    for (let j = i + 1; j < nodeIds.length; j += 1) {
      const from = nodeIds[i]
      const to = nodeIds[j]
      const existing = store.edges.find((e) => e.from === from && e.to === to)
      if (existing) {
        existing.weight = Math.min(1, existing.weight + 0.2)
      } else {
        store.edges.push({ from, to, kind: 'related', weight: 0.4 })
      }
    }
  }
}

/** حافة صريحة (supersedes / contradicts / depends) من حاكمية الذاكرة أو المستخدم */
export const addEdge = (store: KgStore, from: string, to: string, kind: KgEdgeKind, weight = 0.8): void => {
  const f = from.toLowerCase()
  const t = to.toLowerCase()
  if (!store.nodes.has(f) || !store.nodes.has(t) || f === t) {
    return
  }
  const existing = store.edges.find((e) => e.from === f && e.to === t && e.kind === kind)
  if (existing) {
    existing.weight = Math.min(1, existing.weight + 0.1)
    return
  }
  store.edges.push({ from: f, to: t, kind, weight })
}

/** علاقات ذات صلة بنص استعلام: عقد تتقاطع مع رموز النص + حواف بوزن تنازلي */
export const relatedTo = (store: KgStore, text: string, limit = 6): { node: KgNode; edges: KgEdge[] }[] => {
  const tokens = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1))
  const hits: { node: KgNode; edges: KgEdge[]; score: number }[] = []
  for (const node of store.nodes.values()) {
    let score = 0
    for (const tok of node.id.split(/[^a-z0-9\u0600-\u06ff]+/)) {
      if (tokens.has(tok)) score += 1
    }
    if (score > 0) {
      hits.push({ node, edges: [], score })
    }
  }
  hits.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id))
  const top = hits.slice(0, limit)
  for (const hit of top) {
    hit.edges = store.edges
      .filter((e) => e.from === hit.node.id || e.to === hit.node.id)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 4)
  }
  return top.map(({ node, edges }) => ({ node, edges }))
}

/** إحصاء للعرض في Memory Studio v2 */
export const kgStats = (store: KgStore): { nodes: number; edges: number; byKind: Record<string, number> } => {
  const byKind: Record<string, number> = {}
  for (const node of store.nodes.values()) {
    byKind[node.kind] = (byKind[node.kind] ?? 0) + 1
  }
  return { nodes: store.nodes.size, edges: store.edges.length, byKind }
}
