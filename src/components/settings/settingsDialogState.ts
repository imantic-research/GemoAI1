import { create } from 'zustand'
import { getProviderContext } from '../../services/providers/store.js'
import { backToChat, openPage } from '../../services/nav.js'

export type SettingsSection =
  | 'general'
  | 'profile'
  | 'personality'
  | 'providers'
  | 'appearance'
  | 'memory'
  | 'usage'
  | 'data'

/**
 * الجولة 7 — الإعدادات صفحة كاملة (لا نافذة منبثقة): حالة القسم فقط هنا، والعرض
 * يتبع صفحة settings في usePageNav. openSettings توجّه للصفحة بالقسم المطلوب،
 * وcloseSettings تعود لمساحة المحادثة — كل نقاط الدخول القديمة تعمل كما هي.
 */
export const useSettingsDialog = create(() => ({
  section: 'general' as SettingsSection,
}))

export const openSettings = (section: SettingsSection) => {
  useSettingsDialog.setState({ section })
  openPage('settings')
}

export const closeSettings = () => backToChat()

export const hasApiKey = (): boolean => Boolean(getProviderContext().apiKey)

export const ensureApiKey = () => {
  if (hasApiKey()) {
    return true
  }
  openSettings('providers')
  return false
}
