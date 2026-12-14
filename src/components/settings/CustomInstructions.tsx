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

/* v3.1 (أمر «دقق في انضمه personality و اجه عيد ابينه بي طريقه انضف صفحه
 * من عير كلام كثير او ايقونات كثيرره او شي نضيفه و جوده إحتراففيه») —
 * الصفحة نظيفة من الجذور:
 *
 * 1) لا شارات أيقونية على رؤوس الحقول ولا أيقونات داخل الخيارات — نص
 *    نظيف فقط، مثل صفحات الإعدادات الرسمية.
 * 2) الشخصيات: شبكة حبوب مضغوطة (الاسم فقط — بلا أوصاف تشرح وتكثر
 *    الكلام)، والاختيار الحالي مميز بلون العلامة.
 * 3) نمط الرد: مقسّم واحد هادئ بلا أيقونات وبلا سطر شرح.
 * 4) حقل «نبرة مخصصة» يظهر فقط عند اختيار Custom.
 * 5) كتلة المعاينة أُزيلت — الصفحة بلا شيء زائد.
 * كل المنطق الحي كما هو: المفتاح، الشخصية، النبرة، النمط، والحقول الثلاثة. */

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

const STYLE_OPTIONS: { value: ReplyStyle; labelKey: 'replyStyleBalanced' | 'replyStyleConcise' | 'replyStyleDetailed' | 'replyStyleCode' }[] = [
  { value: 'balanced', labelKey: 'replyStyleBalanced' },
  { value: 'concise', labelKey: 'replyStyleConcise' },
  { value: 'detailed', labelKey: 'replyStyleDetailed' },
  { value: 'code', labelKey: 'replyStyleCode' },
]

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
              className={clsx(styles.personalityPill, personality === item.value && styles.personalityPillActive)}
              onClick={() => setPersonality(item.value)}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {/* نمط الرد الشخصي: تفضيل دائم مستقل عن مفتاح التعليمات (T2-#16). */}
      <div className={styles.field}>
        <div className={styles.fieldHead}>
          <span className={styles.fieldLabel}>{t('replyStyleSectionTitle')}</span>
        </div>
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
      </div>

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
          rows={3}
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
          rows={3}
          onChange={(event) => setResponseInstructions(event.target.value)}
        />
      </div>
    </div>
  )
}
