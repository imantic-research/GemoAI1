/**
 * versionCheck.ts — update-r6 (أمر «انت بديت تخرب نضام … شوف من وين مشكل»).
 *
 * الجذر المقيس للمشكلة: نشرات جديدة تُنشر على Workers بينما الجهاز يبقي
 * على الحزمة القديمة أياماً — الـSPA محمّل في الذاكرة لا يعرف أن نسخة
 * جديدة موجودة أصلاً، فلا يُعاد تحميله حتى يغلق المستخدم التبويب بنفسه.
 * لذلك لقطات المستخدم ظلت تظهر تصميماً قديماً مُصلَحاً منذ نشرات سابقة
 * (شريحة السؤال كانت تكسر حافة الصندوق في حزمته القديمة المحفوظة).
 *
 * الحل من الجذر: التطبيق يسأل /version (نقطة عامة بلا مصادقة، نفس المنشأ)
 * عند العودة إلى التطبيق وكل 30 دقيقة؛ إن اختلفت النسخة عن نسخة البناء
 * (meta[name=application-version] من index.html) ولا بث جارٍ في أي جلسة —
 * يُعاد التحميل مرة واحدة لكل نسخة في الجلسة (حارس sessionStorage يمنع
 * حلقة إعادة تحميل لو شبكة CDN أخدمت /version قديمة). المسودات والمحادثات
 * محفوظة في التخزين فلا ضياع.
 */

const BUILD_VERSION =
  document.querySelector('meta[name="application-version"]')?.getAttribute('content') ?? null

const RELOAD_GUARD_KEY = 'gemo-reloaded-for'
const CHECK_INTERVAL_MS = 30 * 60_000
const FIRST_CHECK_DELAY_MS = 45_000

let checking = false
let started = false

const fetchRemoteVersion = async (): Promise<string | null> => {
  try {
    const response = await fetch('/version', { cache: 'no-store', credentials: 'same-origin' })
    if (!response.ok) {
      return null
    }
    const data = (await response.json()) as { version?: unknown }
    return typeof data.version === 'string' && data.version.length > 0 ? data.version : null
  } catch {
    return null
  }
}

type StreamProbe = () => boolean
let streamProbe: StreamProbe = () => false

/** يوفره App بعد تهيئة المخزن: هل يجري بث في أي جلسة الآن؟ */
export const setVersionCheckStreamProbe = (probe: StreamProbe): void => {
  streamProbe = probe
}

export const checkForUpdate = async (): Promise<void> => {
  if (!BUILD_VERSION || checking) {
    return
  }
  checking = true
  try {
    const remote = await fetchRemoteVersion()
    if (!remote || remote === BUILD_VERSION) {
      return
    }
    if (streamProbe()) {
      /* بث جارٍ — المحاولة القادمة (العودة للتبويب/المؤقت) تلحقه بعد الانتهاء */
      return
    }
    if (sessionStorage.getItem(RELOAD_GUARD_KEY) === remote) {
      return
    }
    sessionStorage.setItem(RELOAD_GUARD_KEY, remote)
    window.location.reload()
  } finally {
    checking = false
  }
}

export const startVersionChecks = (): void => {
  if (started || !BUILD_VERSION) {
    return
  }
  started = true
  window.setTimeout(() => void checkForUpdate(), FIRST_CHECK_DELAY_MS)
  window.setInterval(() => void checkForUpdate(), CHECK_INTERVAL_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForUpdate()
    }
  })
}
