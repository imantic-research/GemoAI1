/**
 * Memory IO（v1.18.0 · تصدير واستيراد بنك الذاكرة）:
 * حاوية محمولة بنسخة صريحة + تحقق صارم قبل الإدخال (نفس فلسفة history/schema.ts
 * القائمة: الوجود لا يساوي صحة). التصدير في الواجهة يغلف هذا الحمولة بZIP عبر
 * fflate (نمط history/toArchive.ts) — هنا العقد النقي القابل للاختبار في Node.
 *
 * عقد الصدق: الاستيراد إما ينظف وينجح بحالات مرفوضة معدودة، أو يفشل كاملًا برسالة
 * واضحة — لا استيراد جزئي صامت يبتلع ذكريات.
 */

import type { StoredMemoryEntry } from './adapters/storageAdapter.js'

export const MEMORY_IO_VERSION = 'v1.18.0'
export const MEMORY_IO_MAGIC = 'gemo-memory-bank'

export type MemoryExportPayload = {
  magic: typeof MEMORY_IO_MAGIC
  version: typeof MEMORY_IO_VERSION
  exportedAt: number
  count: number
  entries: StoredMemoryEntry[]
}

export type ImportVerdict =
  | { ok: true; entries: StoredMemoryEntry[]; skipped: number; warnings: string[] }
  | { ok: false; error: string }

const VALID_LAYERS = new Set(['working', 'episodic', 'semantic', 'procedural', 'project', 'relational', 'skill'])
const VALID_SOURCES = new Set(['user', 'auto'])
const MIN_CONTENT = 8
const MAX_CONTENT = 600

const sanitizeEntry = (raw: unknown, warnings: string[]): StoredMemoryEntry | null => {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const r = raw as Record<string, unknown>
  const content = typeof r.content === 'string' ? r.content.trim() : ''
  if (content.length < MIN_CONTENT || content.length > MAX_CONTENT) {
    warnings.push(`entry dropped: content length ${content.length} out of [${MIN_CONTENT}, ${MAX_CONTENT}]`)
    return null
  }
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback
  const category = typeof r.category === 'string' && r.category.length > 0 ? r.category : 'summary'
  const source = typeof r.source === 'string' && VALID_SOURCES.has(r.source) ? r.source : 'auto'
  const entry: StoredMemoryEntry = {
    id: typeof r.id === 'string' && r.id.length > 0 ? r.id : `imp_${Math.random().toString(36).slice(2, 10)}`,
    content,
    category,
    createdAt: num(r.createdAt, Date.now()),
    lastUsedAt: num(r.lastUsedAt, num(r.createdAt, Date.now())),
    useCount: Math.floor(num(r.useCount, 0)),
    baseScore: Math.min(1, Math.max(0, num(r.baseScore, 0.75))),
    source,
  }
  if (typeof r.expiresAt === 'number') {
    entry.expiresAt = r.expiresAt
  }
  if (typeof r.layer === 'string' && VALID_LAYERS.has(r.layer)) {
    entry.layer = r.layer
  }
  if (r.pinned === true) {
    entry.pinned = true
  }
  if (typeof r.sessionId === 'string') {
    entry.sessionId = r.sessionId
  }
  if (typeof r.reason === 'string' && r.reason.length > 0) {
    entry.reason = r.reason.slice(0, 200)
  }
  if (typeof r.embeddingRef === 'string' && r.embeddingRef.length > 0) {
    entry.embeddingRef = r.embeddingRef
  }
  if (Array.isArray(r.relationIds) && r.relationIds.every((x) => typeof x === 'string')) {
    entry.relationIds = r.relationIds.slice(0, 32)
  }
  return entry
}

/** بناء حمولة تصدير من إدخالات البنك الحالية (من store.ts مباشرة) */
export const buildExportPayload = (entries: readonly StoredMemoryEntry[]): MemoryExportPayload => ({
  magic: MEMORY_IO_MAGIC,
  version: MEMORY_IO_VERSION,
  exportedAt: Date.now(),
  count: entries.length,
  entries: entries.map((e) => ({ ...e })),
})

/**
 * الاستيراد الصارم: magic + version مطلوبان (قبول إصدارات v1.18 فقط — أقدم يعني
 * بنكًا بصيغة أخرى)، الإدخالات تُنظف واحدة واحدة والمرفوضة تعدّ في تحذيرات،
 * المعرفات المكررة تُزال (الأول يفوز — ترتيب التصدير ثابت).
 */
export const parseImportPayload = (raw: string): ImportVerdict => {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'payload is not valid JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: 'payload is not an object' }
  }
  const p = parsed as Record<string, unknown>
  if (p.magic !== MEMORY_IO_MAGIC) {
    return { ok: false, error: `wrong magic: expected ${MEMORY_IO_MAGIC}` }
  }
  if (typeof p.version !== 'string' || !p.version.startsWith('v1.18')) {
    return { ok: false, error: `unsupported payload version: ${String(p.version)}` }
  }
  if (!Array.isArray(p.entries)) {
    return { ok: false, error: 'entries is not an array' }
  }
  const warnings: string[] = []
  const seen = new Set<string>()
  const entries: StoredMemoryEntry[] = []
  for (const item of p.entries.slice(0, 5000)) {
    const entry = sanitizeEntry(item, warnings)
    if (!entry) {
      continue
    }
    if (seen.has(entry.id)) {
      warnings.push(`duplicate id dropped: ${entry.id}`)
      continue
    }
    seen.add(entry.id)
    entries.push(entry)
  }
  return { ok: true, entries, skipped: p.entries.length - entries.length, warnings }
}
