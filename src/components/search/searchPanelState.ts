import { create } from 'zustand'
import type { Source } from '../../services/chat/view.js'

/** 右侧「搜索结果」面板：同一入口再次点击收起，换入口时替换内容
 *  v1.48.7（用户命令 «تبع search results ليش في زوز صلح خلي فقط تبع اللي نفس
 *  تصميم Qwen ai search ui»）：搜索结果只剩这一个 Qwen 风格面板 —— Deep Research
 *  的来源直播也落在这里（不再有第二个 ResearchPanel 同时弹源列表）。 */
type SearchPanelState = {
  /** 打开面板的入口，用于判断再次点击是否收起 */
  entry: string | null
  sources: Source[]
}

export const useSearchPanel = create<SearchPanelState>(() => ({ entry: null, sources: [] }))

export const toggleSearchPanel = (entry: string, sources: Source[]) =>
  useSearchPanel.setState((state) =>
    state.entry === entry ? { entry: null, sources: [] } : { entry, sources }
  )

/** 打开/替换面板内容（不翻转）—— Deep Research 开始时用它锁定同一入口 */
export const openSearchPanel = (entry: string, sources: Source[]) =>
  useSearchPanel.setState({ entry, sources })

/** 研究进度直播：仅当面板正显示同一入口时替换来源（用户手动关闭后静默） */
export const updateSearchPanelSources = (entry: string, sources: Source[]) =>
  useSearchPanel.setState((state) => (state.entry === entry ? { sources } : {}))

export const closeSearchPanel = () => useSearchPanel.setState({ entry: null, sources: [] })
