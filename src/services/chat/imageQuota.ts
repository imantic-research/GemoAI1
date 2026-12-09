import { create } from 'zustand'
import { currentToken } from '../auth/store.js'

/**
 * P0.6 — حصة الصور اليومية (5/يوم) صارت على الـWorker (D1) لا localStorage:
 * السيرفر هو المصدر الوحيد للحقيقة — يُنفّذ الحد عند التوليد ويُعاد العرض
 * "X / 5 اليوم" من عنده عبر GET /v1/images/quota (وحقل images في /v1/quota).
 * العدّاد المحلي هنا مجرد آخر حالة معروفة من السيرفر لأغراض العرض
 * والفحص المسبق؛ أي تجاوز يُرفض دائماً من السيرفر نفسه.
 */

export const IMAGE_DAILY_LIMIT = 5

type ImageQuotaState = {
  count: number
  date: string
  limit: number
  /** true بعد أول استجابة ناجحة من السيرفر (أو بعد محاولة مستخدم غير داخل) */
  synced: boolean
}

const todayKey = (): string => new Date().toISOString().slice(0, 10)

const initial = (): ImageQuotaState => ({ count: 0, date: todayKey(), limit: IMAGE_DAILY_LIMIT, synced: false })

export const useImageQuota = create<ImageQuotaState>(() => initial())

export const applyServerImageQuota = (snapshot: { used?: unknown; limit?: unknown } | null | undefined): void => {
  if (!snapshot) {
    return
  }
  const used = typeof snapshot.used === 'number' ? Math.max(0, Math.floor(snapshot.used)) : null
  const limit = typeof snapshot.limit === 'number' ? Math.max(0, Math.floor(snapshot.limit)) : null
  if (used === null && limit === null) {
    return
  }
  useImageQuota.setState((state) => ({
    count: used ?? state.count,
    date: todayKey(),
    limit: limit ?? state.limit,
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
      useImageQuota.setState({ count: 0, date: todayKey(), limit: IMAGE_DAILY_LIMIT, synced: true })
      return
    }
    try {
      const response = await fetch('/v1/images/quota', {
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!response.ok) {
        return
      }
      const body = (await response.json()) as { images?: { used?: unknown; limit?: unknown } }
      applyServerImageQuota(body.images)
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

/** بعد توليد صورة: نبادر بزيادة العرض محلياً ثم نزامن مع السيرفر فوراً. */
export const recordImageGenerated = (serverSnapshot?: { used?: unknown; limit?: unknown }): void => {
  if (serverSnapshot) {
    applyServerImageQuota(serverSnapshot)
    return
  }
  useImageQuota.setState((state) => {
    const today = todayKey()
    const count = (state.date === today ? state.count : 0) + 1
    return { count, date: today, limit: state.limit, synced: state.synced }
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
