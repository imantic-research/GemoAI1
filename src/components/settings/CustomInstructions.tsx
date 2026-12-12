import clsx from 'clsx'
import { HeroIcon } from '../base/heroIcons.js'
import {
  CUSTOM_INSTRUCTIONS_MAX,
  CUSTOM_TONE_MAX,
  setAboutYou,
  setCustomTone,
  setInstructionsEnabled,
  setPersonality,
  setResponseInstructions,
  useCustomInstructions,
  type PersonalityId,
} from '../../services/instructions/store.js'
import { setReplyStyle, useSettings } from '../../services/settings.js'
import type { ReplyStyle } from '../../services/chat/replyStyle.js'
import { useTranslate } from '../../i18n/index.js'
import { Switch } from '../base/Switch.js'
import settingsStyles from './Settings.module.css'
import styles from './CustomInstructions.module.css'

/* v2.3 (أمر «حسن تصميم صفحه provider and personlyte بي دقه… بي تفاصيل
 * ايقونات Freehand») — صفحة الشخصية بجودة صفحة Gemo Cloud: شارات أيقونات
 * Freehand Duotone حقيقية لكل شخصية بلونها الخاص وهالة عند التفعيل،
 * رؤوس أقسام بشارات أيقونية (المستخدم/الرسالة/الريشة/العين)، وخيارات نمط
 * الرد بأيقوناتها — كل المنطق كما هو بلا مساس. */

const PERSONALITIES: {
  value: PersonalityId
  labelKey: 'personalityDefault' | 'personalityProfessional' | 'personalityFriendly' | 'personalityConcise' | 'personalityDetailed' | 'personalityPlayful' | 'personalityAcademic' | 'personalityCreative' | 'personalityCustom'
  descKey:
    | 'personalityDefaultDesc'
    | 'personalityProfessionalDesc'
    | 'personalityFriendlyDesc'
    | 'personalityConciseDesc'
    | 'personalityDetailedDesc'
    | 'personalityPlayfulDesc'
    | 'personalityAcademicDesc'
    | 'personalityCreativeDesc'
    | 'personalityCustomDesc'
  icon: string
  /** الجولة 9 — لون هوية لكل شخصية (شارة الأيقونة + هالة البطاقة النشطة) */
  hue: string
}[] = [
  { value: 'default', labelKey: 'personalityDefault', descKey: 'personalityDefaultDesc', icon: 'sparkles', hue: '#3964fe' },
  { value: 'professional', labelKey: 'personalityProfessional', descKey: 'personalityProfessionalDesc', icon: 'identification', hue: '#4f6df5' },
  { value: 'friendly', labelKey: 'personalityFriendly', descKey: 'personalityFriendlyDesc', icon: 'face-smile', hue: '#10b981' },
  { value: 'concise', labelKey: 'personalityConcise', descKey: 'personalityConciseDesc', icon: 'bolt', hue: '#f59e0b' },
  { value: 'detailed', labelKey: 'personalityDetailed', descKey: 'personalityDetailedDesc', icon: 'clipboard-document-list', hue: '#6366f1' },
  { value: 'playful', labelKey: 'personalityPlayful', descKey: 'personalityPlayfulDesc', icon: 'musical-note', hue: '#ec4899' },
  { value: 'academic', labelKey: 'personalityAcademic', descKey: 'personalityAcademicDesc', icon: 'building-library', hue: '#14b8a6' },
  { value: 'creative', labelKey: 'personalityCreative', descKey: 'personalityCreativeDesc', icon: 'paint-brush', hue: '#f97316' },
  { value: 'custom', labelKey: 'personalityCustom', descKey: 'personalityCustomDesc', icon: 'pencil', hue: '#8b5cf6' },
]

const STYLE_ICONS: Record<ReplyStyle, string> = {
  balanced: 'scale',
  concise: 'bolt',
  detailed: 'clipboard-document-list',
  code: 'command-line',
}

export const CustomInstructions = () => {
  const t = useTranslate()
  const enabled = useCustomInstructions((state) => state.enabled)
  const personality = useCustomInstructions((state) => state.personality)
  const customTone = useCustomInstructions((state) => state.customTone)
  const about = useCustomInstructions((state) => state.about)
  const instructions = useCustomInstructions((state) => state.instructions)
  const displayName = useSettings((state) => state.displayName)
  const replyStyle = useSettings((state) => state.replyStyle)

  const styleOptions: { value: ReplyStyle; labelKey: 'replyStyleBalanced' | 'replyStyleConcise' | 'replyStyleDetailed' | 'replyStyleCode' }[] = [
    { value: 'balanced', labelKey: 'replyStyleBalanced' },
    { value: 'concise', labelKey: 'replyStyleConcise' },
    { value: 'detailed', labelKey: 'replyStyleDetailed' },
    { value: 'code', labelKey: 'replyStyleCode' },
  ]

  const preview = enabled
    ? [
        displayName?.trim()
          ? t('personalityPreviewNickname', { name: displayName.trim() })
          : null,
        personality === 'custom'
          ? customTone.trim()
          : personality !== 'default'
            ? t(
                PERSONALITIES.find((item) => item.value === personality)?.labelKey ??
                  'personalityProfessional'
              )
            : null,
        about.trim(),
        instructions.trim(),
      ]
        .filter(Boolean)
        .join('\n\n')
    : ''

  return (
    <div className={styles.panel}>
      <div className={clsx(settingsStyles.row, styles.header)}>
        <span className={clsx(settingsStyles.rowIcon, styles.headerIcon)} aria-hidden>
          <HeroIcon name="user" size={16} />
        </span>
        <div className={settingsStyles.text}>
          <div className={settingsStyles.label}>{t('instructionsTitle')}</div>
        </div>
        <Switch
          checked={enabled}
          onChange={setInstructionsEnabled}
          label={t('instructionsTitle')}
        />
      </div>

      <div className={styles.field}>
        <div className={styles.fieldHead}>
          <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
            <HeroIcon name="sparkles" size={14} />
          </span>
          <span className={styles.fieldLabel}>{t('personalitySectionTitle')}</span>
        </div>
        <div
          className={clsx(styles.personalityGrid, !enabled && styles.personalityDisabled)}
          role="radiogroup"
          aria-label={t('personalitySectionTitle')}
        >
          {PERSONALITIES.map((item) => (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={personality === item.value}
              disabled={!enabled}
              style={{ '--persona-c': item.hue } as React.CSSProperties}
              className={clsx(
                styles.personalityCard,
                personality === item.value && styles.personalityCardActive
              )}
              onClick={() => setPersonality(item.value)}
            >
              <span className={styles.personalityIcon}>
                <HeroIcon name={item.icon} size={17} />
              </span>
              <span className={styles.personalityName}>{t(item.labelKey)}</span>
              <span className={styles.personalityDesc}>{t(item.descKey)}</span>
              <span className={styles.personalityCheck} aria-hidden>
                <HeroIcon name="check" size={9} />
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* T2-#16 — نمط الرد الشخصي: بعد الشخصية وقبل التعليمات الحرة.
          مستقل عن مفتاح Custom Instructions: تفضيل دائم كالتفكير، لا نص حر. */}
      <div className={styles.field}>
        <div className={styles.fieldHead}>
          <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
            <HeroIcon name="paint-brush" size={14} />
          </span>
          <span className={styles.fieldLabel}>{t('replyStyleSectionTitle')}</span>
        </div>
        <div className={styles.styleSegmented} role="radiogroup" aria-label={t('replyStyleSectionTitle')}>
          {styleOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={replyStyle === option.value}
              className={clsx(
                styles.styleOption,
                replyStyle === option.value && styles.styleOptionActive
              )}
              onClick={() => setReplyStyle(option.value)}
            >
              <span className={styles.styleIcon} aria-hidden>
                <HeroIcon name={STYLE_ICONS[option.value]} size={14} />
              </span>
              {t(option.labelKey)}
            </button>
          ))}
        </div>
        <div className={styles.styleHint}>{t('replyStyleHint')}</div>
      </div>

      {}
      {personality === 'custom' ? (
        <div className={styles.field}>
          <div className={styles.fieldHead}>
            <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
              <HeroIcon name="pencil" size={14} />
            </span>
            <span className={styles.fieldLabel}>{t('personalityCustomToneLabel')}</span>
            <span className={styles.count}>
              {customTone.length}/{CUSTOM_TONE_MAX}
            </span>
          </div>
          <textarea
            className={styles.textarea}
            placeholder={t('personalityCustomTonePlaceholder')}
            disabled={!enabled}
            value={customTone}
            maxLength={CUSTOM_TONE_MAX}
            rows={3}
            onChange={(event) => setCustomTone(event.target.value)}
          />
        </div>
      ) : null}

      <div className={styles.field}>
        <div className={styles.fieldHead}>
          <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
            <HeroIcon name="user" size={14} />
          </span>
          <span className={styles.fieldLabel}>{t('instructionsAboutLabel')}</span>
          <span className={styles.count}>
            {about.length}/{CUSTOM_INSTRUCTIONS_MAX}
          </span>
        </div>
        <textarea
          className={styles.textarea}
          placeholder={t('instructionsAboutPlaceholder')}
          disabled={!enabled}
          value={about}
          maxLength={CUSTOM_INSTRUCTIONS_MAX}
          onChange={(event) => setAboutYou(event.target.value)}
        />
      </div>
      <div className={styles.field}>
        <div className={styles.fieldHead}>
          <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
            <HeroIcon name="chat-bubble-oval-left" size={14} />
          </span>
          <span className={styles.fieldLabel}>{t('instructionsResponseLabel')}</span>
          <span className={styles.count}>
            {instructions.length}/{CUSTOM_INSTRUCTIONS_MAX}
          </span>
        </div>
        <textarea
          className={styles.textarea}
          placeholder={t('instructionsResponsePlaceholder')}
          disabled={!enabled}
          value={instructions}
          maxLength={CUSTOM_INSTRUCTIONS_MAX}
          onChange={(event) => setResponseInstructions(event.target.value)}
        />
      </div>
      <div className={styles.preview}>
        <div className={styles.previewTitle}>
          <span className={clsx(styles.fieldIcon, styles.fieldHeadIcon)} aria-hidden>
            <HeroIcon name="eye" size={14} />
          </span>
          {t('instructionsPreviewTitle')}
        </div>
        {preview ? (
          <div className={styles.previewBody}>{preview}</div>
        ) : (
          <div className={clsx(styles.previewBody, styles.empty)}>
            {t('instructionsPreviewEmpty')}
          </div>
        )}
      </div>
    </div>
  )
}
