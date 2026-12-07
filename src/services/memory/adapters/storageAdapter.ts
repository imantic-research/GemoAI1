/**
 * Memory Storage Adapters（v1.18.0 · تجريد تخزين الذاكرة فوقية）:
 * واجهة موحدة MemoryStorageAdapter بثلاثة تنفيذات — LocalStorageAdapter (المسار
 * القائم gemocode:memory-bank، متوافق بايت ببايت مع store.ts للترحيل العكسي)،
 * InMemoryAdapter (الاختبارات)، IdbMemoryAdapter (المسار الجديد فوق IndexedDB عبر
 * idb — يستورد ديناميكيًا لأن idb واجهة متصفح).
 *
 * عقد التوافق الصارم (المحمي 2 في البرومبت): الحاكمية القائمة (pinned / newer-wins /
 * decay / السقف) تبقى في store.ts حصرًا — المحولات لا تعرف شيئًا عنها؛ هي نقل أعمى
 * متسلسل للإدخالات بنفس تنسيق JSON القائم، والترحيل يقرأ القديم ويكتب الجديد دون فقد.
 */

export type StoredMemoryEntry = {
  id: string
  content: string
  category: string
  createdAt: number
  lastUsedAt: number
  useCount: number
  baseScore: number
  source: string
  expiresAt?: number
  layer?: string
  pinned?: boolean
  sessionId?: string
  // v1.18.0 حقول فوقية (اختيارية كلها — الإدخال القديم يبقى صالحًا)
  reason?: string
  embeddingRef?: string
  relationIds?: string[]
}

export type MemoryBankSnapshot = {
  /** صيغة البنك: 'v1.17-localstorage' | 'v1.18-idb' — للترحيل والتشخيص */
  format: string
  entries: StoredMemoryEntry[]
}

export type MemoryStorageAdapter = {
  readonly id: string
  load: () => Promise<MemoryBankSnapshot | null>
  save: (snapshot: MemoryBankSnapshot) => Promise<void>
}

/** مفتاح البنك القائم — ثابت التوافق مع store.ts (لا يغير أبدًا) */
export const LEGACY_BANK_KEY = 'gemocode:memory-bank'
/** مفتاح البنك الجديد فوق IndexedDB (قاعدة chat-demo القائمة، مخزن مخصص) */
export const IDB_BANK_STORE = 'memoryEntries'

const clone = (snapshot: MemoryBankSnapshot): MemoryBankSnapshot => ({
  format: snapshot.format,
  entries: snapshot.entries.map((e) => ({ ...e })),
})

/** تنفيذ الذاكرة (اختبارات) — نفس العقد بلا تخزين حقيقي */
export const createInMemoryAdapter = (): MemoryStorageAdapter => {
  let state: MemoryBankSnapshot | null = null
  return {
    id: 'memory',
    load: async () => (state ? clone(state) : null),
    save: async (snapshot) => {
      state = clone(snapshot)
    },
  }
}

/**
 * المحول المحلي القائم: يقرأ ويكتب 'gemocode:memory-bank' بنفس صيغة store.ts
 * (مصفوفة إدخالات JSON). المسار التراجعي الكامل — صفر تغيير في الشكل.
 */
export const createLocalStorageAdapter = (storage: Pick<Storage, 'getItem' | 'setItem'> = globalThis.localStorage): MemoryStorageAdapter => ({
  id: 'localstorage-legacy',
  load: async () => {
    try {
      const raw = storage.getItem(LEGACY_BANK_KEY)
      if (!raw) {
        return null
      }
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) {
        return null
      }
      return { format: 'v1.17-localstorage', entries: parsed as StoredMemoryEntry[] }
    } catch {
      return null
    }
  },
  save: async (snapshot) => {
    // صيغة متطابقة مع write() القائم: مصفوفة JSON فقط
    storage.setItem(LEGACY_BANK_KEY, JSON.stringify(snapshot.entries))
  },
})

/** نوع المحرك المطلوب من idb — حقن للاختبارات (تجنب استيراد المتصفح في Node) */
export type IdbLike = {
  get: (store: string, key: string) => Promise<unknown>
  put: (store: string, value: unknown, key?: string) => Promise<unknown>
}

/**
 * محول IndexedDB: مخزن memoryEntries داخل قاعدة chat-demo القائمة (ترقية مخطط
 * من الإصدار 11 إلى 12 تُدار في db.ts عند التوصيل) — هنا التعامل الخام مع المخزن.
 */
export const createIdbAdapter = (db: IdbLike): MemoryStorageAdapter => ({
  id: 'idb-v1.18',
  load: async () => {
    try {
      const raw = (await db.get(IDB_BANK_STORE, 'bank')) as string | undefined
      if (!raw) {
        return null
      }
      const parsed = JSON.parse(raw) as { format?: string; entries?: unknown }
      if (!Array.isArray(parsed.entries)) {
        return null
      }
      return { format: parsed.format ?? 'v1.18-idb', entries: parsed.entries as StoredMemoryEntry[] }
    } catch {
      return null
    }
  },
  save: async (snapshot) => {
    await db.put(IDB_BANK_STORE, JSON.stringify({ format: snapshot.format, entries: snapshot.entries }), 'bank')
  },
})

/**
 * دمج بنكين بالمعرّف فقط (v1.18.0 · نقل أعمى بلا حاكمية): يُستخدم عند الترطيب —
 * وصل بنك الأساس (IndexedDB) بينما كتبت المرآة المتزامنة إدخالات قبل اكتماله.
 * قاعدة الدمج المحايدة: التصادم بالمعرّف → الأحدث (lastUsedAt) فوزًا، الأساس يفوز
 * بالتساوي، والمثبت (pinned) يفوز دائمًا على غير المثبت من الطرفين. النتيجة
 * مرتبة بالأحدث استخدامًا. لا تعرف شيئًا عن السقف أو التلاشي — حاكمية store.ts.
 */
export const mergeBankEntries = <T extends { id: string; lastUsedAt?: number; pinned?: boolean }>(
  primary: readonly T[],
  shadow: readonly T[]
): T[] => {
  const byId = new Map<string, T>()
  for (const entry of shadow) {
    byId.set(entry.id, entry)
  }
  for (const entry of primary) {
    const existing = byId.get(entry.id)
    if (!existing) {
      byId.set(entry.id, entry)
      continue
    }
    const primaryWins =
      entry.pinned && !existing.pinned
        ? true
        : existing.pinned && !entry.pinned
          ? false
          : (entry.lastUsedAt ?? 0) >= (existing.lastUsedAt ?? 0)
    if (primaryWins) {
      byId.set(entry.id, entry)
    }
  }
  return [...byId.values()].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)) as T[]
}

/**
 * الترحيل الآلي: يقرأ المصدر، وإن وُجد بنك قديم ينقله للمقصد ثم يكتب المصدر أيضًا
 * (المصدر يبقى مقروءًا للتراجع). يعيد عدد الإدخالات المنقولة — 0 يعني لا شيء للنقل.
 */
export const migrateBank = async (
  from: MemoryStorageAdapter,
  to: MemoryStorageAdapter
): Promise<{ moved: number; format: string }> => {
  const legacy = await from.load()
  if (!legacy || legacy.entries.length === 0) {
    const existing = await to.load()
    return { moved: 0, format: existing?.format ?? 'empty' }
  }
  await to.save({ format: to.id === 'idb-v1.18' ? 'v1.18-idb' : legacy.format, entries: legacy.entries })
  return { moved: legacy.entries.length, format: to.id === 'idb-v1.18' ? 'v1.18-idb' : legacy.format }
}
