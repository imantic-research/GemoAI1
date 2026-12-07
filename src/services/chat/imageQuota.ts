import { create } from 'zustand'

const STORAGE_KEY = 'gemo:image-quota'

export const IMAGE_DAILY_LIMIT = 5

type ImageQuotaState = {
  count: number
  date: string
  limit: number
}

export const localDayKey = (at: number = Date.now()): string => {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`
}

const readStored = (): ImageQuotaState => {
  const today = localDayKey()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const value = JSON.parse(raw) as Partial<ImageQuotaState>
      if (value.date === today && typeof value.count === 'number' && value.count >= 0) {
        return { count: value.count, date: today, limit: IMAGE_DAILY_LIMIT }
      }
    }
  } catch {
  }
  return { count: 0, date: today, limit: IMAGE_DAILY_LIMIT }
}

const writeStored = (state: ImageQuotaState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
  }
}

export const useImageQuota = create<ImageQuotaState>(() => readStored())

export const imageQuotaRemaining = (): number => {
  const state = useImageQuota.getState()
  return Math.max(0, state.limit - (state.date === localDayKey() ? state.count : 0))
}

export const canGenerateImage = (): boolean => imageQuotaRemaining() > 0

export const recordImageGenerated = (): void => {
  useImageQuota.setState((state) => {
    const today = localDayKey()
    const count = (state.date === today ? state.count : 0) + 1
    const next: ImageQuotaState = { count, date: today, limit: IMAGE_DAILY_LIMIT }
    writeStored(next)
    return next
  })
}

export const imageQuotaToday = (): { used: number; limit: number } => {
  const state = useImageQuota.getState()
  const today = localDayKey()
  return { used: state.date === today ? state.count : 0, limit: state.limit }
}

export const imageQuotaView = (state: ImageQuotaState): { used: number; limit: number } => ({
  used: state.date === localDayKey() ? state.count : 0,
  limit: state.limit,
})
