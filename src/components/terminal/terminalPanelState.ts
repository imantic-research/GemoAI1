import { create } from 'zustand'

type TerminalPanelState = {
  sessionId: string | null
}

export const useTerminalPanel = create<TerminalPanelState>(() => ({ sessionId: null }))

export const toggleTerminalPanel = (sessionId: string) =>
  useTerminalPanel.setState((state) => (state.sessionId === sessionId ? { sessionId: null } : { sessionId }))

export const openTerminalPanel = (sessionId: string) => useTerminalPanel.setState({ sessionId })

export const closeTerminalPanel = () => useTerminalPanel.setState({ sessionId: null })
