/**
 * pwaRegister.ts — تسجيل الـService Worker منذ الإقلاع + رادار تحديثات للهواتف
 * (iPhone home-screen apps و Android Chrome).
 *
 * الجذر المقيس لـ«حدّثت على الكمبيوتر لكن الهاتف ما زال على التصميم القديم»:
 *  1) sw.js كان يُسجَّل كسولاً داخل خادم المعاينة فقط (previewServer)، فإذا لم
 *     ينجح مسار المعاينة على جهاز، الـPWA shell worker لا يسيطر على الصفحة
 *     إطلاقاً ولا يعمل network-first للـnavigations.
 *  2) بعد التسجيل الأول لم يكن هناك أي فحص تحديث استباقي (registration.update)
 *     — المتصفحات، وقصص iOS الخاصة بالتطبيقات على الشاشة الرئيسية، قد تؤجل
 *     فحص sw.js أياماً، فيبقى العامل القديم وكاشه القديم يخدم التصميم القديم.
 *
 * الحل: تسجيل eager عند الإقلاع بـupdateViaCache 'none'، وفحص تحديث عند عودة
 * التطبيق للForeground (visibilitychange)، وعند استعادة iOS من الـbfcache
 * (pageshow — لا تطلق visibilitychange دائماً)، وعند عودة الشبكة، وكل ساعة
 * بينما التطبيق ظاهر. الدوال نقية عن side effects عند الاستيراد لتسهيل الاختبار.
 */

const SW_URL = '/sw.js'
const SW_SCOPE = '/'

/** فحص تحديث دوري بينما التطبيق ظاهر (العودة للforeground تغطي ما بين الفحوص). */
const UPDATE_INTERVAL_MS = 60 * 60_000

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null
let started = false

const supported = (): boolean =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator

/** يسجّل sw.js مرة واحدة لكل صفحة؛ الفشل يُصفَّر ليُعاد المحاولة في Load لاحق. */
export const ensurePwaRegistration = (): Promise<ServiceWorkerRegistration | null> => {
  if (!supported()) {
    return Promise.resolve(null)
  }
  registrationPromise ??= (async () => {
    try {
      return await navigator.serviceWorker.register(SW_URL, {
        scope: SW_SCOPE,
        updateViaCache: 'none',
      })
    } catch {
      registrationPromise = null
      return null
    }
  })()
  return registrationPromise
}

/**
 * يطلب من المتصفح فحص sw.js الآن (يتجاوز كاش HTTP بفضل updateViaCache).
 * يُستدعى قبل إعادة تحميل راصد النسخة حتى يكون العامل الجديد مثبّتاً عندما
 * تعود القشرة الجديدة.
 */
export const triggerSWUpdate = async (): Promise<void> => {
  if (!supported()) {
    return
  }
  try {
    const registration = await ensurePwaRegistration()
    await registration?.update()
  } catch {
    /* offline or unsupported — the next visibility/online check retries */
  }
}

/** يثبت التسجيل ويلحق فحوص التحديث بالأحداث التي تنجو من إيقاف timers على الهاتف. */
export const startPwaUpdates = (): void => {
  if (started || !supported()) {
    return
  }
  started = true
  void ensurePwaRegistration()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void triggerSWUpdate()
    }
  })
  window.addEventListener('pageshow', () => void triggerSWUpdate())
  window.addEventListener('online', () => void triggerSWUpdate())
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void triggerSWUpdate()
    }
  }, UPDATE_INTERVAL_MS)
}
