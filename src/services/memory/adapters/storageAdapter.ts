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
  reason?: string
  embeddingRef?: string
  relationIds?: string[]
}

export type MemoryBankSnapshot = {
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
    storage.setItem(LEGACY_BANK_KEY, JSON.stringify(snapshot.entries))
  },
})

/** نوع المحرك المطلوب من idb — حقن للاختبارات (تجنب استيراد المتصفح في Node) */
export type IdbLike = {
  get: (store: string, key: string) => Promise<unknown>
  put: (store: string, value: unknown, key?: string) => Promise<unknown>
}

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
