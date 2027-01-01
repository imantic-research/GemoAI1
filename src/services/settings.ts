import { create } from 'zustand'
import { normalizeLocation, type UserLocation } from './location.js'
import { REPLY_STYLE_VALUES, type ReplyStyle } from './chat/replyStyle.js'

export type Locale = 'en-US'

export type ThemePreference = 'light' | 'dark' | 'system'

export type Density = 'comfortable' | 'compact'

/** الجولة 10 — لغة الإدخال الصوتي (أمر «ضيف ميزه تبع voice input يكون عربي او
    انجليزي يعني لغات»): auto يتبع لغة النظام/الواجهة كما كانت، أو تثبيت صريح
    بوسم BCP-47 (ar-SA للعربية، en-US للإنجليزية — وثيقة MDN للـ lang) */
export type VoiceInputLang = 'auto' | 'ar' | 'en'

export type FontFamilyChoice =
  | 'system'
  | 'sans'
  | 'serif'
  | 'mono'
  | 'geist'
  | 'inter'
  | 'space-grotesk'
  | 'satoshi'
  | 'manrope'
  | 'dm-sans'
  | 'newsreader'

export type CodeFontChoice = 'mono' | 'jetbrains-mono' | 'geist-mono'

const FONT_FAMILY_VALUES: readonly FontFamilyChoice[] = [
  'system',
  'sans',
  'serif',
  'mono',
  'geist',
  'inter',
  'space-grotesk',
  'satoshi',
  'manrope',
  'dm-sans',
  'newsreader',
]

const CODE_FONT_VALUES: readonly CodeFontChoice[] = ['mono', 'jetbrains-mono', 'geist-mono']

type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  voiceInputLang: VoiceInputLang
  thinking: boolean
  botCharacter: 'clover' | 'pill' | 'cloud' | 'star'
  siderCollapsed: boolean
  fontFamily: FontFamilyChoice
  chatFontFamily?: FontFamilyChoice
  codeFontFamily: CodeFontChoice
  fontSize: number
  lineHeight: number
  notifyTaskCompletion: boolean
  avatar: string | null
  displayName: string | null
  autoSave: boolean
  browserNotifications: boolean
  density: Density
  soundEnabled: boolean
  soundVolume: number
  soundSent: boolean
  soundReply: boolean
  soundError: boolean
  soundMode: boolean
  /** v0.7.7 — زر Reduce Motion: يوقف كل حركات التطبيق على كل الأجهزة. */
  reduceMotion: boolean
  /** T2-#16 — نمط الرد الشخصي؛ يُحقن كتوجيه واحد في تعليمات كل طلب */
  replyStyle: ReplyStyle
  /** v2.13 — مفتاح البحث الموحد (مثل Claude): مفعّل من Settings → General؛
      عند التشغيل يحصل النموذج تلقائياً على أدوات web_search/web_open كل
      جولة، وطلب البحث الصريح («ابحث» / search) يعمل دائماً بلا شرط. */
  webSearchEnabled: boolean
  /** مفتاح الأدوات العام (Settings → General → Tools): عند إطفائه لا تُعلن
      أي أدوات للنموذج (حتى مع @tools أو Web search) — للنماذج التي لا تدعم
      الأدوات مثل phi3.5 على Ollama. */
  toolsEnabled: boolean
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  voiceInputLang: 'chat-demo:voice-input-lang',
  thinking: 'chat-demo:thinking',
  botCharacter: 'chat-demo:bot-character',
  siderCollapsed: 'chat-demo:sider-collapsed',
  fontFamily: 'chat-demo:font-family',
  chatFontFamily: 'chat-demo:chat-font-family',
  codeFontFamily: 'chat-demo:code-font-family',
  fontSize: 'chat-demo:font-size',
  lineHeight: 'chat-demo:line-height',
  notifyTaskCompletion: 'chat-demo:notify-task-completion',
  avatar: 'chat-demo:avatar',
  displayName: 'chat-demo:display-name',
  autoSave: 'chat-demo:auto-save',
  browserNotifications: 'chat-demo:browser-notifications',
  density: 'chat-demo:density',
  soundEnabled: 'chat-demo:sound-enabled',
  soundVolume: 'chat-demo:sound-volume',
  soundSent: 'chat-demo:sound-sent',
  soundReply: 'chat-demo:sound-reply',
  soundError: 'chat-demo:sound-error',
  soundMode: 'chat-demo:sound-mode',
  reduceMotion: 'chat-demo:reduce-motion',
  replyStyle: 'chat-demo:reply-style',
  webSearchEnabled: 'chat-demo:web-search',
  toolsEnabled: 'chat-demo:tools-enabled',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
  }
}

export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => 'en-US'

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  if (saved === 'light' || saved === 'dark') {
    return saved
  }
  // v3.6.0 (أمر «إزالة soft theme بدقة عالية»): الثيم الناعم أُزيل من الجذور.
  // من اختاره سابقاً ينتقل تلقائياً إلى الداكن (عائلته) ويُثبَّت الاختيار
  // مرة واحدة كي لا يبقى مفتاح قديم في التخزين.
  if (saved === 'soft') {
    write(KEYS.themePreference, 'dark')
    return 'dark'
  }
  return 'system'
}

const initialVoiceInputLang = (): VoiceInputLang => {
  const saved = read(KEYS.voiceInputLang)
  return saved === 'ar' || saved === 'en' ? saved : 'auto'
}

/* v0.7.5 — «قفل الحركة من الجذور»: مفتاح Motion القديم أُزيل من الجذور —
   كل حركات النص تعمل دائماً (ومنظومة أيقونات Freehand Duotone صارت
   دائمة كذلك في v2.3). أي مفتاح motion محفوظ قديماً يُنظّف من التخزين. */
const purgeLegacyMotionKey = () => {
  try {
    localStorage.removeItem('chat-demo:motion')
  } catch {
    /* ignore */
  }
}

purgeLegacyMotionKey()


const initialFontFamily = (): FontFamilyChoice => {
  const saved = read(KEYS.fontFamily)
  return FONT_FAMILY_VALUES.includes(saved as FontFamilyChoice)
    ? (saved as FontFamilyChoice)
    :
      'geist'
}

const initialChatFontFamily = (): FontFamilyChoice | undefined => {
  const saved = read(KEYS.chatFontFamily)
  return FONT_FAMILY_VALUES.includes(saved as FontFamilyChoice)
    ? (saved as FontFamilyChoice)
    : undefined
}

const initialCodeFontFamily = (): CodeFontChoice => {
  const saved = read(KEYS.codeFontFamily)
  return CODE_FONT_VALUES.includes(saved as CodeFontChoice) ? (saved as CodeFontChoice) : 'mono'
}

const initialFontSize = (): number => {
  const saved = Number(read(KEYS.fontSize))
  return Number.isFinite(saved) && saved >= 14 && saved <= 19 ? Math.round(saved) : 16
}

const initialLineHeight = (): number => {
  const saved = Number(read(KEYS.lineHeight))
  return Number.isFinite(saved) && saved >= 1.4 && saved <= 2 ? Math.round(saved * 20) / 20 : 1.75
}

const initialSoundVolume = (): number => {
  const raw = read(KEYS.soundVolume)
  if (raw === null) {
    return 40
  }
  const saved = Number(raw)
  return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? Math.round(saved) : 40
}

const initialReplyStyle = (): ReplyStyle => {
  const saved = read(KEYS.replyStyle)
  return REPLY_STYLE_VALUES.includes(saved as ReplyStyle) ? (saved as ReplyStyle) : 'balanced'
}

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  voiceInputLang: initialVoiceInputLang(),
  // Thinking is OFF by default so the first visible token arrives as fast as
  // the model allows (reasoning tokens delay the visible answer). An explicit
  // stored "true" turns it on where the model supports it.
  thinking: read(KEYS.thinking) === 'true',
  botCharacter: (
    ['clover', 'pill', 'cloud', 'star'] as const
  ).includes(read(KEYS.botCharacter) as 'clover')
    ? (read(KEYS.botCharacter) as 'clover' | 'pill' | 'cloud' | 'star')
    : 'clover',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  fontFamily: initialFontFamily(),
  chatFontFamily: initialChatFontFamily(),
  codeFontFamily: initialCodeFontFamily(),
  fontSize: initialFontSize(),
  lineHeight: initialLineHeight(),
  notifyTaskCompletion: read(KEYS.notifyTaskCompletion) !== 'false',
  avatar: read(KEYS.avatar),
  displayName: read(KEYS.displayName),
  autoSave: read(KEYS.autoSave) !== 'false',
  browserNotifications: read(KEYS.browserNotifications) === 'true',
  density: read(KEYS.density) === 'compact' ? 'compact' : 'comfortable',
  soundEnabled: read(KEYS.soundEnabled) !== 'false',
  soundVolume: initialSoundVolume(),
  soundSent: read(KEYS.soundSent) !== 'false',
  soundReply: read(KEYS.soundReply) !== 'false',
  soundError: read(KEYS.soundError) !== 'false',
  soundMode: read(KEYS.soundMode) !== 'false',
  reduceMotion: read(KEYS.reduceMotion) === 'true',
  replyStyle: initialReplyStyle(),
  webSearchEnabled: read(KEYS.webSearchEnabled) === 'true',
  toolsEnabled: read(KEYS.toolsEnabled) !== 'false',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setVoiceInputLang = (voiceInputLang: VoiceInputLang) => {
  write(KEYS.voiceInputLang, voiceInputLang)
  useSettings.setState({ voiceInputLang })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setBotCharacter = (character: 'clover' | 'pill' | 'cloud' | 'star') => {
  write(KEYS.botCharacter, character)
  useSettings.setState({ botCharacter: character })
}

export const setReplyStyle = (replyStyle: ReplyStyle) => {
  write(KEYS.replyStyle, replyStyle)
  useSettings.setState({ replyStyle })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

/* v2.3 — تنظيف مفاتيح الإعدادات المزالة من الجذور: منظومة الأيقونات صارت
   Freehand Duotone دائماً، وخلفية التطبيق ولون التمييز صارت ثابتتين — أي
   مفتاح محفوظ قديماً يُنظّف من التخزين */
const purgeRemovedSettingsKeys = () => {
  try {
    localStorage.removeItem('chat-demo:accent')
    localStorage.removeItem('chat-demo:accent-color')
    localStorage.removeItem('chat-demo:icon-mood')
    localStorage.removeItem('chat-demo:background-style')
  } catch {
  }
}

purgeRemovedSettingsKeys()

export const setFontFamily = (fontFamily: FontFamilyChoice) => {
  write(KEYS.fontFamily, fontFamily)
  useSettings.setState({ fontFamily })
}

export const setChatFontFamily = (chatFontFamily: FontFamilyChoice | undefined) => {
  write(KEYS.chatFontFamily, chatFontFamily ?? null)
  useSettings.setState({ chatFontFamily })
}

export const setCodeFontFamily = (codeFontFamily: CodeFontChoice) => {
  write(KEYS.codeFontFamily, codeFontFamily)
  useSettings.setState({ codeFontFamily })
}

export const setFontSize = (fontSize: number) => {
  const clamped = Math.max(14, Math.min(19, Math.round(fontSize)))
  write(KEYS.fontSize, String(clamped))
  useSettings.setState({ fontSize: clamped })
}

export const setLineHeight = (lineHeight: number) => {
  const clamped = Math.max(1.4, Math.min(2, Math.round(lineHeight * 20) / 20))
  write(KEYS.lineHeight, String(clamped))
  useSettings.setState({ lineHeight: clamped })
}

export const setNotifyTaskCompletion = (enabled: boolean) => {
  write(KEYS.notifyTaskCompletion, String(enabled))
  useSettings.setState({ notifyTaskCompletion: enabled })
}

export const setAvatar = (avatar: string | null) => {
  write(KEYS.avatar, avatar)
  useSettings.setState({ avatar })
}

export const setDisplayName = (displayName: string | null) => {
  write(KEYS.displayName, displayName)
  useSettings.setState({ displayName })
}

export const setAutoSave = (autoSave: boolean) => {
  write(KEYS.autoSave, String(autoSave))
  if (!autoSave) {
    try {
      localStorage.removeItem('chat-demo:drafts-autosave')
    } catch {
    }
  }
  useSettings.setState({ autoSave })
}

export const setBrowserNotifications = (enabled: boolean) => {
  write(KEYS.browserNotifications, String(enabled))
  useSettings.setState({ browserNotifications: enabled })
}

export const setDensity = (density: Density) => {
  write(KEYS.density, density)
  useSettings.setState({ density })
}

export const autoSaveEnabled = (): boolean => useSettings.getState().autoSave

export const browserNotificationsEnabled = (): boolean =>
  useSettings.getState().browserNotifications && typeof Notification !== 'undefined' && Notification.permission === 'granted'

export const notifyTaskCompletion = (): boolean => useSettings.getState().notifyTaskCompletion

try {
  localStorage.removeItem('chat-demo:wallpaper')
} catch {
}
try {
  localStorage.removeItem('chat-demo:chat-tools')
} catch {
}
try {
  localStorage.removeItem('chat-demo:search')
} catch {
}
try {
  localStorage.removeItem('chat-demo:email')
  localStorage.removeItem('chat-demo:username')
} catch {
}

export const setSoundEnabled = (soundEnabled: boolean) => {
  write(KEYS.soundEnabled, String(soundEnabled))
  useSettings.setState({ soundEnabled })
}

export const setSoundVolume = (soundVolume: number) => {
  const clamped = Math.max(0, Math.min(100, Math.round(soundVolume)))
  write(KEYS.soundVolume, String(clamped))
  useSettings.setState({ soundVolume: clamped })
}

export const setSoundSent = (soundSent: boolean) => {
  write(KEYS.soundSent, String(soundSent))
  useSettings.setState({ soundSent })
}

export const setSoundReply = (soundReply: boolean) => {
  write(KEYS.soundReply, String(soundReply))
  useSettings.setState({ soundReply })
}

export const setSoundError = (soundError: boolean) => {
  write(KEYS.soundError, String(soundError))
  useSettings.setState({ soundError })
}

export const setSoundMode = (soundMode: boolean) => {
  write(KEYS.soundMode, String(soundMode))
  useSettings.setState({ soundMode })
}

/** v0.7.7 — مفتاح Reduce Motion الوحيد: يتحكم بكل الحركات في كل الأجهزة. */
export const setReduceMotion = (reduceMotion: boolean) => {
  write(KEYS.reduceMotion, String(reduceMotion))
  useSettings.setState({ reduceMotion })
}

/** v2.13 — مفتاح البحث الموحد (Settings → General → Web search). */
export const setWebSearchEnabled = (webSearchEnabled: boolean) => {
  write(KEYS.webSearchEnabled, String(webSearchEnabled))
  useSettings.setState({ webSearchEnabled })
}

export const webSearchAutoEnabled = (): boolean => useSettings.getState().webSearchEnabled

/** مفتاح الأدوات العام (Settings → General → Tools). */
export const setToolsEnabled = (toolsEnabled: boolean) => {
  write(KEYS.toolsEnabled, String(toolsEnabled))
  useSettings.setState({ toolsEnabled })
}
