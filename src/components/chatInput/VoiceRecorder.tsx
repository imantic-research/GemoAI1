import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { X } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceRecorder.module.css'

const DOT_COUNT = 72

/**
 * v3.4 — شريط التسجيل المدمج داخل صندوق الإرسال نفسه (المرجع: كلود):
 * [× دائرة رمادية] [··· موجة نقاط حيّة ···] [إيقاف بمربع] [إرسال أسود].
 * بلا بطاقة داكنة ولا لوحة منفصلة — التسجيل يحدث في شريط الصندوق نفسه،
 * والموجة النقطية تتحرك من AnalyserNode الحقيقي (RMS الصوت) بلا حالة React.
 */
export const VoiceRecorder = ({
  status,
  seconds,
  getAnalyser,
  onCancel,
  onStop,
  onSend,
  sendDisabled = false,
}: {
  status: VoiceInputStatus
  seconds: number
  getAnalyser: () => AnalyserNode | null
  onCancel: () => void
  onStop: () => void
  onSend: () => void
  sendDisabled?: boolean
}) => {
  const t = useTranslate()
  const waveRef = useRef<HTMLDivElement | null>(null)
  const recording = status === 'recording'

  useEffect(() => {
    const container = waveRef.current
    if (!container) {
      return
    }
    const dots = Array.from(container.children) as HTMLElement[]
    if (dots.length === 0) {
      return
    }
    const sizes = new Float32Array(dots.length).fill(0.55)
    let data: Uint8Array<ArrayBuffer> | null = null
    let frame = 0
    const tick = () => {
      const now = performance.now()
      const analyser = recording ? getAnalyser() : null
      let level = 0
      if (analyser) {
        const size = analyser.fftSize
        if (!data || data.length !== size) {
          data = new Uint8Array(size)
        }
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128
          sum += v * v
        }
        level = Math.min(1, Math.pow(Math.sqrt(sum / data.length) * 4.2, 0.72))
      }
      for (let i = 0; i < dots.length; i += 1) {
        const phase = i * 0.62
        const wobble = recording
          ? 0.35 + 0.65 * Math.abs(Math.sin(now * 0.006 + phase) * Math.sin(now * 0.0017 + i * 0.21))
          : 0.25 + 0.35 * Math.abs(Math.sin(now * 0.002 + phase))
        const target = 0.5 + (recording ? level * 0.85 + 0.16 : 0.1) * wobble
        sizes[i] += (target - sizes[i]) * 0.28
        const dot = dots[i]
        dot.style.transform = `scale(${sizes[i].toFixed(3)})`
        dot.style.opacity = `${(0.5 + Math.min(0.5, sizes[i] * 0.42)).toFixed(3)}`
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [getAnalyser, recording])

  const label = recording ? t('voiceInputStop') : t('voiceRecorderTranscribing')

  return (
    <div
      className={clsx(styles.bar, !recording && styles.transcribing)}
      role="status"
      aria-label={recording ? t('voiceRecorderListening') : t('voiceRecorderTranscribing')}
    >
      <button
        type="button"
        className={styles.circleButton}
        aria-label={t('voiceRecorderCancelHint')}
        title={t('voiceRecorderCancelHint')}
        onClick={onCancel}
      >
        <X size={20} strokeWidth={1.8} aria-hidden />
      </button>

      <div className={styles.wave} ref={waveRef} aria-hidden>
        {Array.from({ length: DOT_COUNT }, (_, index) => (
          <span key={index} className={styles.dot} />
        ))}
      </div>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.stopButton}
          aria-label={label}
          title={label}
          disabled={!recording}
          onClick={onStop}
        >
          {recording ? (
            <span className={styles.square} aria-hidden />
          ) : (
            <span className={styles.spin} aria-hidden />
          )}
        </button>
        <button
          type="button"
          className={styles.sendButton}
          aria-label={t('send')}
          title={t('send')}
          aria-disabled={sendDisabled}
          disabled={sendDisabled}
          onClick={onSend}
        >
          <svg
            className={styles.sendIcon}
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M12 19V5" />
            <path d="m5.5 11.5 6.5-6.5 6.5 6.5" />
          </svg>
        </button>
      </div>

      <span className={styles.srOnly}>{`${seconds}s`}</span>
    </div>
  )
}
