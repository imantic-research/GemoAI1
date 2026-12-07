import { translate } from '../../i18n/index.js'
import { useSettings } from '../settings.js'
import { monthKey } from '../../utils/format.js'
import type { SessionSummary } from './types.js'

const DAY = 86_400_000

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0)

/** 月份分组标题：本地化年月（如「2026年3月」/「March 2026」）。
 *  旧版直接显示裸 monthKey（"2026-03"）—— 机器味重、中英用户都不易读；
 *  按当前界面语言经 Intl 格式化，解析失败时回退原始键。 */
const monthLabel = (key: string, locale: string) => {
  const [year, month] = key.split('-').map(Number)
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return key
  }
  try {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(
      new Date(year, month - 1, 1)
    )
  } catch {
    return key
  }
}

/** 分组：今天 / 昨天 / 7 天内 / 30 天内 / 按月（标签本地化，可读性优先）。
 *  会话列表已按 updatedAt 降序（store.sortSessions），同组会话必然连续，
 *  因此逐条与上一组合并即可；locale 在调用时读取 —— Sider 的 useMemo 依赖
 *  t，切换语言时 t 引用变化触发重算，月份标题随之刷新。 */
export const groupSessions = (sessions: SessionSummary[], now: number, t = translate) => {
  const locale = useSettings.getState().locale
  const groups: { key: string; label: string; sessions: SessionSummary[] }[] = []
  for (const session of sessions) {
    const diff = Math.floor((now - startOfDay(session.updatedAt)) / DAY)
    const key =
      diff <= 0
        ? 'sessionHistoryTimelineLabelToday'
        : diff <= 1
          ? 'sessionHistoryTimelineLabelYesterday'
          : diff < 7
            ? 'sessionHistoryTimelineLabel7days'
            : diff < 30
              ? 'sessionHistoryTimelineLabel30days'
              : null
    const groupKey = key ?? monthKey(session.updatedAt) ?? ''
    const last = groups.at(-1)
    if (last?.key === groupKey) {
      last.sessions.push(session)
    } else {
      groups.push({
        key: groupKey,
        label: key ? t(key) : monthLabel(groupKey, locale),
        sessions: [session],
      })
    }
  }
  return groups
}
