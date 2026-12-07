import { create } from 'zustand'
import { getProviderContext } from '../../services/providers/store.js'

/** 设置弹窗的分组（v1.44.0 重组织）：通用 / 账户 / 个性 / 服务商 / 外观 / 记忆 / 用量 / 数据管理。
 *  v1.40.0：「engine」分区从导航移除（AgentEngineSettings 折叠进「服务商」底部），
 *  全库无 openSettings('engine') 调用 —— 类型一并收窄。 */
export type SettingsSection =
  | 'general'
  | 'profile'
  | 'personality'
  | 'providers'
  | 'appearance'
  | 'memory'
  | 'usage'
  | 'data'

/** 设置弹窗：侧边栏底部、没有 API Key 时的操作与 401 提示都可以打开；section 为打开时选中的分组 */
export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, section })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** 当前激活服务商是否已有可用 Key（DeepSeek 服务沿用 settings.apiKey） */
export const hasApiKey = (): boolean => Boolean(getProviderContext().apiKey)

/** 没有可用 Key 时打开设置并选中「服务商」分组，返回是否已有 Key */
export const ensureApiKey = () => {
  if (hasApiKey()) {
    return true
  }
  openSettings('providers')
  return false
}
