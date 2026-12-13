import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { HeroIcon } from '../base/heroIcons.js'
import { Tooltip } from '../base/Tooltip.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceButton.module.css'

/* v2.4 (أمر «استعمل نفس تصميم تبع كلاود 2026») — زر الميكروفون بلغة
 * صفحة Cloud: قرص هوية هادئ بغسلة العلامة عند التسجيل، والأيقونة هي
 * Heroicons الرسمية (outline في السكون، solid الممتلئة أثناء الاستماع). */
export const VoiceButton = ({
  status,
  disabled = false,
  seconds,
  onClick,
}: {
  status: VoiceInputStatus
  disabled?: boolean
  seconds: number
  onClick: () => void
}) => {
  const t = useTranslate()
  const recording = status === 'recording'

  const label = disabled
    ? t('voiceInputRequiresHttps')
    : recording
      ? t('voiceInputStop')
      : status === 'transcribing'
        ? t('voiceInputCancel')
        : t('voiceInput')

  return (
    <>
      {recording ? <span className={styles.timer}>{t('voiceInputTimer', { seconds })}</span> : null}
      <Tooltip content={label}>
        <button
          type="button"
          className={clsx(
            styles.button,
            recording && styles.recording,
            disabled && styles.disabled
          )}
          aria-label={label}
          aria-pressed={recording}
          aria-disabled={disabled}
          onClick={() => {
            if (!disabled) {
              onClick()
            }
          }}
        >
          {recording ? (
            <HeroIcon name="mic-fill" size={19} />
          ) : status === 'transcribing' ? (
            <span className={styles.loading} />
          ) : (
            <HeroIcon name="mic" size={19} />
          )}
        </button>
      </Tooltip>
    </>
  )
}
