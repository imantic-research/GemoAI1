import { create } from 'zustand'

type FilesPanelState = {
  sessionId: string | null
}

export const useFilesPanel = create<FilesPanelState>(() => ({ sessionId: null }))

export const toggleFilesPanel = (sessionId: string) =>
  useFilesPanel.setState((state) => (state.sessionId === sessionId ? { sessionId: null } : { sessionId }))

export const openFilesPanel = (sessionId: string) => useFilesPanel.setState({ sessionId })

export const closeFilesPanel = () => useFilesPanel.setState({ sessionId: null })
