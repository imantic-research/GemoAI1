import { create } from 'zustand'
import { cloudChannelActive, getProviderContext } from '../../services/providers/store.js'
import { isLocalGuestMode } from '../../services/auth/firebase.js'
import { backToChat, openPage, setActiveSettingsSection } from '../../services/nav.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'

export type SettingsSection =
  | 'general'
  | 'profile'
  | 'personality'
  | 'prompts'
  | 'providers'
  | 'appearance'
  | 'memory'
  | 'usage'
  | 'data'

/**
 * الجولة 7 — الإعدادات صفحة كاملة (لا نافذة منبثقة): حالة القسم فقط هنا، والعرض
 * يتبع صفحة settings في usePageNav. openSettings توجّه للصفحة بالقسم المطلوب،
 * وcloseSettings تعود لمساحة المحادثة — كل نقاط الدخول القديمة تعمل كما هي.
 *
 * v0.7.0 (P1.11): كل قسم له رابط مستقل (/settings/providers، /settings/account…)
 * عبر openPage('settings') + setActiveSettingsSection — والتنقل يدخل في تاريخ
 * المتصفح فيعمل Back/Forward والتحديث والمشاركة.
 */
export const useSettingsDialog = create(() => ({
  section: 'general' as SettingsSection,
}))

export const applySettingsSection = (section: string) => {
  const valid: SettingsSection[] = [
    'general',
    'profile',
    'personality',
    'prompts',
    'providers',
    'appearance',
    'memory',
    'usage',
    'data',
  ]
  useSettingsDialog.setState({ section: (valid as string[]).includes(section) ? (section as SettingsSection) : 'general' })
}

export const openSettings = (section: SettingsSection) => {
  useSettingsDialog.setState({ section })
  // v0.7.0 (P1.11) — القسم يسجل في الرابط قبل فتح الصفحة
  setActiveSettingsSection(section)
  openPage('settings')
  // الجولة 14 — «لما افتح الإعدادات لازم تلقائي تبعه سلايد بار تلقائي تتسكر»:
  // درج الهاتف يُغلق فوراً، وعلى الديسكتوب ينعقد الشريط الجانبي — صفحة
  // الإعدادات تفتح بعرضها الكامل بلا شريط يسحب المساحة. كل نقاط دخول
  // الإعدادات تمر من هنا فلا مسار ينسى الإغلاق.
  closeMobileSider()
  setSiderCollapsed(true)
}

export const closeSettings = () => backToChat()

const isLocalProviderEndpoint = (baseUrl: string): boolean => {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local')
    )
  } catch {
    return false
  }
}

export const hasApiKey = (): boolean => {
  if (cloudChannelActive() && isLocalGuestMode()) {
    return true
  }
  const context = getProviderContext()
  return Boolean(context.apiKey) || isLocalProviderEndpoint(context.baseUrl)
}

export const ensureApiKey = () => {
  if (hasApiKey()) {
    return true
  }
  openSettings('providers')
  return false
}
