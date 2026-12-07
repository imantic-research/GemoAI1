import { create } from 'zustand'

/** 右侧「Files」面板（v1.0.3 会话级文件追踪）：同一会话再次点击收起；切会话自动换绑 */
type FilesPanelState = {
  sessionId: string | null
}

export const useFilesPanel = create<FilesPanelState>(() => ({ sessionId: null }))

export const toggleFilesPanel = (sessionId: string) =>
  useFilesPanel.setState((state) => (state.sessionId === sessionId ? { sessionId: null } : { sessionId }))

export const openFilesPanel = (sessionId: string) => useFilesPanel.setState({ sessionId })

export const closeFilesPanel = () => useFilesPanel.setState({ sessionId: null })
