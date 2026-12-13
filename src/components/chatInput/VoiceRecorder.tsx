import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { X } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceRecorder.module.css'

const BAR_COUNT = 14
const idleBar = (index: number, tick: number): number => {
  const a = Math.sin(tick * 0.011 + index * 0.55) * 0.5 + 0.5
  const b = Math.sin(tick * 0.023 + index * 1.3) * 0.5 + 0.5
  return 8 + (a * 0.6 + b * 0.4) * 22
}

const formatTime = (seconds: number): string => {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * v2.6 — لوحة الصوت أُعيد تصميمها من الجذور على غرار المرجع الذي أرسله
 * المستخدم: بطاقة داكنة واحدة (في الوضعين) بزوايا كبيرة، النص الحي يساراً،
 * وإلى يمينه موجة أعمدة دقيقة + زر إيقاف أبيض دائري بداخله مربع داكن —
 * نفس هندسة الصورة، بلا هالات ولا بطاقات داخل بطاقة.
 *
 * حلقة rAF واحدة تقرأ AnalyserNode الحقيقي وتكتب المستوى في --voice-level
 * على جذر اللوحة (بلا حالة React): الأعمدة تتحرك والشريط السفلي يمتلئ مع
 * الكلام نفسه. زر × الصغير يبقي الإلغاء متاحاً (وظيفة محفوظة)، وكل الأهداف
 * اللمسية ≥ 40px.
 */
export const VoiceRecorder = ({
  status,
  seconds,
  interim,
  getAnalyser,
  onCancel,
  onConfirm,
}: {
  status: VoiceInputStatus
  seconds: number
  interim?: string
  getAnalyser: () => AnalyserNode | null
  onCancel: () => void
  onConfirm: () => void
}) => {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const barsRef = useRef<HTMLDivElement | null>(null)
  const recording = status === 'recording'
  const liveText = recording ? (interim ?? '').trim() : ''

  useEffect(() => {
    if (!recording) {
      return
    }
    let frame = 0
    const heights = Array.from({ length: BAR_COUNT }, () => 8)
    const dataHolder: Uint8Array<ArrayBuffer>[] = []
    const tick = () => {
      const root = rootRef.current
      const container = barsRef.current
      const analyser = getAnalyser()
      let level = 0
      if (analyser) {
        const size = analyser.fftSize
        let data = dataHolder[0]
        if (!data || data.length !== size) {
          data = new Uint8Array(size)
          dataHolder[0] = data
        }
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i += 1) {
          const v = (data[i] - 128) / 128
          sum += v * v
        }
        level = Math.sqrt(sum / data.length)
      }
      const shaped = Math.min(1, Math.pow(level * 4.2, 0.72))
      if (root) {
        root.style.setProperty('--voice-level', shaped.toFixed(3))
      }
      const now = performance.now()
      if (container) {
        for (let i = 0; i < BAR_COUNT; i += 1) {
          // قمة الموجة في المنتصف: أعلى في الوسط وأقصر عند الطرفين
          const center = 1 - Math.abs(i - (BAR_COUNT - 1) / 2) / ((BAR_COUNT - 1) / 2)
          const target = analyser
            ? 8 + shaped * (0.35 + 0.65 * Math.abs(Math.sin(now * 0.006 + i * 0.9))) * (14 + center * 20)
            : idleBar(i, now)
          heights[i] += (target - heights[i]) * 0.32
          const bar = container.children[i] as HTMLElement | undefined
          if (bar) {
            bar.style.height = `${Math.max(5, Math.round(heights[i]))}px`
          }
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [recording, getAnalyser])

  if (status === 'idle') {
    return null
  }

  const label = recording ? t('voiceInputStop') : t('voiceRecorderTranscribing')

  return (
    <div
      ref={rootRef}
      className={clsx(styles.panel, status === 'transcribing' && styles.transcribing)}
      role="status"
      aria-label={recording ? t('voiceRecorderListening') : t('voiceRecorderTranscribing')}
    >
      <div className={styles.row}>
        <div className={styles.textCol}>
          <p className={clsx(styles.transcript, !liveText && styles.transcriptPlaceholder)}>
            {recording ? liveText || t('voiceRecorderListening') : t('voiceRecorderTranscribing')}
          </p>
          {recording ? <span className={styles.timer}>{formatTime(seconds)}</span> : null}
        </div>

        <div className={styles.controls}>
          <div className={styles.wave} aria-hidden>
            <div className={styles.bars} ref={barsRef}>
              {Array.from({ length: BAR_COUNT }, (_, index) => (
                <span key={index} className={styles.bar} style={{ height: 8 }} />
              ))}
            </div>
          </div>

          <button
            type="button"
            className={styles.stop}
            aria-label={label}
            title={label}
            disabled={!recording}
            onClick={onConfirm}
          >
            {recording ? <span className={styles.square} aria-hidden /> : <span className={styles.spin} aria-hidden />}
          </button>

          <button
            type="button"
            className={styles.cancel}
            aria-label={t('voiceInputCancel')}
            title={t('voiceInputCancel')}
            onClick={onCancel}
          >
            <X size={14} strokeWidth={2.2} aria-hidden />
          </button>
        </div>
      </div>

      <span className={styles.meter} aria-hidden>
        <span className={styles.meterFill} />
      </span>

      <span className={styles.srHint} aria-hidden>
        {recording ? t('voiceRecorderCancelHint') : t('voiceRecorderSendHint')}
      </span>
    </div>
  )
}
