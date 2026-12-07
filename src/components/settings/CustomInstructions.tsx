import clsx from 'clsx'
import {
  IconAutoSparkles16,
  IconBookOutline16,
  IconBoltFill16,
  IconFeatherOutline16,
  IconFlameOutline16,
  IconPaletteOutline16,
  IconSparkOutline16,
  IconThinkOutline16,
  IconUserOutline16,
} from '../base/icons.js'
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
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { Switch } from '../base/Switch.js'
import settingsStyles from './Settings.module.css'
import styles from './CustomInstructions.module.css'

/**
 * 定制指令（个人化）：昵称、性格预设（类似 Claude / ChatGPT 的风格选择）与自定义语气，
 * 以及「关于用户」与「期望的回复方式」两段文本；附实时拼装预览，输入即时生效。
 * v1.10.0（用户命令）：Agent Crew 智能体团队卡片区从设置整体移除。
 */

/** 性格卡片：图标 + 名称 key + 描述 key */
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
  icon: React.ReactNode
}[] = [
  { value: 'default', labelKey: 'personalityDefault', descKey: 'personalityDefaultDesc', icon: <IconAutoSparkles16 /> },
  { value: 'professional', labelKey: 'personalityProfessional', descKey: 'personalityProfessionalDesc', icon: <IconUserOutline16 /> },
  { value: 'friendly', labelKey: 'personalityFriendly', descKey: 'personalityFriendlyDesc', icon: <IconSparkOutline16 /> },
  { value: 'concise', labelKey: 'personalityConcise', descKey: 'personalityConciseDesc', icon: <IconBoltFill16 /> },
  { value: 'detailed', labelKey: 'personalityDetailed', descKey: 'personalityDetailedDesc', icon: <IconBookOutline16 /> },
  { value: 'playful', labelKey: 'personalityPlayful', descKey: 'personalityPlayfulDesc', icon: <IconPaletteOutline16 /> },
  { value: 'academic', labelKey: 'personalityAcademic', descKey: 'personalityAcademicDesc', icon: <IconThinkOutline16 /> },
  { value: 'creative', labelKey: 'personalityCreative', descKey: 'personalityCreativeDesc', icon: <IconFlameOutline16 /> },
  { value: 'custom', labelKey: 'personalityCustom', descKey: 'personalityCustomDesc', icon: <IconFeatherOutline16 /> },
]

export const CustomInstructions = () => {
  const t = useTranslate()
  const enabled = useCustomInstructions((state) => state.enabled)
  const personality = useCustomInstructions((state) => state.personality)
  const customTone = useCustomInstructions((state) => state.customTone)
  const about = useCustomInstructions((state) => state.about)
  const instructions = useCustomInstructions((state) => state.instructions)
  const displayName = useSettings((state) => state.displayName)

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
        {/* v1.50.0（أرقى）：رأس بأيقونة القسم الموحّدة — نفس لغة بقية الإعدادات */}
        <span className={clsx(settingsStyles.rowIcon, styles.headerIcon)} aria-hidden>
          <IconUserOutline16 />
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

      {/* 性格预设：卡片网格，类似 Claude / ChatGPT 的风格选择；昵称取自上方个人资料卡的显示名 */}
      <div className={styles.field}>
        <div className={styles.fieldHead}>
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
              className={clsx(
                styles.personalityCard,
                personality === item.value && styles.personalityCardActive
              )}
              onClick={() => setPersonality(item.value)}
            >
              <span className={styles.personalityIcon}>{item.icon}</span>
              <span className={styles.personalityName}>{t(item.labelKey)}</span>
              <span className={styles.personalityDesc}>{t(item.descKey)}</span>
            </button>
          ))}
        </div>
      </div>

      {/* v1.10.0（用户命令）：Agent Crew 智能体团队卡片已整体移除 */}

      {/* 自定义性格描述 */}
      {personality === 'custom' ? (
        <div className={styles.field}>
          <div className={styles.fieldHead}>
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
        <div className={styles.previewTitle}>{t('instructionsPreviewTitle')}</div>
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
