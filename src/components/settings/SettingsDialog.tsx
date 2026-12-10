import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
import {
  BarChart3,
  Bell,
  BookOpen,
  Brain,
  Database,
  AudioLines,
  Hand,
  Moon,
  Palette,
  Save,
  Server,
  Settings as SettingsIcon,
  Sparkles,
  TrendingUp,
  User,
  Volume2,
  X,
} from '../base/lucideMood.js'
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
  setAutoReadAloud,
  setBrowserNotifications,
  setIconMood,
  setLocation,
  setSoundEnabled,
  setTtsVoice,
  setVoiceInputLang,
  useSettings,
  type VoiceInputLang,
} from '../../services/settings.js'
import { usePageNav, openPage } from '../../services/nav.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import {
  setPermissionMode,
  usePermissionMode,
  type PermissionMode,
} from '../../services/tools/permissions.js'
import { OPENAI_VOICES, type TtsVoice } from '../../services/api/voices.js'
import { getSpeechStatus } from '../../services/api/speech.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { AppearanceSettings } from './AppearanceSettings.js'
import { ChatSearch } from './ChatSearch.js'
import { DuotoneIcon } from '../base/duotoneIcons.js'
import { CustomInstructions } from './CustomInstructions.js'
import { MemoryStudio } from './MemoryStudio.js'
import { ProfileCard } from './ProfileCard.js'
import { ProviderCenter } from './ProviderCenter.js'
import { ThemeCards } from './ThemeCards.js'
import { UsageIntelligence } from './UsageIntelligence.js'
import { applySettingsSection, closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import { replacePath, setActiveSettingsSection } from '../../services/nav.js'
import { openSignIn } from '../auth/signInDialogState.js'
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
  // الجولة 13 — القسم يُقرأ من المخزن مباشرة (مصدر واحد للحقيقة): كان نسخاً
  // محلياً يُهيّأ مرة واحدة، فكان openSettings('providers') من ensureApiKey أو
  // قائمة الحساب لا يغيّر شيئاً إذا كانت صفحة الإعدادات مفتوحة أصلاً على قسم آخر
  const section = useSettingsDialog((state) => state.section)
  const user = useAuth((state) => state.user)
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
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
          <div role="tablist" className={clsx(styles.navigation, styles.pageNav)}>
            {sections.map((item) => (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={section === item.value}
                className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
                onClick={() => {
                  // v0.7.0 (P1.11) — تبديل القسم يحدّث الرابط أيضاً (/settings/…)
                  applySettingsSection(item.value)
                  setActiveSettingsSection(item.value)
                  replacePath(item.value === 'general' ? '/settings' : `/settings/${item.value === 'profile' ? 'account' : item.value}`)
                }}
              >
                {item.icon}
                {t(item.label)}
              </button>
            ))}
          </div>
          <div role="tabpanel" className={clsx(styles.content, styles.pageContent)}>
            {section === 'general' ? (
              <>
                <ThemeCards />
                {/* v0.7.1 — مفتاح منظومة الأيقونات: Stable mood UI / Beta mood UI */}
                <IconMoodSetting />
                <SoundRow />
                <AutoSaveRow />
                <BrowserNotificationsRow />
                {/* الجولة 9 — «ميزة التطور» التي كانت بلا زر (شكوى الأزرار المخفية):
                    مفتاح تطور مهارات الوكيل ظاهر الآن في General مباشرة */}
                <EvolutionRow />
                <ApprovalPolicySetting />
                <VoiceInputLangSetting />
                <AutoReadAloudRow />
                <TtsVoiceSetting />
                <LocationSetting />
              </>
            ) : null}
          {section === 'profile' ? (
            // v0.7.0 (P1.11) — /settings/account محمي: بلا دخول يُعرض مطلب
            // الدخول بدل محتوى حساب فارغ (الرابط يبقى كما هو).
            user ? (
              <ProfileCard />
            ) : (
              <div className={styles.accountGate}>
                <div className={styles.accountGateTitle}>{t('settingsAccountSigninTitle')}</div>
                <p className={styles.accountGateText}>{t('settingsAccountSigninText')}</p>
                <Button variant="primary" size="m" onClick={() => openSignIn('signin')}>
                  {t('settingsAccountSigninAction')}
                </Button>
              </div>
            )
          ) : null}
          {section === 'personality' ? <CustomInstructions /> : null}
          {section === 'providers' ? (
            <ProviderCenter />
          ) : null}
          {section === 'appearance' ? <AppearanceSettings /> : null}
          {section === 'memory' ? <MemoryStudio /> : null}
          {section === 'usage' ? <UsageIntelligence /> : null}
          {section === 'data' ? (
            <>
              {/* v0.7.1 — بحث حقيقي في بيانات المحادثات داخل صفحة Data
                  (أمر المستخدم: «Help/Terms/Privacy زيلهم من الشات وغيّره لي
                  بحث في صفحة Data») */}
              <ChatSearch />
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
              {/* v0.7.1 — روابط المساعدة/الشروط/الخصوصية انتقلت إلى أسفل صفحة
                  Data بعد إخراجها من الشاشة (تبقى أيضاً في قائمة الحساب) */}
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
            </>
          ) : null}
          </div>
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

/** الجولة 9 — مفتاح «تطور الوكيل» (skillEvolution): كان يعمل في المحرك بلا أي
    واجهة — الآن زر ظاهر في General بشرح ما يفعله بالضبط */
const EvolutionRow = () => {
  const t = useTranslate()
  const skillEvolution = useEngineSettings((state) => state.skillEvolution)
  return (
    <SettingRow
      Icon={TrendingUp}
      label={t('engineSkillEvolution')}
      description={t('engineSkillEvolutionHint')}
      checked={skillEvolution}
      onChange={(value) => setEngineSetting('skillEvolution', value)}
    />
  )
}

/** الجولة 10 — سياسة الموافقات انتقلت من صندوق الإرسال إلى الإعدادات (أمر «زيلها من
    صندوق إرسال و غيرها في settings هناك افضل»): متحكم ثلاثي دقيق بنفس لغة الصفوف،
    أيقونة كل وضع تتبع لونه، ووصف الخلية يعرض شرح الوضع المختار حياً. الموافقات
    المعلّقة نفسها تبقى قابلة الحلّ من مركز الإشعارات ومن الخط الزمني داخل الجلسة. */
const ShieldHalfIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    {...props}
  >
    <path
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zm-8 9V2"
    />
  </svg>
)

const APPROVAL_MODES: {
  id: PermissionMode
  labelKey: TranslationKey
  descKey: TranslationKey
  color: string
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
}[] = [
  {
    id: 'readonly',
    labelKey: 'approvalModeReadonly',
    descKey: 'approvalModeReadonlyDesc',
    color: '#7e9cc0',
    icon: BookOpen,
  },
  {
    id: 'standard',
    labelKey: 'approvalModeStandard',
    descKey: 'approvalModeStandardDesc',
    color: '#f5a623',
    icon: Hand,
  },
  {
    id: 'full',
    labelKey: 'approvalModeFull',
    descKey: 'approvalModeFullDesc',
    color: '#ef4444',
    icon: ShieldHalfIcon,
  },
]

const ApprovalPolicySetting = () => {
  const t = useTranslate()
  const mode = usePermissionMode((state) => state.permissionMode)
  const current = APPROVAL_MODES.find((item) => item.id === mode) ?? APPROVAL_MODES[1]
  return (
    <SettingCell
      label={t('approvalSelectorLabel')}
      description={t(current.descKey)}
      status={null}
      className={styles.modeCell}
      action={
        <div className={styles.modeSeg} role="radiogroup" aria-label={t('approvalPolicyTitle')}>
          {APPROVAL_MODES.map((item) => {
            const selected = item.id === mode
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={clsx(styles.modeSegItem, selected && styles.modeSegItemActive)}
                style={{ '--mode-c': item.color } as React.CSSProperties}
                onClick={() => {
                  if (!selected) {
                    setPermissionMode(item.id)
                  }
                }}
              >
                <item.icon aria-hidden />
                {t(item.labelKey)}
              </button>
            )
          })}
        </div>
      }
    />
  )
}

/** v0.7.1 — مفتاح «Icon mood UI» (أمر المستخدم): زر في General يبدّل منظومة
 *  الأيقونات كاملة — Stable mood UI (الأيقونات الحالية) أو Beta mood UI
 *  (Streamline Freehand Duotone) في الشات وأزرار الإدخال وكل الصفحات. */
const StablePreviewIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={20}
    height={20}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
    <path d="M19 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
  </svg>
)

const IconMoodSetting = () => {
  const t = useTranslate()
  const iconMood = useSettings((state) => state.iconMood)
  const current = iconMood === 'beta'
  // v0.7.9 — زر واحد (أمر المستخدم: «زر لما أضغط عليه يغيّر تصميم الأيقونات
  // إلى Freehand Duotone»): ضغطة واحدة تبدّل المنظومة كاملة، والحالة تظهر
  // على الزر نفسه (رسم Duotone مصغّر + On/Off) بدل خياري نصوص متجاورين.
  return (
    <SettingCell
      label={t('iconMoodTitle')}
      description={current ? t('iconMoodBetaDesc') : t('iconMoodStableDesc')}
      status={null}
      className={styles.modeCell}
      action={
        <button
          type="button"
          role="switch"
          aria-checked={current}
          aria-label={t('iconMoodTitle')}
          className={clsx(styles.iconMoodButton, current && styles.iconMoodButtonOn)}
          onClick={() => setIconMood(current ? 'stable' : 'beta')}
        >
          <span className={styles.iconMoodGlyph} aria-hidden>
            {current ? <DuotoneIcon name="sparkles" size={18} /> : <StablePreviewIcon />}
          </span>
          <span className={styles.iconMoodText}>
            <span className={styles.iconMoodLabel}>{t('iconMoodBeta')}</span>
            <span className={styles.iconMoodState}>{current ? t('iconMoodOn') : t('iconMoodOff')}</span>
          </span>
          <span className={styles.iconMoodTrack} aria-hidden>
            <span className={styles.iconMoodKnob} />
          </span>
        </button>
      }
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

/** الجولة 10 — توحيد نظام الصوت في General (أمر «وحد نضام صوت»): لغة الإدخال
    الصوتي تجاور القراءة التلقائية وصوت Read-aloud — ثلاثة صفوف متسلسلة تحكي
    نظاماً واحداً: ما يقوله المستخدم ← ما يقرؤه Gemo ← بالصوت الذي اختاره */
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

/** القراءة التلقائية للردود — كانت تعمل في المحرك بلا أي مفتاح ظاهر؛ الآن صف
    حقيقي بجانب صوت Read-aloud نفسه (لا زر مخفي ولا وهمي) */
const AutoReadAloudRow = () => {
  const t = useTranslate()
  const autoReadAloud = useSettings((state) => state.autoReadAloud)
  return (
    <SettingRow
      Icon={AudioLines}
      label={t('settingsAutoReadAloud')}
      description={t('settingsAutoReadAloudDesc')}
      checked={autoReadAloud}
      onChange={setAutoReadAloud}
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
      className={styles.selectCell}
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
