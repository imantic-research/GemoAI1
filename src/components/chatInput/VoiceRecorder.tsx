import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { ArrowUpIcon, X } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceRecorder.module.css'

const BAR_COUNT = 36
const idleBar = (index: number, tick: number): number => {
  const a = Math.sin(tick * 0.011 + index * 0.55) * 0.5 + 0.5
  const b = Math.sin(tick * 0.023 + index * 1.3) * 0.5 + 0.5
  return 10 + (a * 0.6 + b * 0.4) * 34
}

const formatTime = (seconds: number): string => {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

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
  const barsRef = useRef<HTMLDivElement | null>(null)
  const recording = status === 'recording'
  const liveText = recording ? (interim ?? '').trim() : ''

  useEffect(() => {
    if (!recording) {
      return
    }
    let frame = 0
    const heights = Array.from({ length: BAR_COUNT }, () => 10)
    const tick = () => {
      const container = barsRef.current
      if (container) {
        const analyser = getAnalyser()
        let level = 0
        if (analyser) {
          const data = new Uint8Array(analyser.fftSize)
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (let i = 0; i < data.length; i += 1) {
            const v = (data[i] - 128) / 128
            sum += v * v
          }
          level = Math.sqrt(sum / data.length) // RMS 0..1
        }
        const now = performance.now()
        for (let i = 0; i < BAR_COUNT; i += 1) {
          const target = analyser
            ? 10 + Math.min(1, level * 3.4) * (0.45 + 0.55 * Math.abs(Math.sin(now * 0.006 + i * 0.9))) * 44
            : idleBar(i, now)
          heights[i] += (target - heights[i]) * 0.35
          const bar = container.children[i] as HTMLElement | undefined
          if (bar) {
            bar.style.height = `${Math.max(4, Math.round(heights[i]))}px`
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

  return (
    <div
      className={clsx(styles.panel, status === 'transcribing' && styles.transcribing)}
      role="status"
      aria-label={recording ? t('voiceInputStop') : t('voiceRecorderTranscribing')}
    >
      <div className={styles.topRow}>
        {recording ? (
          <span className={styles.timer}>
            <span className={styles.timerDot} aria-hidden />
            {formatTime(seconds)}
          </span>
        ) : (
          <span className={styles.timer}>
            <span className={clsx(styles.timerDot, styles.timerDotSpinWrap)} aria-hidden>
              <span className={styles.spin} />
            </span>
            {t('voiceRecorderTranscribing')}
          </span>
        )}
        {}
      </div>
      <div className={styles.mainRow}>
        <button
          type="button"
          className={styles.cancelBtn}
          aria-label={t('voiceInputCancel')}
          title={t('voiceInputCancel')}
          onClick={onCancel}
        >
          <X size={17} strokeWidth={2.2} aria-hidden />
        </button>
        <div className={styles.wave} aria-hidden>
          <div className={styles.bars} ref={barsRef}>
            {Array.from({ length: BAR_COUNT }, (_, index) => (
              <span key={index} className={styles.bar} style={{ height: 10 }} />
            ))}
          </div>
        </div>
        <button
          type="button"
          className={clsx(styles.confirmBtn, recording && styles.confirmRecording)}
          aria-label={t('voiceInputStop')}
          title={t('voiceInputStop')}
          disabled={!recording}
          onClick={onConfirm}
        >
          {recording ? (
            <ArrowUpIcon size={18} strokeWidth={2.4} aria-hidden />
          ) : (
            <span className={styles.spin} aria-hidden />
          )}
        </button>
      </div>
      {}
      <div className={styles.hintsRow} aria-hidden>
        <span className={styles.hint}>
          <X size={11} strokeWidth={2.4} />
          {t('voiceRecorderCancelHint')}
        </span>
        <span className={clsx(styles.hint, styles.hintEnd)}>
          <ArrowUpIcon size={11} strokeWidth={2.4} />
          {t('voiceRecorderSendHint')}
        </span>
      </div>
      {}
      {liveText ? (
        <div className={styles.liveText} aria-live="polite">
          {liveText}
        </div>
      ) : null}
    </div>
  )
}
