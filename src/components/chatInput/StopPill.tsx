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

/**
 * 生成中悬浮停止胶囊：停止图标 + 文案 + 计时 + Esc 键提示（移动端隐藏键提示）。
 * 挂载即本轮生成开始，内部计时；Esc 全局停止（避让弹窗、命令面板与文本编辑）。
 */
export const StopPill = ({ sessionId }: { sessionId: string }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [elapsed, setElapsed] = useState(0)
  // v1.56.0（用户投诉 «مش ريال تايم»）：最后一笔真实输出的时间戳 —— 只在真实
  // 字节/阶段事件时由 store 写入（noteStreamPulse）。静默秒数由它推导，绝不
  // 用计时器伪造进度。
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

  // Esc 停止生成：弹窗 / 命令面板打开时不抢占，正在编辑文本（如改写消息）时交还给编辑框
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
    // stop 引用 sessionId；sessionId 不变时监听器只挂一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const minutes = Math.floor(elapsed / 60)
  const seconds = elapsed % 60
  const timer = `${minutes}:${String(seconds).padStart(2, '0')}`
  // 真实静默 = 现在 − 最后一笔真实事件；不足 3s 视为正在输出（不闪标签）。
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

/** 会话页专用：仅在当前会话流式生成时渲染 */
export const SessionStopPill = ({ sessionId }: { sessionId: string }) => {
  const streaming = useChatStore((state) => Object.hasOwn(state.streaming, sessionId))
  if (!streaming) {
    return null
  }
  return <StopPill sessionId={sessionId} />
}
