import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { HeroIcon } from '../base/heroIcons.js'
import { Tooltip } from '../base/Tooltip.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceButton.module.css'

/* v3.4 — زر المايك: دائرة رمادية هادئة بأيقونة Heroicons الرسمية (outline)
 * بنفس مقاس صف الأدوات في مرجع كلود. أثناء التسجيل يستبدل كامل الشريط
 * بمكوّن VoiceRecorder، فهذا الزر يعمل في وضع السكون/التفريغ فقط. */
export const VoiceButton = ({
  status,
  disabled = false,
  onClick,
}: {
  status: VoiceInputStatus
  disabled?: boolean
  seconds?: number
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
    <Tooltip content={label}>
      <button
        type="button"
        className={clsx(styles.button, recording && styles.recording, disabled && styles.disabled)}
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
          <HeroIcon name="mic-fill" size={20} />
        ) : status === 'transcribing' ? (
          <span className={styles.loading} />
        ) : (
          <HeroIcon name="mic" size={20} />
        )}
      </button>
    </Tooltip>
  )
}
