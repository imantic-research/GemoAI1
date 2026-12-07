import { create } from 'zustand'
import { getProviderContext } from '../../services/providers/store.js'

export type SettingsSection =
  | 'general'
  | 'profile'
  | 'personality'
  | 'providers'
  | 'appearance'
  | 'memory'
  | 'usage'
  | 'data'

export const useSettingsDialog = create(() => ({
  open: false,
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) =>
  useSettingsDialog.setState({ open: true, section })

export const closeSettings = () => useSettingsDialog.setState({ open: false })

export const hasApiKey = (): boolean => Boolean(getProviderContext().apiKey)

export const ensureApiKey = () => {
  if (hasApiKey()) {
    return true
  }
  openSettings('providers')
  return false
}
