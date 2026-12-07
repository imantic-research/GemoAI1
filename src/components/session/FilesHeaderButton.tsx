import { memo, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { useFileTracker } from '../../services/agent/fileTracker.js'
import { toggleFilesPanel, useFilesPanel } from '../files/filesPanelState.js'
import styles from './FilesHeaderButton.module.css'

/**
 * 会话头行 Files 按钮（v1.0.3）：文件实时追踪的入口。
 * - 徽标 = 会话现存文件数（fileTracker 折叠态，非 deleted）；
 * - 智能体执行期间新文件事件 → 徽标脉冲一次（思考追踪的可见反馈）；
 * - 无文件且从未有过文件时安静隐藏（不占头行空间）。
 */
export const FilesHeaderButton = memo(function FilesHeaderButton({ sessionId }: { sessionId: string }) {
  const t = useTranslate()
  const files = useFileTracker((state) => state.bySession[sessionId] ?? [])
  const liveTick = useFileTracker((state) => state.liveTick[sessionId] ?? 0)
  const openFor = useFilesPanel((state) => state.sessionId)
  const active = openFor === sessionId
  const [pulse, setPulse] = useState(false)
  const seenTick = useRef(liveTick)
  if (liveTick !== seenTick.current) {
    seenTick.current = liveTick
    if (!pulse) {
      setPulse(true)
    }
  }
  useEffect(() => {
    if (!pulse) {
      return
    }
    const timer = setTimeout(() => setPulse(false), 1400)
    return () => clearTimeout(timer)
  }, [pulse, liveTick])
  const count = files.filter((file) => file.op !== 'deleted').length
  if (count === 0 && files.length === 0) {
    return null
  }
  return (
    <button
      type="button"
      className={clsx(styles.button, active && styles.active, pulse && styles.pulse)}
      onClick={() => toggleFilesPanel(sessionId)}
      aria-label={t('sessionFilesButton')}
      title={t('sessionFilesButton')}
      aria-pressed={active}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden>
        <path
          d="M3.2 3.4h5.4l3.8 3.8v5.4a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M5.4 8.6h4.6M5.4 11h3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      </svg>
      {count > 0 ? <span className={styles.badge}>{count > 99 ? '99+' : count}</span> : null}
    </button>
  )
})
