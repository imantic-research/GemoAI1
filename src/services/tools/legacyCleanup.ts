/**
 * Gemo — تنظيف بقايا نظام الوكيل القديم من تخزين المتصفح.
 *
 * تُنفَّذ مرة واحدة عند إقلاع التطبيق:
 *   1. حذف «gemocode:agent-checkpoints» (نقاط استئناف مهام الوكيل القديمة).
 *   2. حذف مفتاح «gemocode:agent-engine» بعد نقله إلى «gemocode:chat-runtime»
 *      (تنقله وحدة engineSettings نفسها؛ هنا نحذف الأصل فقط إن بقي).
 *
 * لا يمس هذا التنظيف سجل استدعاءات الأدوات داخل الجولة الحية — ذلك جزء
 * من صحة بروتوكول الأدوات ويبقى داخل ذاكرة الجولة فقط.
 */
const LEGACY_KEYS = ['gemocode:agent-checkpoints', 'gemocode:agent-engine'] as const

export const purgeAgentLegacyStorage = (): number => {
  if (typeof localStorage === 'undefined') {
    return 0
  }
  let removed = 0
  for (const key of LEGACY_KEYS) {
    try {
      if (localStorage.getItem(key) !== null) {
        localStorage.removeItem(key)
        removed += 1
      }
    } catch {
      /* التخزين غير متاح — لا شيء لنحذفه */
    }
  }
  return removed
}
