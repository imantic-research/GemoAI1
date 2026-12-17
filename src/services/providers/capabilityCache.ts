export type CapabilityValue = 'supported' | 'unsupported' | 'unknown'

export interface CapabilityCacheEntry {
  value: CapabilityValue
  expiresAt: number
  updatedAt: number
}

export interface CapabilityCacheIdentity {
  providerId: string
  modelId: string
  endpoint: string
  capability: string
}

// Legacy entry shape used by older tests
export interface LegacyCapabilityEntry {
  key: string
  value: CapabilityValue
  createdAt: number
  schemaVersion: number
}

import { LEGACY_PROVIDER_KEYS, PROVIDER_KEYS } from './storageKeys.js'

export const CAPABILITY_CACHE_SCHEMA_VERSION = 2
const STORAGE_KEY = PROVIDER_KEYS.capabilityCache(CAPABILITY_CACHE_SCHEMA_VERSION)
const LEGACY_STORAGE_KEY = LEGACY_PROVIDER_KEYS.capabilityCache(CAPABILITY_CACHE_SCHEMA_VERSION)
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
const MIN_TTL_MS = 1
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000
const PERSIST_DEBOUNCE_MS = 100

const store = new Map<string, CapabilityCacheEntry>()
let persistTimer: ReturnType<typeof setTimeout> | null = null
let hydrated = false

function safeStorage(): Storage | null {
  try {
    const s = (globalThis as { localStorage?: Storage }).localStorage
    if (!s) return null
    const probe = '__gemo_cap_probe__'
    s.setItem(probe, '1')
    s.removeItem(probe)
    return s
  } catch {
    return null
  }
}

function normalizeTtl(ttlMs?: number): number {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs)) return DEFAULT_TTL_MS
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, ttlMs))
}

function isValidEntry(v: unknown): v is CapabilityCacheEntry {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  if (e.value !== 'supported' && e.value !== 'unsupported' && e.value !== 'unknown') return false
  if (typeof e.expiresAt !== 'number' || !Number.isFinite(e.expiresAt)) return false
  if (typeof e.updatedAt !== 'number' || !Number.isFinite(e.updatedAt)) return false
  return true
}

function isExpired(e: CapabilityCacheEntry, now = Date.now()): boolean {
  return e.expiresAt <= now
}

export function buildCapabilityKey(identity: CapabilityCacheIdentity): string {
  const providerId = String(identity.providerId ?? '').trim()
  const modelId = String(identity.modelId ?? '').trim()
  const endpoint = String(identity.endpoint ?? '').trim().toLowerCase()
  const capability = String(identity.capability ?? '').trim()
  return `${CAPABILITY_CACHE_SCHEMA_VERSION}|${providerId}|${modelId}|${endpoint}|${capability}`
}

// Legacy pure validator used by older tests
export function parseCapabilityEntry(raw: unknown): LegacyCapabilityEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.key !== 'string') return null
  if (r.value !== 'supported' && r.value !== 'unsupported' && r.value !== 'unknown') return null
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
  if (typeof r.schemaVersion !== 'number' || !Number.isFinite(r.schemaVersion)) return null
  return { key: r.key, value: r.value as CapabilityValue, createdAt: r.createdAt, schemaVersion: r.schemaVersion }
}

function persistNow(): void {
  const s = safeStorage()
  if (!s) return
  try {
    const entries: Record<string, CapabilityCacheEntry> = {}
    const now = Date.now()
    for (const [k, v] of store) {
      if (isExpired(v, now)) continue
      entries[k] = v
    }
    s.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: CAPABILITY_CACHE_SCHEMA_VERSION, entries }))
  } catch {
    // swallow
  }
}

function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistNow()
  }, PERSIST_DEBOUNCE_MS)
}

export function flushCapabilityCache(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  persistNow()
}

function hydrate(): void {
  if (hydrated) return
  hydrated = true
  const s = safeStorage()
  if (!s) return
  try {
    const raw = s.getItem(STORAGE_KEY) ?? s.getItem(LEGACY_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return
    const env = parsed as { schemaVersion?: unknown; entries?: unknown }
    if (env.schemaVersion !== CAPABILITY_CACHE_SCHEMA_VERSION) return
    const entries = env.entries
    if (!entries || typeof entries !== 'object') return
    const now = Date.now()
    for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
      if (!isValidEntry(v)) continue
      if (isExpired(v as CapabilityCacheEntry, now)) continue
      store.set(k, v as CapabilityCacheEntry)
    }
  } catch {
    // ignore
  }
}

hydrate()

type SetOptions = { now?: number; ttlMs?: number } | number

function resolveSetArgs(arg: SetOptions | undefined): { now: number; ttlMs: number } {
  if (typeof arg === 'number') {
    return { now: Date.now(), ttlMs: arg }
  }
  if (arg && typeof arg === 'object') {
    return { now: typeof arg.now === 'number' ? arg.now : Date.now(), ttlMs: arg.ttlMs ?? DEFAULT_TTL_MS }
  }
  return { now: Date.now(), ttlMs: DEFAULT_TTL_MS }
}

export function getCapability(key: string, now?: number): CapabilityValue | null {
  hydrate()
  const entry = store.get(key)
  if (!entry) return null
  const t = typeof now === 'number' ? now : Date.now()
  if (isExpired(entry, t)) {
    store.delete(key)
    schedulePersist()
    return null
  }
  return entry.value
}

export function setCapability(key: string, value: CapabilityValue, ttlOrOptions?: SetOptions): void {
  hydrate()
  const { now, ttlMs } = resolveSetArgs(ttlOrOptions)
  store.set(key, {
    value,
    expiresAt: now + normalizeTtl(ttlMs),
    updatedAt: now,
  })
  schedulePersist()
}

export function invalidateCapability(key: string): boolean {
  hydrate()
  const existed = store.delete(key)
  if (existed) schedulePersist()
  return existed
}

export function invalidateByPrefix(prefix: string): void {
  hydrate()
  let changed = false
  for (const k of Array.from(store.keys())) {
    if (k.startsWith(prefix)) {
      store.delete(k)
      changed = true
    }
  }
  if (changed) schedulePersist()
}

export function invalidateProvider(providerId: string): void {
  hydrate()
  const needle = `|${providerId}|`
  let changed = false
  for (const k of Array.from(store.keys())) {
    if (k.includes(needle)) {
      store.delete(k)
      changed = true
    }
  }
  if (changed) schedulePersist()
}

export function invalidateModel(providerId: string, modelId: string): void {
  hydrate()
  const needle = `|${providerId}|${modelId}|`
  let changed = false
  for (const k of Array.from(store.keys())) {
    if (k.includes(needle)) {
      store.delete(k)
      changed = true
    }
  }
  if (changed) schedulePersist()
}

export function clearCapabilityCache(): void {
  hydrate()
  store.clear()
  const s = safeStorage()
  try {
    s?.removeItem(STORAGE_KEY)
    s?.removeItem(LEGACY_STORAGE_KEY)
  } catch {
    // ignore
  }
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
}

export function getCacheSize(): number {
  hydrate()
  return store.size
}

export interface CapabilityResolverOptions {
  ttlMs?: number
  forceRefresh?: boolean
}

export function resolveCapability(
  identity: CapabilityCacheIdentity,
  resolver: () => CapabilityValue,
  options: CapabilityResolverOptions = {},
): CapabilityValue {
  hydrate()
  const key = buildCapabilityKey(identity)
  if (!options.forceRefresh) {
    const cached = getCapability(key)
    if (cached !== null) return cached
  }
  const value = resolver()
  setCapability(key, value, options.ttlMs)
  return value
}

export function getCapabilityCacheStorageInfo(): { key: string; schemaVersion: number } {
  return { key: STORAGE_KEY, schemaVersion: CAPABILITY_CACHE_SCHEMA_VERSION }
}

// Cross-tab synchronization: reload entries when another tab updates storage.
function reloadFromStorage(): void {
  const s = safeStorage()
  if (!s) return
  try {
    const raw = s.getItem(STORAGE_KEY) ?? s.getItem(LEGACY_STORAGE_KEY)
    store.clear()
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return
    const env = parsed as { schemaVersion?: unknown; entries?: unknown }
    if (env.schemaVersion !== CAPABILITY_CACHE_SCHEMA_VERSION) return
    const entries = env.entries
    if (!entries || typeof entries !== 'object') return
    const now = Date.now()
    for (const [k, v] of Object.entries(entries as Record<string, unknown>)) {
      if (!isValidEntry(v)) continue
      if (isExpired(v as CapabilityCacheEntry, now)) continue
      store.set(k, v as CapabilityCacheEntry)
    }
  } catch {
    // ignore
  }
}

try {
  const w = globalThis as { addEventListener?: (t: string, cb: (e: unknown) => void) => void }
  if (typeof w.addEventListener === 'function') {
    w.addEventListener('storage', (e: unknown) => {
      const ev = e as { key?: string | null }
      if (ev && (ev.key === STORAGE_KEY || ev.key === LEGACY_STORAGE_KEY)) {
        reloadFromStorage()
      }
    })
  }
} catch {
  // no-op in non-browser environments
}
