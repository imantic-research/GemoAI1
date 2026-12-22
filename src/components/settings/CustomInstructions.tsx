import type { ReactNode } from 'react'
import clsx from 'clsx'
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

const PERSONALITIES: {
  value: PersonalityId
  labelKey:
    | 'personalityDefault'
    | 'personalityProfessional'
    | 'personalityFriendly'
    | 'personalityConcise'
    | 'personalityDetailed'
    | 'personalityPlayful'
    | 'personalityAcademic'
    | 'personalityCreative'
    | 'personalityCustom'
}[] = [
  { value: 'default', labelKey: 'personalityDefault' },
  { value: 'professional', labelKey: 'personalityProfessional' },
  { value: 'friendly', labelKey: 'personalityFriendly' },
  { value: 'concise', labelKey: 'personalityConcise' },
  { value: 'detailed', labelKey: 'personalityDetailed' },
  { value: 'playful', labelKey: 'personalityPlayful' },
  { value: 'academic', labelKey: 'personalityAcademic' },
  { value: 'creative', labelKey: 'personalityCreative' },
  { value: 'custom', labelKey: 'personalityCustom' },
]

const STYLE_OPTIONS: {
  value: ReplyStyle
  labelKey: 'replyStyleBalanced' | 'replyStyleConcise' | 'replyStyleDetailed' | 'replyStyleCode'
}[] = [
  { value: 'balanced', labelKey: 'replyStyleBalanced' },
  { value: 'concise', labelKey: 'replyStyleConcise' },
  { value: 'detailed', labelKey: 'replyStyleDetailed' },
  { value: 'code', labelKey: 'replyStyleCode' },
]

const Field = ({
  label,
  count,
  hint,
  children,
}: {
  label: string
  count?: string
  hint?: string
  children: ReactNode
}) => (
  <section className={styles.field}>
    <div className={styles.fieldHead}>
      <span className={styles.fieldLabel}>{label}</span>
      {count ? <span className={styles.count}>{count}</span> : null}
    </div>
    {children}
    {hint ? <p className={styles.fieldHint}>{hint}</p> : null}
  </section>
)

export const CustomInstructions = () => {
  const t = useTranslate()
  const enabled = useCustomInstructions((state) => state.enabled)
  const personality = useCustomInstructions((state) => state.personality)
  const customTone = useCustomInstructions((state) => state.customTone)
  const about = useCustomInstructions((state) => state.about)
  const instructions = useCustomInstructions((state) => state.instructions)
  const replyStyle = useSettings((state) => state.replyStyle)

  return (
    <div className={styles.panel}>
      <div className={clsx(settingsStyles.row, styles.header)}>
        <div className={settingsStyles.text}>
          <div className={settingsStyles.label}>{t('settingsSectionPersonality')}</div>
          <div className={styles.headerDescription}>{t('personalityPageDesc')}</div>
        </div>
        <Switch
          checked={enabled}
          onChange={setInstructionsEnabled}
          label={t('instructionsTitle')}
        />
      </div>

      <Field label={t('personalitySectionTitle')}>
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
                styles.personalityPill,
                personality === item.value && styles.personalityPillActive
              )}
              onClick={() => setPersonality(item.value)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        {personality === 'custom' ? (
          <div className={styles.nestedField}>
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
      </Field>

      <Field label={t('instructionsAboutLabel')} count={`${about.length}/${CUSTOM_INSTRUCTIONS_MAX}`}>
        <textarea
          className={styles.textarea}
          placeholder={t('instructionsAboutPlaceholder')}
          disabled={!enabled}
          value={about}
          maxLength={CUSTOM_INSTRUCTIONS_MAX}
          rows={3}
          onChange={(event) => setAboutYou(event.target.value)}
        />
      </Field>

      <Field label={t('replyStyleSectionTitle')} hint={t('replyStyleHint')}>
        <div className={styles.styleSegmented} role="radiogroup" aria-label={t('replyStyleSectionTitle')}>
          {STYLE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={replyStyle === option.value}
              className={clsx(styles.styleOption, replyStyle === option.value && styles.styleOptionActive)}
              onClick={() => setReplyStyle(option.value)}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
        <div className={styles.nestedField}>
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
            rows={3}
            onChange={(event) => setResponseInstructions(event.target.value)}
          />
        </div>
      </Field>
    </div>
  )
}
