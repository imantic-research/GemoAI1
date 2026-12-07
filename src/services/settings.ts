import { create } from 'zustand'
import { DEEPSEEK_VOICES, OPENAI_VOICES, type TtsVoice } from './api/voices.js'
import { normalizeLocation, type UserLocation } from './location.js'
// v1.40.0：Wallpaper Studio 整体移除（用户命令）—— wallpapers.ts 及其入口一并删除

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/**
 * 动效总开关（v1.5.0 用户命令「زر عادي يا شغل يا طفي」）：二元 ——
 * 'on' = 全站所有动画全开（时间线加载器、过渡、流式效果、页面入场……）；
 * 'off' = 全站所有动画即刻全停。旧五档（full/normal/fast/slow/off）按
 *  明确映射迁移：off → off，其余全部 → on（用户要的是「要么全动要么全停」）。
 */
export type MotionSpeed = 'on' | 'off'

/** v1.48.1 Interface Density：消息间距档位 */
export type Density = 'comfortable' | 'compact'
/** v1.48.1 Background：应用画布背景风格 */
export type BackgroundStyle = 'solid' | 'gradient' | 'glow'
/** v1.48.1 Accent Color：应用主色 */
export type AccentColor = 'blue' | 'purple' | 'green' | 'red'

/** 正文字体族选择；内置字体随构建分发（fonts.css） */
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

/** 代码字体族选择 */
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

/**
 * 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、深度思考开关、
 * 侧边栏收起状态，以及外观（主题色、动效、排版）与通知偏好。
 *
 * v1.2.1（根因修复）：全局「智能搜索」开关已彻底移除 —— 它是「打一句「هلا」
 * 也自动开跑 Deep Research」的元凶：旧版本写入的 'chat-demo:search' 键盘踞
 * localStorage（新版 UI 没有写入方、也无法关闭），createReply 每条消息照读，
 * 于是每条消息都被静默劫持成全场深度研究。联网研究现在只有两个入口：
 * 显式 @deepresearch / @research / @web（或工具面板芯片），以及 Agent 会话中
 * 命中真实搜索关键词的意图检测 —— 与用户手打的字面意图严格一致。
 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  /** 自动朗读：回复完成后在后台自动播放语音（当前服务商的 TTS，同一 API Key） */
  autoReadAloud: boolean
  thinking: boolean
  /* v1.0.6（用户拍板）：普通对话不再有独立工具开关 —— 聊天与 Agent 同一系统，
     工具默认可用（权限仍由 Allow/Auto/Ask 把关）。历史 chat-tools 键在启动时清除。 */
  /** Bot 化身角色（Animated AI Avatar）：三叶草 / 胶囊 / 云朵 / 星星 */
  botCharacter: 'clover' | 'pill' | 'cloud' | 'star'
  siderCollapsed: boolean
  /** Motion Studio：过渡动画档位 */
  motion: MotionSpeed
  /** Typography Studio：正文字体族 */
  fontFamily: FontFamilyChoice
  /** Typography Studio：会话正文字体族；undefined 跟随界面字体 */
  chatFontFamily?: FontFamilyChoice
  /** Typography Studio：代码字体族 */
  codeFontFamily: CodeFontChoice
  /** Typography Studio：正文基准字号（px，14–19） */
  fontSize: number
  /** Typography Studio：正文行高倍数（1.4–2.0） */
  lineHeight: number
  /** 任务完成通知（回答结束时推送到通知中心） */
  notifyTaskCompletion: boolean
  /** v1.40.0：wallpaper 已移除 —— 历史键在启动迁移中清除 */
  /** v1.0.7 Image Router：独立图像生成服务商；null = 跟随聊天服务商自动发现 */
  imageProviderId: string | null
  /** v1.0.7 Image Router：该服务商下的图像模型 id；null = 自动挑选（isImageModel） */
  imageModelId: string | null
  /** 用户头像（data URL，本地保存；登录后作为覆盖 Firebase 头像的本地偏好） */
  avatar: string | null
  /** 用户显示名（本地偏好；登录后由 Firebase profile 同源接管） */
  displayName: string | null
  /** v1.48.2：假邮箱/假用户名字段已从根删除 —— Email 直读 Firebase 账户
   *  （ProfileCard），本机不再存任何非真实邮箱；username 用户明确不要。 */
  /** v1.48.1 Auto-Save：输入框草稿自动保存本机（刷新后恢复） */
  autoSave: boolean
  /** v1.48.1 Browser Notifications：任务完成时发系统级浏览器通知（后台标签可见） */
  browserNotifications: boolean
  /** v1.48.1 Interface Density：消息间距档位（comfortable 舒适 / compact 紧凑） */
  density: Density
  /** v1.48.1 Background：应用画布背景风格（solid 纯色 / gradient 渐变 / glow 光晕） */
  backgroundStyle: BackgroundStyle
  /** v1.48.1 Accent Color：应用主色（blue 默认 / purple / green / red） */
  accent: AccentColor
  /** Feedback Studio：声音效果总开关 */
  soundEnabled: boolean
  /** Feedback Studio：音量（0-100） */
  soundVolume: number
  /** Feedback Studio：发送提示音 */
  soundSent: boolean
  /** Feedback Studio：回答完成提示音 */
  soundReply: boolean
  /** Feedback Studio：错误提示音 */
  soundError: boolean
  /** v1.0.7 Feedback Studio：模式切换（Agent 开/关）提示音 */
  soundMode: boolean
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  autoReadAloud: 'chat-demo:auto-read-aloud',
  thinking: 'chat-demo:thinking',
  botCharacter: 'chat-demo:bot-character',
  siderCollapsed: 'chat-demo:sider-collapsed',
  motion: 'chat-demo:motion',
  fontFamily: 'chat-demo:font-family',
  chatFontFamily: 'chat-demo:chat-font-family',
  codeFontFamily: 'chat-demo:code-font-family',
  fontSize: 'chat-demo:font-size',
  lineHeight: 'chat-demo:line-height',
  notifyTaskCompletion: 'chat-demo:notify-task-completion',
  imageProviderId: 'chat-demo:image-provider',
  imageModelId: 'chat-demo:image-model',
  avatar: 'chat-demo:avatar',
  displayName: 'chat-demo:display-name',
  // v1.48.2：chat-demo:email / chat-demo:username 退役 —— 启动迁移统一清除
  autoSave: 'chat-demo:auto-save',
  browserNotifications: 'chat-demo:browser-notifications',
  density: 'chat-demo:density',
  backgroundStyle: 'chat-demo:background-style',
  accent: 'chat-demo:accent-color',
  soundEnabled: 'chat-demo:sound-enabled',
  soundVolume: 'chat-demo:sound-volume',
  soundSent: 'chat-demo:sound-sent',
  soundReply: 'chat-demo:sound-reply',
  soundError: 'chat-demo:sound-error',
  soundMode: 'chat-demo:sound-mode',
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
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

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

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星）；校验兼容 OpenAI 音色 */
const VOICE_VALUES: readonly TtsVoice[] = [...DEEPSEEK_VOICES, ...OPENAI_VOICES]
const initialTtsVoice = (): TtsVoice => {
  const saved = read(KEYS.ttsVoice) as TtsVoice | null
  return saved && VOICE_VALUES.includes(saved) ? saved : 'stella'
}

/** Motion Studio：全站动画总开关（v1.5.0 二元化） */
const initialMotion = (): MotionSpeed => {
  const saved = read(KEYS.motion)
  // v1.5.0 二元迁移：'off' 保留（用户显式关过动画），其余旧档位
  // （full / normal / fast / slow）一律 → 'on' —— 全开语义与旧默认一致。
  const migrated: MotionSpeed = saved === 'off' ? 'off' : 'on'
  // 规范化写回：localStorage 里不再留存旧档位值（读一次即可见即所得）
  if (saved !== migrated) {
    write(KEYS.motion, migrated)
  }
  return migrated
}

const initialFontFamily = (): FontFamilyChoice => {
  const saved = read(KEYS.fontFamily)
  return FONT_FAMILY_VALUES.includes(saved as FontFamilyChoice)
    ? (saved as FontFamilyChoice)
    : // v1.49.0（用户命令 «خلي في تطبيق يصير خط افتراضي لموقع هو Geist»）：
      // 默认字体 = Geist —— Vercel 同款几何无衬线（fonts.css @font-face +
      // assets/geist.woff2 本地打包）成为全站实际渲染字体；会话正文未单独
      // 选择时跟随界面字体。用户已保存的字体选择永远优先（不覆盖用户决策）。
      'geist'
}

/** 会话正文字体；未保存时跟随界面字体（undefined） */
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

/** 正文基准字号，范围外回到默认 16 */
const initialFontSize = (): number => {
  const saved = Number(read(KEYS.fontSize))
  return Number.isFinite(saved) && saved >= 14 && saved <= 19 ? Math.round(saved) : 16
}

const initialLineHeight = (): number => {
  const saved = Number(read(KEYS.lineHeight))
  return Number.isFinite(saved) && saved >= 1.4 && saved <= 2 ? Math.round(saved * 20) / 20 : 1.75
}

/** 音量（0-100），范围外回到默认 40 */
const initialSoundVolume = (): number => {
  const raw = read(KEYS.soundVolume)
  if (raw === null) {
    return 40
  }
  const saved = Number(raw)
  return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? Math.round(saved) : 40
}

/* v1.40.0：壁纸目录已移除 —— 不再读取 wallpapers.ts */

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  autoReadAloud: read(KEYS.autoReadAloud) === 'true',
  thinking: read(KEYS.thinking) === 'true',
  botCharacter: (
    ['clover', 'pill', 'cloud', 'star'] as const
  ).includes(read(KEYS.botCharacter) as 'clover')
    ? (read(KEYS.botCharacter) as 'clover' | 'pill' | 'cloud' | 'star')
    : 'clover',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  motion: initialMotion(),
  fontFamily: initialFontFamily(),
  chatFontFamily: initialChatFontFamily(),
  codeFontFamily: initialCodeFontFamily(),
  fontSize: initialFontSize(),
  lineHeight: initialLineHeight(),
  notifyTaskCompletion: read(KEYS.notifyTaskCompletion) !== 'false',
  imageProviderId: read(KEYS.imageProviderId),
  imageModelId: read(KEYS.imageModelId),
  avatar: read(KEYS.avatar),
  displayName: read(KEYS.displayName),
  // v1.48.1：Auto-Save 默认开启（与既有「会话即写即存」行为一致）
  autoSave: read(KEYS.autoSave) !== 'false',
  browserNotifications: read(KEYS.browserNotifications) === 'true',
  density: read(KEYS.density) === 'compact' ? 'compact' : 'comfortable',
  backgroundStyle: (['solid', 'gradient', 'glow'] as const).includes(
    read(KEYS.backgroundStyle) as 'solid'
  )
    ? (read(KEYS.backgroundStyle) as 'solid' | 'gradient' | 'glow')
    : 'solid',
  accent: (['blue', 'purple', 'green', 'red'] as const).includes(read(KEYS.accent) as 'blue')
    ? (read(KEYS.accent) as 'blue' | 'purple' | 'green' | 'red')
    : 'blue',
  // v1.50.0（用户命令 «خليه sounds في إفتراضي شغال»）：默认开启 —— 未存过设置
  // 的用户开箱即有轻反馈音；明确关过（false）的用户保持关闭。
  soundEnabled: read(KEYS.soundEnabled) !== 'false',
  soundVolume: initialSoundVolume(),
  soundSent: read(KEYS.soundSent) !== 'false',
  soundReply: read(KEYS.soundReply) !== 'false',
  soundError: read(KEYS.soundError) !== 'false',
  soundMode: read(KEYS.soundMode) !== 'false',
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

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

/** 自动朗读新回复（后台常读） */
export const setAutoReadAloud = (autoReadAloud: boolean) => {
  write(KEYS.autoReadAloud, String(autoReadAloud))
  useSettings.setState({ autoReadAloud })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

/* v1.2.1：setSearch 已删除 —— 全局搜索开关随 zombie 键一并退场（见文件头）。 */

/** Bot 化身角色 */
export const setBotCharacter = (character: 'clover' | 'pill' | 'cloud' | 'star') => {
  write(KEYS.botCharacter, character)
  useSettings.setState({ botCharacter: character })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

/** v9.5.1：Theme Builder 已移除 —— 清掉历史遗留的 accent 键，
 *  否则旧值会继续以行内样式覆盖主题变量（「选的主题和看到的不一样」的根因） */
const removeLegacyAccentKey = () => {
  try {
    localStorage.removeItem('chat-demo:accent')
  } catch {
    // 存储不可用时忽略
  }
}

export const setMotion = (motion: MotionSpeed) => {
  write(KEYS.motion, motion)
  useSettings.setState({ motion })
}

export const setFontFamily = (fontFamily: FontFamilyChoice) => {
  write(KEYS.fontFamily, fontFamily)
  useSettings.setState({ fontFamily })
}

/** 会话正文字体；undefined 恢复「跟随界面字体」 */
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

/** v1.40.0：setWallpaper 已删除（Wallpaper Studio 整体退场） */

/** v1.0.7 Image Router：独立图像服务商 + 模型；两者都 null 恢复「跟随聊天服务商」 */
export const setImageGenTarget = (imageProviderId: string | null, imageModelId: string | null) => {
  write(KEYS.imageProviderId, imageProviderId)
  write(KEYS.imageModelId, imageModelId)
  useSettings.setState({ imageProviderId, imageModelId })
}

/** 用户头像（data URL） */
export const setAvatar = (avatar: string | null) => {
  write(KEYS.avatar, avatar)
  useSettings.setState({ avatar })
}

export const setDisplayName = (displayName: string | null) => {
  write(KEYS.displayName, displayName)
  useSettings.setState({ displayName })
}

/** v1.48.2：setEmail / setUsername 已从根删除 —— Email 直读 Firebase 账户，
 *  username 用户明确不需要；本机不再保存任何虚假身份字段。 */

/** v1.48.1 Auto-Save：草稿自动保存总开关。关闭 = 隐私意图 —— 立即清掉已存的
 *  草稿文本（不然「关了还留着」违背开关的语义），并停止未来的写盘。 */
export const setAutoSave = (autoSave: boolean) => {
  write(KEYS.autoSave, String(autoSave))
  if (!autoSave) {
    try {
      localStorage.removeItem('chat-demo:drafts-autosave')
    } catch {
      // 存储不可用时忽略
    }
  }
  useSettings.setState({ autoSave })
}

/** v1.48.1 Browser Notifications：系统级通知开关（权限申请由设置 UI 负责） */
export const setBrowserNotifications = (enabled: boolean) => {
  write(KEYS.browserNotifications, String(enabled))
  useSettings.setState({ browserNotifications: enabled })
}

/** v1.48.1 Interface Density：消息间距档位 */
export const setDensity = (density: Density) => {
  write(KEYS.density, density)
  useSettings.setState({ density })
}

/** v1.48.1 Background：应用画布背景风格 */
export const setBackgroundStyle = (backgroundStyle: BackgroundStyle) => {
  write(KEYS.backgroundStyle, backgroundStyle)
  useSettings.setState({ backgroundStyle })
}

/** v1.48.1 Accent Color：应用主色 */
export const setAccent = (accent: AccentColor) => {
  write(KEYS.accent, accent)
  useSettings.setState({ accent })
}

/** Auto-Save 开关的命令式读取（drafts 持久化等非响应式位置用） */
export const autoSaveEnabled = (): boolean => useSettings.getState().autoSave

/** Browser Notifications 开关的命令式读取（通知服务等非响应式位置用） */
export const browserNotificationsEnabled = (): boolean =>
  useSettings.getState().browserNotifications && typeof Notification !== 'undefined' && Notification.permission === 'granted'

/** 通知中心读取的开关函数：是否推送任务完成通知 */
export const notifyTaskCompletion = (): boolean => useSettings.getState().notifyTaskCompletion

// ---------- 启动迁移 ----------
removeLegacyAccentKey()
// v1.48.1：旧「chat-demo:accent」键是任意 CSS 字符串（Theme Builder 时代遗留），
// 新 Accent Color 是受控枚举（blue/purple/green/red），键名不同（accent-color），
// 旧键继续清除防串扰。
try {
  localStorage.removeItem('chat-demo:accent-color')
} catch {
  // 存储不可用时忽略
}
// v1.40.0：Wallpaper Studio 退场 —— 历史键与残留选择一并清除
try {
  localStorage.removeItem('chat-demo:wallpaper')
} catch {
  // 存储不可用时忽略
}
// v1.0.6：普通对话工具开关已并入「默认可用」的单系统 —— 清掉历史键，防止旧值复活
try {
  localStorage.removeItem('chat-demo:chat-tools')
} catch {
  // 存储不可用时忽略
}
// v1.2.1 根因修复：旧版本写入的「智能搜索」键永久盘踞，而新 UI 没有它的开关 ——
// 旧值 'true' 会让 createReply 把每条消息（包括「هلا」这种纯打招呼）静默劫持成
// 全场 Deep Research。启动即清除，联网研究只走显式指令 / Agent 真实意图两条路。
try {
  localStorage.removeItem('chat-demo:search')
} catch {
  // 存储不可用时忽略
}
// v1.48.2：假身份字段退役 —— 本机存的 email/username 不再被任何 UI 读取
// （Email 直读 Firebase 账户），启动即清除，不留误导性的旧值。
try {
  localStorage.removeItem('chat-demo:email')
  localStorage.removeItem('chat-demo:username')
} catch {
  // 存储不可用时忽略
}

// ---------- Feedback Studio：声音反馈 ----------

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
