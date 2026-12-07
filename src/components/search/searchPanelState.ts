import { create } from 'zustand'
import type { Source } from '../../services/chat/view.js'

type SearchPanelState = {
  entry: string | null
  sources: Source[]
}

export const useSearchPanel = create<SearchPanelState>(() => ({ entry: null, sources: [] }))

export const toggleSearchPanel = (entry: string, sources: Source[]) =>
  useSearchPanel.setState((state) =>
    state.entry === entry ? { entry: null, sources: [] } : { entry, sources }
  )

export const openSearchPanel = (entry: string, sources: Source[]) =>
  useSearchPanel.setState({ entry, sources })

export const updateSearchPanelSources = (entry: string, sources: Source[]) =>
  useSearchPanel.setState((state) => (state.entry === entry ? { sources } : {}))

export const closeSearchPanel = () => useSearchPanel.setState({ entry: null, sources: [] })
