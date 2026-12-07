import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
// v1.44.0（用户命令 «استعمل مكتبات رتقيه…انت ماتعود نرسم ايقونات»）：设置导航
// 图标全部改用 lucide-react 图标库（与欢迎页 / Composer 同一家族）。
import {
  BarChart3,
  Bell,
  Brain,
  Database,
  MonitorCog,
  Moon,
  Palette,
  Save,
  Server,
  Settings as SettingsIcon,
  Sparkles,
  User,
  Volume2,
} from 'lucide-react'
import { IconDownloadOutline16, IconUploadOutline14 } from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setAutoSave,
  setBrowserNotifications,
  setLocale,
  setLocation,
  setSoundEnabled,
  setThemePreference,
  setTtsVoice,
  useSettings,
} from '../../services/settings.js'
import { useTheme } from '../../app/theme.js'
import { OPENAI_VOICES, type TtsVoice } from '../../services/api/voices.js'
import { getSpeechStatus } from '../../services/api/speech.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
// v1.48.1：Theme 三选块不再挂在「通用」—— Dark Mode 干净行替代（AppearanceSettings
// 仍导出 Theme 供未来复用）；本页新增 DarkModeRow / FollowSystemRow / AutoSave /
// BrowserNotifications 四行统一 SettingRow 骨架。
import { AppearanceSettings } from './AppearanceSettings.js'
import { CustomInstructions } from './CustomInstructions.js'
import { MemoryStudio } from './MemoryStudio.js'
import { ProfileCard } from './ProfileCard.js'
import { ProviderCenter } from './ProviderCenter.js'
import { UsageIntelligence } from './UsageIntelligence.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗（v1.44.0 用户命令重组织，对齐 Claude / ChatGPT 的分组习惯）：
 * 「通用」「账户」「个性」「服务商」「外观」「记忆」「用量」「数据管理」。
 * - 服务商页：Agent Engine 折叠块整体移除（引擎常开、设置默认全启用且隐藏）；
 * - 个性（Personality）：定制指令独立成区（旧版挤在「账户」里）；
 * - 外观：动效 + 字体 + 声音（声音从「通用」迁来）—— 见 AppearanceSettings；
 * - 通用：主题（v1.45.0 用户命令回到原位）/ 语言 / 朗读音色 / 位置。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方。
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  return open ? <SettingsContent /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <SettingsIcon size={16} strokeWidth={1.8} />,
  },
  {
    value: 'profile',
    label: 'settingsSectionAccount',
    icon: <User size={16} strokeWidth={1.8} />,
  },
  {
    // v1.44.0：个性（定制指令）独立成区 —— 用户命令 «افصل و صلح تصميم Personality وحده»
    value: 'personality',
    label: 'settingsSectionPersonality',
    icon: <Sparkles size={16} strokeWidth={1.8} />,
  },
  {
    value: 'providers',
    label: 'settingDialogAsideProvidersOptionLabel',
    icon: <Server size={16} strokeWidth={1.8} />,
  },
  {
    value: 'appearance',
    label: 'settingDialogAsideAppearanceOptionLabel',
    icon: <Palette size={16} strokeWidth={1.8} />,
  },
  {
    value: 'memory',
    label: 'settingDialogAsideMemoryOptionLabel',
    icon: <Brain size={16} strokeWidth={1.8} />,
  },
  {
    value: 'usage',
    label: 'settingDialogAsideUsageOptionLabel',
    icon: <BarChart3 size={16} strokeWidth={1.8} />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <Database size={16} strokeWidth={1.8} /> },
]

const SettingsContent = () => {
  const t = useTranslate()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'general' ? (
            <>
              {/* v1.48.1（用户命令 «إصلاح تصميم Dark Mode ليكون صفاً نظيفاً: أيقونة
                  عنوان وصف زر + إضافة Auto-Save و إشعارات المتصفح»）：
                  Dark Mode / Follow system / Auto-save / Browser notifications
                  四个干净行（图标+标题+描述+右端开关）—— 主题三选块退役；
                  语言 / 朗读音色 / 位置保持原位。 */}
              <DarkModeRow />
              <FollowSystemRow />
              {/* v1.58.0（用户命令 «ايقونة صوت تلك … اعملها زر تفعيل مثل موجودين في
                  general … غير مكانها لي general»）：声音开关从输入行迁居「通用」——
                  与 Dark mode / Auto-save 同一 SettingRow 骨架（图标+标题+描述+右端
                  Switch），输入行不再有喇叭钮。 */}
              <SoundRow />
              <AutoSaveRow />
              <BrowserNotificationsRow />
              <LocaleSetting />
              <TtsVoiceSetting />
              <LocationSetting />
            </>
          ) : null}
          {section === 'profile' ? (
            // v1.44.0：账户只留个人资料卡（头像 / 显示名）—— 定制指令迁往「个性」
            <ProfileCard />
          ) : null}
          {section === 'personality' ? <CustomInstructions /> : null}
          {section === 'providers' ? (
            // v1.44.0（用户命令 «زيلها مش مكانه»）：Agent Engine 折叠块整体移除 ——
            // 引擎常开、默认设置全启用（engineSettings DEFAULTS），不再出现在服务商页
            <ProviderCenter />
          ) : null}
          {section === 'appearance' ? <AppearanceSettings /> : null}
          {section === 'memory' ? <MemoryStudio /> : null}
          {section === 'usage' ? <UsageIntelligence /> : null}
          {section === 'data' ? (
            <>
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
            </>
          ) : null}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

/** v1.48.1 通用设置四个干净行（用户命令 «صف نظيف: أيقونة، عنوان، وصف، زر تبديل»）。
 *  统一 SettingRow 骨架：图标盒 + 标题 + 小灰描述 + 右端 Switch，全行垂直居中。 */
const SettingRow = ({
  Icon,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  Icon: typeof Moon
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) => (
  <div className={clsx(styles.cell, styles.row, styles.settingRow)}>
    <span className={styles.rowIcon} aria-hidden>
      <Icon size={16} strokeWidth={1.8} />
    </span>
    <div className={styles.text}>
      <div className={styles.label}>{label}</div>
      <div className={styles.description}>{description}</div>
    </div>
    <span className={styles.rowSwitch}>
      <Switch checked={checked} disabled={disabled} onChange={onChange} label={label} />
    </span>
  </div>
)

/** Dark mode：开关即真源 —— ON = 深色，OFF = 浅色；跟随系统时显示解析后的实际主题 */
const DarkModeRow = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const theme = useTheme()
  return (
    <SettingRow
      Icon={Moon}
      label={t('darkModeLabel')}
      description={t('darkModeDesc')}
      checked={themePreference === 'system' ? theme === 'dark' : themePreference === 'dark'}
      onChange={(value) => setThemePreference(value ? 'dark' : 'light')}
    />
  )
}

/** Follow system：ON = 跟随设备主题（Dark mode 行只读展示解析值）；OFF = 手动档 */
const FollowSystemRow = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const theme = useTheme()
  return (
    <SettingRow
      Icon={MonitorCog}
      label={t('followSystemLabel')}
      description={t('followSystemDesc')}
      checked={themePreference === 'system'}
      onChange={(value) => setThemePreference(value ? 'system' : theme === 'dark' ? 'dark' : 'light')}
    />
  )
}

/** v1.58.0：声音开关（Sound）—— 任务完成提示音的全局开关，从输入行喇叭钮
 *  迁居「通用」（用户命令：与 Dark mode / Auto-save 同款干净行）。 */
const SoundRow = () => {
  const t = useTranslate()
  const soundEnabled = useSettings((state) => state.soundEnabled)
  return (
    <SettingRow
      Icon={Volume2}
      label={t('soundLabel')}
      description={t('soundDesc')}
      checked={soundEnabled}
      onChange={setSoundEnabled}
    />
  )
}

/** Auto-save：输入框草稿自动保存本机（刷新/返回自动恢复 —— drafts.ts 消费该开关） */
const AutoSaveRow = () => {
  const t = useTranslate()
  const autoSave = useSettings((state) => state.autoSave)
  return (
    <SettingRow
      Icon={Save}
      label={t('autoSaveLabel')}
      description={t('autoSaveDesc')}
      checked={autoSave}
      onChange={setAutoSave}
    />
  )
}

/** Browser notifications：任务完成的系统级通知 —— 开启时申请权限，被拒则诚实提示 */
const BrowserNotificationsRow = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.browserNotifications)
  const permissionDenied =
    typeof Notification !== 'undefined' && Notification.permission === 'denied'
  return (
    <SettingRow
      Icon={Bell}
      label={t('browserNotificationsLabel')}
      description={permissionDenied ? t('browserNotificationsDenied') : t('browserNotificationsDesc')}
      checked={enabled}
      onChange={(value) => {
        if (!value) {
          setBrowserNotifications(false)
          return
        }
        if (typeof Notification === 'undefined') {
          showToast({ key: 'browserNotificationsDenied', type: 'error' })
          return
        }
        if (Notification.permission === 'granted') {
          setBrowserNotifications(true)
          showToast({ key: 'browserNotificationsOnToast' })
          return
        }
        void Notification.requestPermission().then((permission) => {
          if (permission === 'granted') {
            setBrowserNotifications(true)
            showToast({ key: 'browserNotificationsOnToast' })
          } else {
            showToast({ key: 'browserNotificationsDenied', type: 'error' })
          }
        })
      }}
    />
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

const VOICE_LABELS: Record<TtsVoice, TranslationKey> = {
  stella: 'settingsTtsVoiceStella',
  tide: 'settingsTtsVoiceTide',
  alloy: 'settingsTtsVoiceAlloy',
  echo: 'settingsTtsVoiceEcho',
  fable: 'settingsTtsVoiceFable',
  onyx: 'settingsTtsVoiceOnyx',
  nova: 'settingsTtsVoiceNova',
  shimmer: 'settingsTtsVoiceShimmer',
}

/**
 * 朗读音色：跟随当前激活的服务商（DeepSeek 专有声色 / OpenAI 兼容声色），
 * 展示自动发现的语音模型（同一个 API Key，无需额外配置）。
 * v1.10.0（用户命令）：「自动朗读新回复」开关从设置界面移除。
 */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  const status = getSpeechStatus()
  const voices = OPENAI_VOICES
  const options = voices.map((voice) => ({ value: voice, label: t(VOICE_LABELS[voice]) }))
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      description={t('settingsTtsVoiceProviderNote', { name: status.providerName })}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={voices.includes(ttsVoice) ? ttsVoice : voices[0]}
          options={options}
          onChange={setTtsVoice}
        />
      }
    />
  )
}


/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}



/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setBusy(true)
    setStatus(null)
    try {
      const count = await importHistory(file)
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  return { file, busy, status, select: setFile, cancel: () => setFile(null), confirm }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <SettingCell
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <IconUploadOutline14 />
            {t('upload')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
