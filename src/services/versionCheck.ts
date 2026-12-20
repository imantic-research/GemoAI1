/**
 * versionCheck.ts — update-r6 + v2.25 (راصد النسخة ورادار الهواتف).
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
 * يُعاد التحميل بطريقة محروسة. المسودات والمحادثات محفوظة في التخزين
 * فلا ضياع.
 *
 * v2.25 — إغلاق الثغرات التي أبقت الهواتف عالقة على التصميم القديم:
 *  - الحارس لم يعد نصاً خاماً يمنع الإعادة «إلى الأبد»: الآن {version, at}
 *    عبر updatePolicy، مع إعادة محاولة مقيدة بعد 15 دقيقة إذا بقيت القشرة
 *    قديمة (ينقذ جهازاً بقي على كاش قديم) مع منع حلقة الإعادة.
 *  - قبل إعادة التحميل يُطلب فحص sw.js (triggerSWUpdate) حتى يكون العامل
 *    الجديد وكاشه الجديد مثبّتين عند عودة القشرة.
 *  - صفحات iOS: listener لـpageshow (استعادة bfcache لا تطلق
 *    visibilitychange دائماً) وonline.
 *  - sessionStorage محمي بـtry/catch (الوضع الخاص على iOS يرمي أخطاء).
 */

import { triggerSWUpdate } from './pwaRegister.js'
import {
  parseReloadGuard,
  serializeReloadGuard,
  shouldReloadForVersion,
} from './updatePolicy.js'

const RELOAD_GUARD_KEY = 'gemo-reloaded-for'
/** نافذة منع التكرار: نفس النسخة لا تُعاد قبل انقضائها (حارس الحلقة). */
const RELOAD_RETRY_WINDOW_MS = 15 * 60_000
const CHECK_INTERVAL_MS = 30 * 60_000
const FIRST_CHECK_DELAY_MS = 45_000

/** قراءة متأخرة حتى يبقى استيراد الوحدة آمناً في البيئات بلا DOM (الاختبارات). */
const getBuildVersion = (): string | null => {
  if (typeof document === 'undefined') {
    return null
  }
  return document.querySelector('meta[name="application-version"]')?.getAttribute('content') ?? null
}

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

const readGuard = (): ReturnType<typeof parseReloadGuard> => {
  try {
    return parseReloadGuard(sessionStorage.getItem(RELOAD_GUARD_KEY))
  } catch {
    return null
  }
}

const writeGuard = (version: string, at: number): void => {
  try {
    sessionStorage.setItem(RELOAD_GUARD_KEY, serializeReloadGuard({ version, at }))
  } catch {
    /* private mode — the reload still happens, the guard just cannot persist */
  }
}

type StreamProbe = () => boolean
let streamProbe: StreamProbe = () => false

/** يوفره App بعد تهيئة المخزن: هل يجري بث في أي جلسة الآن؟ */
export const setVersionCheckStreamProbe = (probe: StreamProbe): void => {
  streamProbe = probe
}

export const checkForUpdate = async (): Promise<void> => {
  const build = getBuildVersion()
  if (!build || checking) {
    return
  }
  checking = true
  try {
    const remote = await fetchRemoteVersion()
    if (!remote || remote === build) {
      return
    }
    if (streamProbe()) {
      /* بث جارٍ — المحاولة القادمة (العودة للتبويب/المؤقت) تلحقه بعد الانتهاء */
      return
    }
    const now = Date.now()
    if (!shouldReloadForVersion(readGuard(), remote, now, RELOAD_RETRY_WINDOW_MS)) {
      return
    }
    writeGuard(remote, now)
    await triggerSWUpdate()
    window.location.reload()
  } finally {
    checking = false
  }
}

export const startVersionChecks = (): void => {
  if (started || !getBuildVersion()) {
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
  // iPhone: استعادة التطبيق من الـbfcache تطلق pageshow وقد لا تطلق
  // visibilitychange — الحدثان معاً يغطيان العودة إلى التطبيق على iOS/Android.
  window.addEventListener('pageshow', () => void checkForUpdate())
  window.addEventListener('online', () => void checkForUpdate())
}
