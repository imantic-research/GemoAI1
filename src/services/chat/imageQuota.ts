import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { currentToken } from '../auth/store.js'

/**
 * P0.6 — حصة الصور اليومية (5/يوم) صارت على الـWorker (D1) لا localStorage:
 * السيرفر هو المصدر الوحيد للحقيقة — يُنفّذ الحد عند التوليد ويُعاد العرض
 * "X / 5 اليوم" من عنده عبر GET /v1/images/quota (وحقل images في /v1/quota).
 * العدّاد المحلي هنا مجرد آخر حالة معروفة من السيرفر لأغراض العرض
 * والفحص المسبق؛ أي تجاوز يُرفض دائماً من السيرفر نفسه.
 *
 * v0.7.1 — العرض المتبقي حتى إعادة التعيين: الـWorker يعيد resetsInSeconds
 * أصلاً في كل استجابة حصة؛ نحوّله هنا إلى طابع زمني مطلق (resetAt) فيصحّ
 * العدّ تنازلياً على الشاشة من دون إعادة طلب.
 */

export const IMAGE_DAILY_LIMIT = 5

type ImageQuotaState = {
  count: number
  date: string
  limit: number
  /** اللحظة التي تتجدد عندها الحصة (epoch ms) — من resetsInSeconds على السيرفر */
  resetAt: number
  /** true بعد أول استجابة ناجحة من السيرفر (أو بعد محاولة مستخدم غير داخل) */
  synced: boolean
}

const todayKey = (): string => new Date().toISOString().slice(0, 10)

/** نهاية يوم UTC الحالي بالضبط — نفس مرجع السيرفر (secondsUntilUtcMidnight) */
const nextUtcMidnight = (): number => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
}

const initial = (): ImageQuotaState => ({
  count: 0,
  date: todayKey(),
  limit: IMAGE_DAILY_LIMIT,
  resetAt: nextUtcMidnight(),
  synced: false,
})

export const useImageQuota = create<ImageQuotaState>(() => initial())

export const applyServerImageQuota = (
  snapshot: { used?: unknown; limit?: unknown } | null | undefined,
  resetsInSeconds?: unknown
): void => {
  if (!snapshot) {
    return
  }
  const used = typeof snapshot.used === 'number' ? Math.max(0, Math.floor(snapshot.used)) : null
  const limit = typeof snapshot.limit === 'number' ? Math.max(0, Math.floor(snapshot.limit)) : null
  const resets =
    typeof resetsInSeconds === 'number' && Number.isFinite(resetsInSeconds) && resetsInSeconds > 0
      ? Date.now() + resetsInSeconds * 1000
      : nextUtcMidnight()
  if (used === null && limit === null) {
    useImageQuota.setState({ resetAt: resets })
    return
  }
  useImageQuota.setState((state) => ({
    count: used ?? state.count,
    date: todayKey(),
    limit: limit ?? state.limit,
    resetAt: resets,
    synced: true,
  }))
}

let refreshInFlight: Promise<void> | null = null

/** يجلب الحصة الحقيقية من السيرفر (بلا localStorage نهائياً). */
export const refreshImageQuota = async (): Promise<void> => {
  if (refreshInFlight) {
    return refreshInFlight
  }
  refreshInFlight = (async () => {
    const token = currentToken()
    if (!token) {
      useImageQuota.setState({ count: 0, date: todayKey(), limit: IMAGE_DAILY_LIMIT, resetAt: nextUtcMidnight(), synced: true })
      return
    }
    try {
      const response = await fetch('/v1/images/quota', {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) {
        return
      }
      const body = (await response.json()) as {
        images?: { used?: unknown; limit?: unknown }
        resetsInSeconds?: unknown
      }
      applyServerImageQuota(body.images, body.resetsInSeconds)
    } catch {
      // الشبكة أو السيرفر غير متاح — نبقي آخر حالة معروفة؛ السيرفر يُنفّذ الحد على أي حال
    } finally {
      refreshInFlight = null
    }
  })()
  return refreshInFlight
}

export const imageQuotaRemaining = (): number => {
  const state = useImageQuota.getState()
  return Math.max(0, state.limit - (state.date === todayKey() ? state.count : 0))
}

/** فحص مسبق محلي (للعرض فقط) — السيرفر يبقى حَكَم الحد الفعلي. */
export const canGenerateImage = (): boolean => imageQuotaRemaining() > 0

/** بعد توليد صورة: نبادر بزيادة العرض محلياً ثم نزامن مع السيرفر فوراً.
 *  v0.7.1 — اللقطة قد تحمل resetsInSeconds فتُحدّث العدّ التنازلي أيضاً. */
export const recordImageGenerated = (
  serverSnapshot?: { used?: unknown; limit?: unknown; resetsInSeconds?: unknown }
): void => {
  if (serverSnapshot) {
    const { used, limit, resetsInSeconds } = serverSnapshot
    applyServerImageQuota({ used, limit }, resetsInSeconds)
    return
  }
  useImageQuota.setState((state) => {
    const today = todayKey()
    const count = (state.date === today ? state.count : 0) + 1
    return { count, date: today, limit: state.limit, resetAt: state.resetAt, synced: state.synced }
  })
  void refreshImageQuota()
}

export const imageQuotaToday = (): { used: number; limit: number } => {
  const state = useImageQuota.getState()
  const today = todayKey()
  return { used: state.date === today ? state.count : 0, limit: state.limit }
}

export const imageQuotaView = (state: ImageQuotaState): { used: number; limit: number } => ({
  used: state.date === todayKey() ? state.count : 0,
  limit: state.limit,
})

/** v0.7.1 — الوقت المتبقي حتى تجدد الحصة («Renews in 4h 12m») */
export const imageQuotaResetsAt = (state: ImageQuotaState): number => state.resetAt

/** صياغة العدّ التنازلي: 4h 12m / 12m / 45s → دقيقة واحدة على الأقل */
export const formatQuotaCountdown = (resetAt: number): string => {
  const seconds = Math.max(0, Math.floor((resetAt - Date.now()) / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m`
  }
  return `${Math.max(1, seconds)}s`
}

/** v0.7.1 — hook للعدّ التنازلي الحي: يعيد «4h 12m» ويُحدّث نفسه كل 30 ثانية
 *  (ومع رجوع التبويب للواجهة) من طابع resetAt المخزّن — بلا أي طلب شبكة. */
export const useImageQuotaCountdown = (): string => {
  const resetAt = useImageQuota((state) => state.resetAt)
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 30_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick((value) => value + 1)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return formatQuotaCountdown(resetAt)
}
