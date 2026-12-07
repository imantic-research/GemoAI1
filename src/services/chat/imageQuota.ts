import { create } from 'zustand'

/**
 * v1.47.0 · Image Daily Quota（用户命令 «ليي مستخدم اعمل حد يومي لي صور 5.
 * و بي دقه» + «ضيفها في تبع usage حط فيها تبان image usage day»）：
 *
 * 单一真源的每日图像配额（默认 5 张 / 本地日历日）：
 * - 状态（count / date / limit）由 zustand 持有，UI（AccountMenu、UsageIntelligence）
 *   直接订阅 —— 显示即执行口径，绝无两套计数；
 * - localStorage 持久化（gemo:image-quota），刷新 / 重开应用后今天已用的张数不变；
 * - canGenerate() 由 stream.ts 图像管线与 imageRegen.ts 再生成共同调用 ——
 *   第 6 张在本地被拦截，一个网络请求都不发（诚实告知，由模型用用户语言转述）；
 * - recordImageGenerated() 只在真实成功（generateImage / regenerateImage 返回 url）
 *   后计数 —— 失败与取消绝不占额度；
 * - 日期翻转（跨天第一次读取）自动清零。
 */

const STORAGE_KEY = 'gemo:image-quota'

/** 用户指定的每日图像上限 */
export const IMAGE_DAILY_LIMIT = 5

type ImageQuotaState = {
  /** 当天已生成张数（真实成功计数） */
  count: number
  /** 计数所属的本地日期（YYYY-MM-DD） */
  date: string
  limit: number
}

/** 本地日历日（非 UTC）—— 与用户感知的「今天」一致 */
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
    // 存储不可用 / 损坏记录：按新的一天处理
  }
  return { count: 0, date: today, limit: IMAGE_DAILY_LIMIT }
}

const writeStored = (state: ImageQuotaState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const useImageQuota = create<ImageQuotaState>(() => readStored())

/** 还能生成几张（今天） */
export const imageQuotaRemaining = (): number => {
  const state = useImageQuota.getState()
  return Math.max(0, state.limit - (state.date === localDayKey() ? state.count : 0))
}

/** 管线守卫：还有额度吗（今天） */
export const canGenerateImage = (): boolean => imageQuotaRemaining() > 0

/** 真实成功后计数（失败 / 取消绝不调用） */
export const recordImageGenerated = (): void => {
  useImageQuota.setState((state) => {
    const today = localDayKey()
    const count = (state.date === today ? state.count : 0) + 1
    const next: ImageQuotaState = { count, date: today, limit: IMAGE_DAILY_LIMIT }
    writeStored(next)
    return next
  })
}

/** 当天用量（UI 读取：date 与今天不符时按 0 展示） */
export const imageQuotaToday = (): { used: number; limit: number } => {
  const state = useImageQuota.getState()
  const today = localDayKey()
  return { used: state.date === today ? state.count : 0, limit: state.limit }
}

/** zustand 选择器版（订阅组件直接传入 —— 状态变化自动重渲染） */
export const imageQuotaView = (state: ImageQuotaState): { used: number; limit: number } => ({
  used: state.date === localDayKey() ? state.count : 0,
  limit: state.limit,
})
