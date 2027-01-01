import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
import { X, ChevronLeft, ChevronRight } from '../base/lucideMood.js'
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
  setLocation,
  setSoundEnabled,
  setToolsEnabled,
  setVoiceInputLang,
  setWebSearchEnabled,
  useSettings,
  type VoiceInputLang,
} from '../../services/settings.js'
import { usePageNav, openPage } from '../../services/nav.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { AppearanceSettings } from './AppearanceSettings.js'
import { ChatSearch } from './ChatSearch.js'
import { CustomInstructions } from './CustomInstructions.js'
import { MemoryStudio } from './MemoryStudio.js'
import { ProfileCard } from './ProfileCard.js'
import { PromptLibrary } from './PromptLibrary.js'
import { ProviderCenter } from './ProviderCenter.js'
import { UsageIntelligence } from './UsageIntelligence.js'
import { applySettingsSection, closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import { replacePath, setActiveSettingsSection } from '../../services/nav.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { signInAvailable } from '../../services/auth/firebase.js'
import { useAuth } from '../../services/auth/store.js'
import styles from './Settings.module.css'

/**
 * الجولة 7 — الإعدادات صفحة كاملة داخل منطقة المحتوى (لا نافذة منبثقة):
 * رأس بعنوان وزر إغلاق + عمود جانبي للأقسام + لوحة المحتوى، وبنفس أقسام
 * النافذة القديمة الثمانية. تُعرض عندما page === 'settings' في usePageNav.
 */
export const SettingsPage = () => {
  const page = usePageNav((state) => state.page)
  return page === 'settings' ? <SettingsContent /> : null
}

/* v2.22 — نمط Mistral / DeepSeek / OpenAI: عناصر التنقل نص فقط، بلا أيقونات. */
const sections: { value: SettingsSection; label: TranslationKey }[] = [
  { value: 'general', label: 'settingDialogAsideGeneralOptionLabel' },
  { value: 'profile', label: 'settingsSectionAccount' },
  { value: 'personality', label: 'settingsSectionPersonality' },
  { value: 'prompts', label: 'promptsTitle' },
  { value: 'providers', label: 'settingDialogAsideProvidersOptionLabel' },
  { value: 'appearance', label: 'settingDialogAsideAppearanceOptionLabel' },
  { value: 'memory', label: 'settingDialogAsideMemoryOptionLabel' },
  { value: 'usage', label: 'settingDialogAsideUsageOptionLabel' },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel' },
]

const SettingsContent = () => {
  const t = useTranslate()
  // update-r6 (أمر «صفحة settings على الهاتف والأيفون حجمها كبير — أعِدها بتصميم
  // دقيق معروف ومستعمل عالمياً»): نمط إعدادات iOS/ChatGPT المعروف — قائمة
  // أقسام مكدّسة (صف لكل قسم + سهم) في الشاشة الأولى، ثم شاشة القسم مع
  // زر عودة. لا شرائح أفقية مقصوصة عند الحافة، ولا عمود جانبي يضغط الصفحة.
  const isMobile = useIsMobile()
  // الجولة 13 — القسم يُقرأ من المخزن مباشرة (مصدر واحد للحقيقة): كان نسخاً
  // محلياً يُهيّأ مرة واحدة، فكان openSettings('providers') من ensureApiKey أو
  // قائمة الحساب لا يغيّر شيئاً إذا كانت صفحة الإعدادات مفتوحة أصلاً على قسم آخر
  const section = useSettingsDialog((state) => state.section)
  const user = useAuth((state) => state.user)
  const [mobileView, setMobileView] = useState<'list' | 'detail'>(
    isMobile && section === 'general' ? 'list' : 'detail'
  )
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory

  const openSection = (item: { value: SettingsSection; label: TranslationKey }) => {
    applySettingsSection(item.value)
    setActiveSettingsSection(item.value)
    replacePath(
      item.value === 'general'
        ? '/settings'
        : `/settings/${item.value === 'profile' ? 'account' : item.value}`
    )
    if (isMobile) {
      setMobileView('detail')
    }
  }

  const showList = isMobile && mobileView === 'list'

  return (
    <>
      <div className={styles.page}>
        <div className={styles.pageHead}>
          <h1 className={styles.pageTitle}>{t('settings')}</h1>
          <button
            type="button"
            className={styles.pageClose}
            aria-label={t('cancel')}
            onClick={() => {
              if (!historyDelete.busy) {
                closeSettings()
              }
            }}
          >
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>
        <div className={styles.pageBody}>
          {showList ? (
            <div role="list" aria-label={t('settings')} className={clsx(styles.mobileList, styles.mobileListEnter)}>
              {sections.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  role="listitem"
                  className={styles.mobileRow}
                  onClick={() => openSection(item)}
                >
                  <span className={styles.mobileRowLabel}>{t(item.label)}</span>
                  <span className={styles.mobileRowChevron} aria-hidden>
                    <ChevronRight size={16} strokeWidth={1.8} />
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className={clsx(styles.detailWrap, isMobile && styles.mobileDetailEnter)}>
              {isMobile ? (
                <button type="button" className={styles.mobileBack} onClick={() => setMobileView('list')}>
                  <ChevronLeft size={16} strokeWidth={1.9} />
                  <span>{t('settings')}</span>
                </button>
              ) : (
                <div role="tablist" className={clsx(styles.navigation, styles.pageNav)}>
                  {sections.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      role="tab"
                      aria-selected={section === item.value}
                      className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
                      onClick={() => openSection(item)}
                    >
                      {t(item.label)}
                    </button>
                  ))}
                </div>
              )}
              <div
                key={section}
                role="tabpanel"
                className={clsx(styles.content, styles.pageContent, styles.sectionEnter)}
              >
            {section === 'general' ? (
              <div className={styles.narrowSection}>
                <div className={styles.groupLabel}>{t('settingsGroupBehavior')}</div>
                <div className={styles.settingsCard}>
                  <WebSearchRow />
                  <ToolsRow />
                  <SoundRow />
                  <AutoSaveRow />
                  <BrowserNotificationsRow />
                  <EvolutionRow />
                </div>
                <div className={styles.groupLabel}>{t('settingsGroupInputRegion')}</div>
                <div className={styles.settingsCard}>
                  <VoiceInputLangSetting />
                  <LocationSetting />
                </div>
              </div>
            ) : null}
          {section === 'profile' ? (
            <div className={styles.narrowSection}>
            {user ? (
              <ProfileCard />
            ) : signInAvailable() ? (
              <div className={styles.accountGate}>
                <div className={styles.accountGateTitle}>{t('settingsAccountSigninTitle')}</div>
                <p className={styles.accountGateText}>{t('settingsAccountSigninText')}</p>
                <Button variant="primary" size="m" onClick={() => openSignIn('signin')}>
                  {t('settingsAccountSigninAction')}
                </Button>
              </div>
            ) : (
              /* v3.9 — local guest mode: this deployment runs without accounts, so
                 the gate becomes an honest guest card with no sign-in button. */
              <div className={styles.accountGate}>
                <div className={styles.accountGateTitle}>{t('guestCardTitle')}</div>
                <p className={styles.accountGateText}>{t('guestCardBody')}</p>
              </div>
            )}
            </div>
          ) : null}
          {section === 'personality' ? (
            <div className={styles.narrowSection}>
              <CustomInstructions />
            </div>
          ) : null}
          {section === 'prompts' ? (
            <div className={styles.narrowSection}>
              <PromptLibrary />
            </div>
          ) : null}
          {section === 'providers' ? (
            <ProviderCenter />
          ) : null}
          {section === 'appearance' ? (
            <div className={styles.narrowSection}>
              <AppearanceSettings />
            </div>
          ) : null}
          {section === 'memory' ? <MemoryStudio /> : null}
          {section === 'usage' ? <UsageIntelligence /> : null}
          {section === 'data' ? (
            <div className={styles.narrowSection}>
              {/* v0.7.1 — بحث حقيقي في بيانات المحادثات داخل صفحة Data */}
              <ChatSearch />
              <div className={styles.settingsCard}>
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
              </div>
              <div className={styles.dataLegalRow}>
                <button type="button" className={styles.dataLegalLink} onClick={() => openPage('help')}>
                  {t('welcomeFooterHelp')}
                </button>
                <span className={styles.dataLegalDot} aria-hidden>·</span>
                <button type="button" className={styles.dataLegalLink} onClick={() => openPage('terms')}>
                  {t('welcomeFooterTerms')}
                </button>
                <span className={styles.dataLegalDot} aria-hidden>·</span>
                <button type="button" className={styles.dataLegalLink} onClick={() => openPage('privacy')}>
                  {t('welcomeFooterPrivacy')}
                </button>
              </div>
            </div>
          ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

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

/* v2.22 — نمط Mistral / DeepSeek / OpenAI: صف الخيار نص فقط (عنوان + وصف)
 * والمفتاح في الطرف — بلا أيقونة إطلاقاً. */
const SettingRow = ({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) => (
  <div className={clsx(styles.cell, styles.row, styles.settingRow)}>
    <div className={styles.text}>
      <div className={styles.label}>{label}</div>
      <div className={styles.description}>{description}</div>
    </div>
    <span className={styles.rowSwitch}>
      <Switch checked={checked} disabled={disabled} onChange={onChange} label={label} />
    </span>
  </div>
)

const WebSearchRow = () => {
  const t = useTranslate()
  const webSearchEnabled = useSettings((state) => state.webSearchEnabled)
  return (
    <SettingRow
      label={t('settingsWebSearchLabel')}
      description={t('settingsWebSearchDesc')}
      checked={webSearchEnabled}
      onChange={setWebSearchEnabled}
    />
  )
}

const ToolsRow = () => {
  const t = useTranslate()
  const toolsEnabled = useSettings((state) => state.toolsEnabled)
  return (
    <SettingRow
      label={t('settingsToolsLabel')}
      description={t('settingsToolsDesc')}
      checked={toolsEnabled}
      onChange={setToolsEnabled}
    />
  )
}

const SoundRow = () => {
  const t = useTranslate()
  const soundEnabled = useSettings((state) => state.soundEnabled)
  return (
    <SettingRow
      label={t('soundLabel')}
      description={t('soundDesc')}
      checked={soundEnabled}
      onChange={setSoundEnabled}
    />
  )
}

const AutoSaveRow = () => {
  const t = useTranslate()
  const autoSave = useSettings((state) => state.autoSave)
  return (
    <SettingRow
      label={t('autoSaveLabel')}
      description={t('autoSaveDesc')}
      checked={autoSave}
      onChange={setAutoSave}
    />
  )
}

/** الجولة 9 — مفتاح «تطور الوكيل» (skillEvolution): كان يعمل في المحرك بلا أي
    واجهة — الآن زر ظاهر في General بشرح ما يفعله بالضبط */
const EvolutionRow = () => {
  const t = useTranslate()
  const skillEvolution = useEngineSettings((state) => state.skillEvolution)
  return (
    <SettingRow
      label={t('engineSkillEvolution')}
      description={t('engineSkillEvolutionHint')}
      checked={skillEvolution}
      onChange={(value) => setEngineSetting('skillEvolution', value)}
    />
  )
}

const BrowserNotificationsRow = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.browserNotifications)
  const permissionDenied =
    typeof Notification !== 'undefined' && Notification.permission === 'denied'
  return (
    <SettingRow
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

/** لغة الإدخال الصوتي (الميكروفون) — تبقى بعد إزالة القراءة الصوتية للردود. */
const VoiceInputLangSetting = () => {
  const t = useTranslate()
  const voiceInputLang = useSettings((state) => state.voiceInputLang)
  return (
    <SettingCell
      label={t('settingsVoiceInputLang')}
      description={t('settingsVoiceInputLangDesc')}
      status={null}
      className={styles.selectCell}
      action={
        <Select
          ariaLabel={t('settingsVoiceInputLang')}
          value={voiceInputLang}
          options={[
            { value: 'auto', label: t('settingsVoiceLangAuto') },
            { value: 'ar', label: t('settingsVoiceLangAr'), lang: 'ar' },
            { value: 'en', label: t('settingsVoiceLangEn'), lang: 'en' },
          ]}
          onChange={(value) => setVoiceInputLang(value as VoiceInputLang)}
        />
      }
    />
  )
}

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

type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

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
