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
 * عند العودة إلى التطبيق وكل 5 دقائق؛ إن اختلف معرّف البناء عن المعرّف
 * المطبوع في (meta[name=application-version] من index.html) ولا بث جارٍ في
 * أي جلسة — يُعرض تنبيه التحديث. المعرّف يتغيّر مع كل بناء (نسخة + بصمة
 * الالتزام) ويُكتب في dist/version.json، فيقرأه الـWorker من /version؛
 * الاعتماد على رقم ثابت في wrangler.jsonc كان يجعل كل نشر يُقارن بنفسه
 * فلا يظهر أي تحديث أبداً. المسودات والمحادثات محفوظة في التخزين فلا ضياع.
 */

const BUILD_VERSION =
  typeof document === 'undefined'
    ? null
    : (document.querySelector('meta[name="application-version"]')?.getAttribute('content') ?? null)

const RELOAD_GUARD_KEY = 'gemo-reloaded-for'
const CHECK_INTERVAL_MS = 5 * 60_000
const FIRST_CHECK_DELAY_MS = 15_000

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

type MismatchHandler = (remote: string) => void
let mismatchHandler: MismatchHandler = () => {}

/** App wires this to the PWA update banner: consent first, then reload. */
export const setVersionMismatchHandler = (handler: MismatchHandler): void => {
  mismatchHandler = handler
}

/** Reload once per remote build; the session guard prevents automatic loops, while manual clicks can force reload. */
export const reloadForVersion = (remote: string, force = false): boolean => {
  if (!force && sessionStorage.getItem(RELOAD_GUARD_KEY) === remote) {
    return false
  }
  sessionStorage.setItem(RELOAD_GUARD_KEY, remote)
  window.location.reload()
  return true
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
    /* Safe update: report the new version to the update banner. The page
       reloads only after the user accepts and no reply is streaming. */
    mismatchHandler(remote)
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
