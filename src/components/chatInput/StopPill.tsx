import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { stopReply, useChatStore } from '../../services/chat/store/index.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { hasOpenModals } from '../base/Modal.js'
import { useCommandPalette } from '../palette/paletteState.js'
import { IconStopFill16 } from '../base/icons.js'
import styles from './StopPill.module.css'

export const StopPill = ({ sessionId }: { sessionId: string }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [elapsed, setElapsed] = useState(0)
  const pulse = useChatStore((state) => state.streamPulses[sessionId])
  const startedAtRef = useRef(Date.now())

  useEffect(() => {
    startedAtRef.current = Date.now()
    setElapsed(0)
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000))
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const stop = () => {
    stopReadAloud()
    stopReply(sessionId)
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hasOpenModals() || useCommandPalette.getState().open) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.closest('[role="dialog"], [role="menu"]'))
      ) {
        return
      }
      stop()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const minutes = Math.floor(elapsed / 60)
  const seconds = elapsed % 60
  const timer = `${minutes}:${String(seconds).padStart(2, '0')}`
  const quiet = pulse === undefined ? 0 : Math.max(0, Math.floor((Date.now() - pulse) / 1000) - 2)

  return (
    <div className={styles.wrapper}>
      <button
        type="button"
        className={styles.pill}
        aria-label={t('stopGenerating')}
        onClick={stop}
      >
        <span className={styles.stopIcon}>
          <IconStopFill16 />
        </span>
        <span className={styles.label}>
          {quiet > 0 ? t('stopGeneratingQuiet', { seconds: String(quiet) }) : t('stopGenerating')}
        </span>
        <span className={clsx(styles.timer, elapsed === 0 && styles.timerMuted)}>{timer}</span>
        {!isMobile ? <span className={styles.esc}>Esc</span> : null}
      </button>
    </div>
  )
}

export const SessionStopPill = ({ sessionId }: { sessionId: string }) => {
  const streaming = useChatStore((state) => Object.hasOwn(state.streaming, sessionId))
  if (!streaming) {
    return null
  }
  return <StopPill sessionId={sessionId} />
}
