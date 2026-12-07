import { create } from 'zustand'
import { createId } from '../../utils/id.js'

/**
 * Persistent Memory Bank（v9.7.1 Real Memory System · Mem0 模式）：
 * 结构化长期记忆 —— 双层提取（启发式快速层 + 模型提取层 extract.ts）、
 * 去重合并、语义式检索（词 + trigram 哈希向量 + IDF + 余弦融合评分）、按需注入。
 *
 * 诚实边界：记忆通过持久化上下文 + 应用层指令适配后续行为，
 * 不改变、也不「训练」底层模型的权重。
 *
 * 存储：localStorage 'gemocode:memory-bank'。
 */

export type MemoryCategory =
  | 'preference' // 用户偏好
  | 'project' // 项目上下文
  | 'decision' // 技术决策
  | 'workflow' // 工作流习惯
  | 'instruction' // 重要指令
  | 'summary' // 会话摘要

/**
 * v1.16.0 四层记忆（Super Memory Intelligence · 认知记忆分类法）：
 * - working   会话内工作记忆（当前任务状态，24h TTL，跨会话不注入）；
 * - episodic  情景记忆（会话 / 任务摘要 —— category 'summary'）；
 * - semantic  语义记忆（关于用户与项目的持久事实 —— 'project' / 'decision'）；
 * - procedural 程序记忆（怎么与这位用户协作 —— 'preference' / 'instruction' / 'workflow'）。
 * 层由 category 推导（旧条目迁移时补齐），检索时 pinned 锚（用户固化的恒真事实，
 * 如身份）越过相关性地板排在最前。
 */
export type MemoryLayer = 'working' | 'episodic' | 'semantic' | 'procedural'

// v1.18.0 الذكاء الفائق: الطبقات السبع — التوسع الإضافي فوق الرباعي القائمة دون
// تعديل التصنيف القائم (CATEGORY_LAYER واختباراته لا تُلمس): 'project' (معرفة
// المشاريع)، 'relational' (علاقات الرسم المعرفي)، 'skill' (مهارات مكتسبة).
// طبقات v1.18 تُسند عبر override صريح في الإدخال (entry.layer) أو resolveLayer.
export type MemoryLayerV18 =
  | MemoryLayer
  | 'project'
  | 'relational'
  | 'skill'

export const MEMORY_LAYERS_V18: readonly MemoryLayerV18[] = [
  'working',
  'episodic',
  'semantic',
  'procedural',
  'project',
  'relational',
  'skill',
]

const CATEGORY_LAYER: Record<MemoryCategory, MemoryLayer> = {
  preference: 'procedural',
  instruction: 'procedural',
  workflow: 'procedural',
  project: 'semantic',
  decision: 'semantic',
  summary: 'episodic',
}

export const memoryLayerOf = (category: MemoryCategory): MemoryLayer => CATEGORY_LAYER[category]

/** v1.18.0: طبقة إدخال فعلية — override الإدخال يفوز، وإلا التصنيف القائم كما هو */
export const resolveLayer = (entry: { category: MemoryCategory; layer?: MemoryLayerV18 }): MemoryLayerV18 =>
  entry.layer ?? CATEGORY_LAYER[entry.category]

export type MemoryEntry = {
  id: string
  content: string
  category: MemoryCategory
  createdAt: number
  lastUsedAt: number
  useCount: number
  /** 相关性基础分（0–1）：来源可信度（用户明确说 > 自动提取） */
  baseScore: number
  source: 'user' | 'auto'
  /** 过期时间戳（毫秒）；undefined = 永久 */
  expiresAt?: number
  /** v1.16.0 四层归属（迁移时从 category 推导；working 条目同时带 sessionId） */
  layer?: MemoryLayer
  /** v1.16.0 用户固化的恒真事实（如身份）：免衰减、免容量淘汰、检索永远置顶 */
  pinned?: boolean
  /** v1.16.0 working 层条目所属会话（24h TTL 后自然过期，不跨会话注入） */
  sessionId?: string
  // ---------- v1.18.0 الذكاء الفائق: حقول فوقية (اختيارية كلها — الإدخال القديم صالح كما هو) ----------
  /** سبب/مصدر القرار: الجملة المختصرة التي أنتجت الحقيقة (تذكر الأسباب لا القرارات فقط) */
  reason?: string
  /** مرجع متجه في مخزن memoryVectors (كاش embeddings — استرجاع دلالي حقيقي عند توفره) */
  embeddingRef?: string
  /** وصلات الرسم المعرفي (kgNodes ids) — العلاقات بين المعلومات */
  relationIds?: string[]
  /** v1.18.0: ط layer v1.18 (project/relational/skill) عبر override صريح */
  layerV18?: MemoryLayerV18
  /** v1.18.0: سلسلة supersedes — الوسم بالمعوَّض بدل الحذف (كشف التناقض) */
  supersededBy?: string
}

type MemoryState = {
  entries: MemoryEntry[]
}

const KEY = 'gemocode:memory-bank'
const MAX_ENTRIES = 200
const MAX_PER_CATEGORY = 60
const MAX_CONTENT_CHARS = 600
// v1.1.0 修复：合法类别集合显式化 —— read() 此前只校验 content/过期，损坏或旧版
// 记录的未知 category 原样入库：memoryStats 的 byCategory[entry.category] 落到
// undefined 键上（NaN 统计）并顺着 scoreEntry 污染排序。归一成 'summary'（最通用）。
const VALID_CATEGORIES: ReadonlySet<MemoryCategory> = new Set([
  'preference',
  'project',
  'decision',
  'workflow',
  'instruction',
  'summary',
])

/** v1.16.0 衰减：非 pinned 且低可信（baseScore ≤ 0.6）的条目 120 天未使用 → 清退 */
const DECAY_AFTER_DAYS = 120
const DECAY_MAX_BASE_SCORE = 0.6
/** working 层 TTL：24 小时（会话内的工作记忆，跨会话无意义） */
const WORKING_TTL_MS = 24 * 3600 * 1000
/** 检索置顶的 pinned 锚上限（身份等恒真事实，全量注入会挤占预算） */
const MAX_PINNED_IN_PROMPT = 6

/** 治理（gc）：过期 + 衰减清退，pinned 永不清退。每次持久化前跑一遍。 */
const gcEntries = (entries: MemoryEntry[]): MemoryEntry[] => {
  const now = Date.now()
  return entries.filter((entry) => {
    if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
      return false
    }
    if (entry.pinned) {
      return true
    }
    const staleDays = (now - entry.lastUsedAt) / (24 * 3600 * 1000)
    if (staleDays > DECAY_AFTER_DAYS && entry.baseScore <= DECAY_MAX_BASE_SCORE) {
      return false
    }
    return true
  })
}

const read = (): MemoryEntry[] => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) {
      return []
    }
    const saved = JSON.parse(raw) as MemoryEntry[]
    const now = Date.now()
    if (!Array.isArray(saved)) {
      return []
    }
    // v1.16.0 迁移：旧条目无 layer 字段 → 由 category 推导补齐（四层分类法）。
    return saved
      .filter(
        (entry) =>
          entry !== null &&
          typeof entry === 'object' &&
          typeof entry.content === 'string' &&
          typeof entry.id === 'string' &&
          (entry.expiresAt === undefined || entry.expiresAt > now)
      )
      .map((entry) =>
        VALID_CATEGORIES.has(entry.category)
          ? entry
          : { ...entry, category: 'summary' as MemoryCategory }
      )
      .map((entry) => ({ ...entry, layer: entry.layer ?? CATEGORY_LAYER[entry.category] }))
  } catch {
    return []
  }
}

const write = (entries: MemoryEntry[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const useMemoryBank = create<MemoryState>(() => ({ entries: read() }))

const persist = (entries: MemoryEntry[]) => {
  // v1.16.0：每次写入前过治理（gc）—— 过期 / 衰减条目在此统一清退，pinned 豁免
  const next = gcEntries(entries)
  useMemoryBank.setState({ entries: next })
  write(next)
  writeThroughIdb(next)
}

// ---------- v1.18.0 التخزين الأساسي = IdbAdapter ----------
// IndexedDB هو الأساس (createIdbAdapter فوق مخزن memoryEntries بقاعدة chat-demo
// القائمة، ترقية مخطط 11→12 تُدار في db.ts)، ومرآة localStorage المتزامنة تبقى
// بالصيغة القائمة حرفيًا كمسرع إقلاع ومسار تراجع كامل (المصدر يبقى مقروءًا).
// الحاكمية (pinned / newer-wins / decay / السقف) تبقى في هذا الملف حصرًا —
// المحولات نقل أعمى، والدمج عند الترطيب بالمعرّف فقط.

/** كتابة عبرية للأساس: كل persist يصل IndexedDB أيضًا (فشل صامت — لا يكسر المحادثة أبدًا) */
const writeThroughIdb = (entries: MemoryEntry[]) => {
  if (typeof indexedDB === 'undefined') {
    return // Node / الاختبارات: بلا متصفح، المرآة المتزامنة تكفي
  }
  void (async () => {
    try {
      const [{ createIdbAdapter }, { getMemoryIdb }] = await Promise.all([
        import('./adapters/storageAdapter.js'),
        import('../chat/db.js'),
      ])
      // نفس قصّ المرآة القائمة — النسختان متطابقتان بايت ببايت للتراجع
      await createIdbAdapter(await getMemoryIdb()).save({ format: 'v1.18-idb', entries: entries.slice(0, MAX_ENTRIES) })
    } catch {
      // صمت آمن — نفس فلسفة reportStorageError: التخزين لا يوقف الجولة أبدًا
    }
  })()
}

/** الترطيب عند الإقلاع: الأساس أولاً (مع دمج أي كتابات محلية أسبقت وصوله)، وإلا هجرة البنك القديم إليه */
const hydrateBankFromIdb = async (): Promise<void> => {
  if (typeof indexedDB === 'undefined') {
    return
  }
  try {
    const [{ createIdbAdapter, createLocalStorageAdapter, migrateBank, mergeBankEntries }, { getMemoryIdb }] =
      await Promise.all([import('./adapters/storageAdapter.js'), import('../chat/db.js')])
    const idbAdapter = createIdbAdapter(await getMemoryIdb())
    const bank = await idbAdapter.load()
    if (bank && bank.entries.length > 0) {
      // الأساس له بنك: ادمج بالمعرّف مع ما كُتب محليًا قبل اكتمال الترطيب، ثم أرسّخ الدمج.
      // الصب يعيد العقد الحقيقي: بنك idb كتبه write() من MemoryEntry[] حرفيًا —
      // المحول يراها بالنسخة العريضة (StoredMemoryEntry) فقط.
      const merged = mergeBankEntries(
        bank.entries as MemoryEntry[],
        useMemoryBank.getState().entries
      )
      useMemoryBank.setState({ entries: merged })
      await idbAdapter.save({ format: 'v1.18-idb', entries: merged.slice(0, MAX_ENTRIES) })
    } else {
      // أساس فارغ: انقل البنك القديم إليه (المصدر يبقى سليمًا للتراجع) واعتمده
      const { moved } = await migrateBank(createLocalStorageAdapter(), idbAdapter)
      if (moved > 0) {
        const migrated = await idbAdapter.load()
        if (migrated) {
          useMemoryBank.setState({
            entries: mergeBankEntries(migrated.entries as MemoryEntry[], useMemoryBank.getState().entries),
          })
        }
      }
    }
  } catch {
    // صمت آمن: فشل الترطيب لا يمنع الإقلاع — المرآة المتزامنة صالحة وحدها
  }
}

void hydrateBankFromIdb()

// ---------- 敏感信息防护 ----------

const SENSITIVE_PATTERNS: RegExp[] = [
  /sk-[a-zA-Z0-9]{16,}/i, // API key
  /(api[_-]?key|secret|password|token|bearer)\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
]

export const isSensitiveContent = (content: string): boolean =>
  SENSITIVE_PATTERNS.some((pattern) => pattern.test(content))

// ---------- 去重与合并 ----------

const normalize = (content: string): string =>
  content.toLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim()

/** 词级重合相似度（0–1，短侧归一）；超过 0.72 视为近似重复 */
export const similarity = (a: string, b: string): number => {
  const wordsA = new Set(normalize(a).split(' ').filter((word) => word.length > 2))
  const wordsB = new Set(normalize(b).split(' ').filter((word) => word.length > 2))
  if (wordsA.size === 0 || wordsB.size === 0) {
    return 0
  }
  let shared = 0
  for (const word of wordsA) {
    if (wordsB.has(word)) {
      shared += 1
    }
  }
  return shared / Math.min(wordsA.size, wordsB.size)
}

const findDuplicate = (entries: MemoryEntry[], content: string): MemoryEntry | null => {
  const target = normalize(content)
  for (const entry of entries) {
    if (normalize(entry.content) === target) {
      return entry
    }
    if (similarity(entry.content, content) >= 0.72) {
      return entry
    }
  }
  return null
}

// ---------- 写入 API ----------

export type AddMemoryResult =
  | 'added'
  | 'duplicate-refreshed'
  | 'merged'
  | 'conflict-replaced'
  | 'conflict-kept-pinned'
  | 'rejected-sensitive'
  | 'rejected-invalid'

/** v1.18.0：النتيجة التفصيلية — قرار الحاكمية + معرّف الإدخال الناتج + طبقته الحقيقية (للتوصيل الحي على ناقل الإدراك) */
export type AddMemoryDetailed = {
  status: AddMemoryResult
  id: string | null
  layer: MemoryLayerV18 | null
}

export const addMemoryDetailed = (
  content: string,
  category: MemoryCategory,
  options?: {
    source?: 'user' | 'auto'
    baseScore?: number
    expiresAt?: number
    pinned?: boolean
    sessionId?: string
  }
): AddMemoryDetailed => {
  const text = content.trim()
  if (text.length < 8 || text.length > MAX_CONTENT_CHARS) {
    return { status: 'rejected-invalid', id: null, layer: null }
  }
  if (isSensitiveContent(text)) {
    return { status: 'rejected-sensitive', id: null, layer: null }
  }
  const entries = [...useMemoryBank.getState().entries]
  const duplicate = findDuplicate(entries, text)
  if (duplicate) {
    // v1.16.0：pinned 条目是用户固化的恒真事实 —— 合并与冲突两条路径都不得改写
    // 其内容（只刷新使用时间），一律返回 conflict-kept-pinned。
    if (duplicate.pinned) {
      const touched = entries.map((entry) =>
        entry.id === duplicate.id ? { ...entry, lastUsedAt: Date.now() } : entry
      )
      persist(touched)
      return { status: 'conflict-kept-pinned', id: duplicate.id, layer: resolveLayer(duplicate) }
    }
    const overlap = similarity(duplicate.content, text)
    // v1.16.0 冲突治理（新胜旧）：高重叠（≥0.85）且内容实质不同 = 事实被更新 ——
    // 以新内容替换（pinned 已在上面拦下）。
    if (overlap >= 0.85 && normalize(duplicate.content) !== normalize(text)) {
      const replaced = entries.map((entry) =>
        entry.id === duplicate.id
          ? {
              ...entry,
              content: text,
              category,
              lastUsedAt: Date.now(),
              useCount: entry.useCount + 1,
            }
          : entry
      )
      persist(replaced)
      return { status: 'conflict-replaced', id: duplicate.id, layer: resolveLayer(duplicate) }
    }
    // 近似重复：合并 —— 保新内容（更长的），保留使用计数
    const merged = entries.map((entry) =>
      entry.id === duplicate.id
        ? {
            ...entry,
            content: text.length > entry.content.length ? text : entry.content,
            category,
            createdAt: Math.min(entry.createdAt, Date.now()),
            lastUsedAt: Date.now(),
            useCount: entry.useCount + 1,
          }
        : entry
    )
    persist(merged)
    return {
      status: text === duplicate.content ? 'duplicate-refreshed' : 'merged',
      id: duplicate.id,
      layer: resolveLayer(duplicate),
    }
  }
  const now = Date.now()
  const isWorking = options?.sessionId !== undefined
  const entry: MemoryEntry = {
    id: `mem_${createId()}`,
    content: text,
    category,
    createdAt: now,
    lastUsedAt: now,
    useCount: 0,
    baseScore: options?.baseScore ?? (options?.source === 'user' ? 0.9 : 0.6),
    source: options?.source ?? 'user',
    expiresAt: isWorking ? now + WORKING_TTL_MS : options?.expiresAt,
    layer: isWorking ? 'working' : CATEGORY_LAYER[category],
    pinned: options?.pinned ?? false,
    ...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
  }
  let next = [entry, ...entries]
  if (next.length > MAX_ENTRIES) {
    // v1.16.0：容量淘汰不碰 pinned（免淘汰锚）—— 候选里全部是 pinned 时跳过淘汰
    const evictable = next.filter((item) => !item.pinned)
    if (evictable.length > 0 && next.length - evictable.length < MAX_ENTRIES) {
      const keepIds = new Set(
        [...evictable].sort((a, b) => scoreEntry(b) - scoreEntry(a)).slice(0, MAX_ENTRIES - (next.length - evictable.length)).map((item) => item.id)
      )
      next = next.filter((item) => item.pinned || keepIds.has(item.id))
    }
  }
  const categoryCount = next.filter((item) => item.category === category).length
  if (categoryCount > MAX_PER_CATEGORY) {
    const oldest = next
      .filter((item) => item.category === category && !item.pinned)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0]
    if (oldest) {
      next = next.filter((item) => item.id !== oldest.id)
    }
  }
  persist(next)
  return { status: 'added', id: entry.id, layer: resolveLayer(entry) }
}

/** العقد القائم يبقى كما هو حرفيًا — كل المستدعين القدامى بلا أي تغيير سلوك */
export const addMemory = (
  content: string,
  category: MemoryCategory,
  options?: {
    source?: 'user' | 'auto'
    baseScore?: number
    expiresAt?: number
    pinned?: boolean
    sessionId?: string
  }
): AddMemoryResult => addMemoryDetailed(content, category, options).status

export const removeMemory = (id: string) => {
  persist(useMemoryBank.getState().entries.filter((entry) => entry.id !== id))
}

/** v1.16.0 固化 / 解除固化：pinned 事实免衰减、免淘汰、检索永远置顶（Memory Studio 唯一入口） */
export const setMemoryPinned = (id: string, pinned: boolean) => {
  persist(
    useMemoryBank.getState().entries.map((entry) =>
      entry.id === id ? { ...entry, pinned, layer: pinned && !entry.layer ? CATEGORY_LAYER[entry.category] : entry.layer } : entry
    )
  )
}

// v1.1.1 死代码删除：updateMemory —— 零调用方（没有任何编辑 UI 接它；
// 记忆的“编辑”体验 = 遗忘旧条 + 添加新条，上限校验在 addMemory 内统一）。

export const clearAllMemory = () => {
  persist([])
}

// ---------- 检索 ----------

const scoreEntry = (entry: MemoryEntry): number => entry.baseScore + Math.min(0.3, entry.useCount * 0.05)

const STOPWORDS = new Set([
  'the', 'and', 'for', 'you', 'your', 'with', 'this', 'that', 'from', 'have', 'was', 'are', 'use',
  '请', '的', '了', '是', '在', '我', '你', '和', '用', '这', '有', '不', '要',
])

// ---------- v9.7.1 语义式检索（Semantic-lite · 零依赖向量层，Mem0 模式） ----------
// 词语 token + 字符 trigram 双通道哈希进固定维度稀疏向量（256 维），
// IDF 加权 + L2 归一后余弦相似度 —— 不依赖外部嵌入服务；阿拉伯语 / 中文
// 通过词内 trigram 通道跨词形命中。与关键词重合、质量分、新近度融合评分。

// v1.17.0：特征维度 256 → 1024 —— 小维度下少量 token 的哈希碰撞会让无关查询
// 偶然越过 0.05 相关性地板（FNV-1a mod 256 的 5×4 槽位对碰撞概率 ~8%）。
// 1024 维把碰撞压到 ~0.5%，误召回消失；每次查询重算向量的成本仍在亚毫秒级。
const FEATURE_DIMS = 1024
const hashToken = (token: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % FEATURE_DIMS
}

/** 文本 → 稀疏特征（词 + 词内 trigram），权重待 IDF 加权 */
/**
 * v1.18.4 (PHASE E · Memory Retrieval Quality): قصّ سلف Latinate خفيف
 * (light suffix stemmer) — deploy/deployment/deploying و theme/themes تتطابق.
 * كان القناة المعجمية word-exact للاتينية: 'deploy' لا يرى 'deployment' →
 * استرجاع العلاقات المرادفة يفشل بينما كلمة عامة ('now') تصل عبر قناة الكلمات.
 */
const STEM_SUFFIXES = ['ments', 'ment', 'ments', 'ing', 'edly', 'ies', 'ers', 'er', 'es', 's']
const stemLatin = (word: string): string => {
  if (word.length < 5) {
    return word
  }
  for (const suffix of STEM_SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return word.slice(0, word.length - suffix.length)
    }
  }
  return word
}

const featureTokens = (text: string): Map<string, number> => {
  const tokens = new Map<string, number>()
  const bump = (token: string, weight: number) => {
    tokens.set(token, (tokens.get(token) ?? 0) + weight)
  }
  const normalized = normalize(text)
  for (const word of normalized.split(' ')) {
    if (word.length > 2 && !STOPWORDS.has(word)) {
      bump(`w:${word}`, 1)
      // v1.18.4: جذر الكلمة اللاتيني كرسم توكِن إضافي (وزن أخف — لا يهزم المطابقة الحرفية)
      const stem = stemLatin(word)
      if (stem !== word) {
        bump(`w:${stem}`, 0.6)
      }
      // 阿拉伯语 / 中文的形态变化：词内 trigram 兜底通道
      if (word.length >= 5 && /[\u0600-\u06FF\u4e00-\u9fa5]/.test(word)) {
        for (let i = 0; i + 3 <= word.length; i += 1) {
          bump(`t:${word.slice(i, i + 3)}`, 0.35)
        }
      }
    }
  }
  return tokens
}

/** 稀疏特征 → 256 维稠密向量（IDF 加权 + L2 归一） */
const toVector = (tokens: Map<string, number>, idf: Map<string, number>): Float32Array => {
  const vector = new Float32Array(FEATURE_DIMS)
  let norm = 0
  for (const [token, weight] of tokens) {
    const w = weight * (idf.get(token) ?? 1)
    const slot = hashToken(token)
    vector[slot] += w
    norm += w * w
  }
  if (norm > 0) {
    const inv = 1 / Math.sqrt(norm)
    for (let i = 0; i < FEATURE_DIMS; i += 1) {
      vector[i] *= inv
    }
  }
  return vector
}

const cosine = (a: Float32Array, b: Float32Array): number => {
  let dot = 0
  for (let i = 0; i < FEATURE_DIMS; i += 1) {
    dot += a[i] * b[i]
  }
  return dot // 两向量均已 L2 归一，点积即余弦
}

/** IDF 表：跨全库构建（≤200 条，查询时代价可忽略） */
const buildIdf = (entries: MemoryEntry[]): Map<string, number> => {
  const docFreq = new Map<string, number>()
  for (const entry of entries) {
    const seen = new Set(featureTokens(entry.content).keys())
    for (const token of seen) {
      docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
    }
  }
  const idf = new Map<string, number>()
  const total = Math.max(1, entries.length)
  for (const [token, freq] of docFreq) {
    idf.set(token, Math.log(1 + total / (1 + freq)))
  }
  return idf
}

/** 语义检索：余弦 + 关键词重合 + 质量 + 新近度融合，取 top N（默认 8，绝不全量注入）。
 *  v9.7.1 相关性地板：只看「语义 + 关键词」信号 ≥0.05 的条目 —— 无关查询返回空，
 *  质量/新近度只参与排序，不参与门槛（不被托底凑数）。
 *  v1.16.0：pinned 锚（用户固化的恒真事实，如身份）越过相关性地板、永远置顶 ——
 *  身份锚必须在场；融合分 = 相关性(0.42+0.24) × 质量(0.19) × 新近度(0.15) 的加性映射。 */
export const retrieveRelevantMemories = (
  contextText: string,
  limit = 8,
  options?: { sessionId?: string }
): MemoryEntry[] => {
  const entries = useMemoryBank.getState().entries.filter(
    (entry) => entry.expiresAt === undefined || entry.expiresAt > Date.now()
  )
  // v1.18.4 (PHASE E · Cross-Session Isolation): طبقة working (ذكريات مهام
  // بسيطة لها sessionId) لا تعبر الجلسات — استرجاع الجلسة الأخرى يستثنيها؛
  // بلا sessionId (سياق عام) تُستثنى working أيضًا (لا تسريب عكسًا).
  const scoped = entries.filter(
    (entry) => entry.layer !== 'working' || (options?.sessionId !== undefined && entry.sessionId === options.sessionId)
  )
  if (scoped.length === 0) {
    return []
  }
  const idf = buildIdf(scoped)
  const queryVector = toVector(featureTokens(contextText), idf)
  const contextWords = new Set(
    normalize(contextText)
      .split(' ')
      .filter((word) => word.length > 2 && !STOPWORDS.has(word))
      .flatMap((word) => {
        // v1.18.4: قصّ السلف نفسه في قناة الكلمات — 'deploy' يطابق 'deployment'
        const stem = stemLatin(word)
        return stem !== word ? [word, stem] : [word]
      })
  )
  const now = Date.now()
  const scored = scoped.map((entry) => {
    const entryVector = toVector(featureTokens(entry.content), idf)
    const semantic = cosine(queryVector, entryVector)
    const words = normalize(entry.content).split(' ').filter((word) => word.length > 2)
    let overlap = 0
    for (const word of words) {
      if (contextWords.has(word) || contextWords.has(stemLatin(word))) {
        overlap += 1
      }
    }
    const keywordScore =
      contextWords.size > 0 ? overlap / Math.max(1, Math.min(words.length, 10)) : 0
    const recency = Math.max(0, 1 - (now - entry.lastUsedAt) / (90 * 24 * 3600 * 1000))
    // 融合：语义 0.42 + 关键词 0.24 + 质量 0.19 + 新近度 0.15
    const raw = semantic * 0.42 + keywordScore * 0.24 + scoreEntry(entry) * 0.19 + recency * 0.15
    // 相关性信号（语义 + 关键词通道）—— 地板只看它，不被质量/新近度「托底」。
    // v1.17.0：单一词槽哈希碰撞会产生 ~0.15 的假语义分 —— 无关键词通道确认时
    // 要求更强的语义分（≥0.2，真实的同词/词干命中都远高于此），碰撞误召回清零。
    const relevanceSignal = semantic * 0.42 + keywordScore * 0.24
    const confirmed = keywordScore > 0 || semantic >= 0.2
    return { entry, raw, relevanceSignal: confirmed ? relevanceSignal : 0 }
  })
  const pinned = scored
    .filter(({ entry }) => entry.pinned)
    .sort((a, b) => b.raw - a.raw)
    .slice(0, MAX_PINNED_IN_PROMPT)
  const floorPassed = scored
    .filter(({ relevanceSignal, entry }) => !entry.pinned && relevanceSignal >= 0.05)
    .sort((a, b) => b.raw - a.raw)
  const combined = [...pinned, ...floorPassed].slice(0, limit).map(({ entry }) => entry)
  if (combined.length > 0) {
    return combined
  }
  // v1.16.0 身份问题兜底：「من أنا / who am I / what is my name」这类短查询的
  // token 信号极弱（「من」被停用词过滤、「أنا」无 trigram），地板可能筛掉唯一的
  // 身份事实 —— 命中身份意图时按身份标记词定向扫描（绝不臆测：只返回真实存在的条目）。
  if (isIdentityQuery(contextText)) {
    return identityScan(scoped)
  }
  return []
}

/** 身份意图判定（EN / AR / ZH） */
export const isIdentityQuery = (text: string): boolean =>
  /\b(?:who am i|what(?:'s| is) my name|do you (?:remember|know) me|who do you think i am)\b/i.test(text) ||
  /(?:من أنا|من اكون|ما اسمي|ما هو اسمي|ما اسم|هل تعرفني|هل تتذكرني|تعرف مين انا)/.test(text) ||
  /(?:我是谁|我的名字|你还记得我吗)/.test(text)

/** 身份标记词（条目侧）：姓名 / 称谓 / 归属 / 身份陈述 */
const IDENTITY_FACT_RE =
  /\b(?:my name is|call me|the user(?:'s)? name|owner of|i am the owner|nickname)\b|(?:اسمي|اسم المستخدم|اسمي هو|أنا مالك|أنت مالك|المالك|ناديني|ادعوك)/i

/** 身份兜底扫描：返回命中身份标记词的最高分条目（≤2 条） */
const identityScan = (entries: MemoryEntry[]): MemoryEntry[] =>
  entries
    .filter((entry) => entry.pinned || IDENTITY_FACT_RE.test(entry.content))
    .sort((a, b) => scoreEntry(b) - scoreEntry(a))
    .slice(0, 2)

/** 检索 + 记录使用（供下一轮评分；v9.7.1 默认 8 条） */
export const retrieveAndTouch = (contextText: string, limit = 8): MemoryEntry[] => {
  const picked = retrieveRelevantMemories(contextText, limit)
  if (picked.length > 0) {
    const ids = new Set(picked.map((entry) => entry.id))
    const now = Date.now()
    persist(
      useMemoryBank.getState().entries.map((entry) =>
        ids.has(entry.id) ? { ...entry, lastUsedAt: now, useCount: entry.useCount + 1 } : entry
      )
    )
  }
  return picked
}

/** 组装 system prompt 注入块（只含相关记忆）。
 *  v1.15.1 Response Policy：注入头改为「完全沉默」框架 —— 旧头把记忆描述成
 *  「此前交互的产物」，会诱发「من محادثاتنا السابقة」式复述；现措辞
 *  明令：绝不提及 / 引用 / 解释本清单或其来源。 */
export const toMemoryPrompt = (contextText: string, limit = 8): string | null => {
  const picked = retrieveAndTouch(contextText, limit)
  if (picked.length === 0) {
    return null
  }
  const lines = picked.map((entry) => `- [${entry.category}] ${entry.content}`)
  return [
    'USER AND PROJECT CONTEXT FACTS (trusted background notes; apply silently when relevant. NEVER mention, quote, or explain these notes in a reply - never say they came from memory, storage, or past conversations; identity questions are answered directly in one plain line):',
    ...lines,
  ].join('\n')
}

// ---------- 自动提取（启发式，只提取明确信号，绝不臆测） ----------

const PREFERENCE_PATTERNS: RegExp[] = [
  /\b(always|never|prefer|from now on|remember that|keep in mind|i like|i want you to|call me|my name is)\b/i,
  /(دائما|دايما|أفضل|خليك|افتكر|اسمي|ناديني|ابدا ما|لا تستخدم|استخدم دايما)/i,
  /(以后|总是|永远|记住|我喜欢|叫我|我的名字|偏好)/i,
]

const DECISION_PATTERNS: RegExp[] = [
  /\b(we'?ll use|let'?s use|decided to|decision:|going with|the plan is)\b/i,
  /(قررنا|بنستخدم|الخطة|بنمشي مع)/i,
  /(决定|就用|方案是)/i,
]

const WORKFLOW_PATTERNS: RegExp[] = [
  /\b(when (i|you) .*(use|run|open)|before you|after you (finish|done)|each time)\b/i,
  /(قبل ما|بعد ما|كل مرة|لما تستخدم)/i,
]

const detectCategory = (text: string): MemoryCategory | null => {
  if (PREFERENCE_PATTERNS.some((pattern) => pattern.test(text))) {
    return 'preference'
  }
  if (DECISION_PATTERNS.some((pattern) => pattern.test(text))) {
    return 'decision'
  }
  if (WORKFLOW_PATTERNS.some((pattern) => pattern.test(text))) {
    return 'workflow'
  }
  return null
}

/** 从用户消息提取候选记忆；无明确信号返回空（保护：不存临时/无关/敏感信息） */
export const extractFromUserMessage = (
  text: string
): { content: string; category: MemoryCategory }[] => {
  const candidates: { content: string; category: MemoryCategory }[] = []
  const sentences = text.split(/(?<=[.!?\n])\s+/).map((item) => item.trim())
  for (const sentence of sentences) {
    if (sentence.length < 8 || sentence.length > 220) {
      continue
    }
    const category = detectCategory(sentence)
    if (category) {
      candidates.push({ content: sentence, category })
    }
  }
  return candidates.slice(0, 3)
}

/** 从助手回复提取「决策 / 总结」类记忆（只取标题级信息） */
export const extractFromAssistantReply = (
  markdown: string
): { content: string; category: MemoryCategory }[] => {
  const candidates: { content: string; category: MemoryCategory }[] = []
  const headings = markdown.match(/^#{1,3}\s+.+$/gm) ?? []
  for (const heading of headings) {
    const text = heading.replace(/^#{1,3}\s+/, '').trim()
    if (text.length >= 8 && text.length <= 140) {
      candidates.push({ content: text, category: 'decision' })
    }
    if (candidates.length >= 2) {
      break
    }
  }
  return candidates
}

// v1.1.1 死代码删除：memoryStats —— 零调用方；存储状态已由 Memory Studio 订阅
// useMemoryBank 实时计算（条目 / 自学条数 / 体积），不再需要一次性快照函数。
