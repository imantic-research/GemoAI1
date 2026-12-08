import { memo } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { useCloudWorkspace } from '../../services/agent/cloudWorkspace.js'
import { toggleTerminalPanel, useTerminalPanel } from '../terminal/terminalPanelState.js'
import styles from './TerminalHeaderButton.module.css'

export const TerminalHeaderButton = memo(function TerminalHeaderButton({ sessionId }: { sessionId: string }) {
  const t = useTranslate()
  const status = useCloudWorkspace((state) => state.status)
  const openFor = useTerminalPanel((state) => state.sessionId)
  const active = openFor === sessionId
  if (status !== 'available') {
    return null
  }
  return (
    <button
      type="button"
      className={clsx(styles.button, active && styles.active)}
      onClick={() => toggleTerminalPanel(sessionId)}
      aria-label={t('terminalTitle')}
      title={t('terminalTitle')}
      aria-pressed={active}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden>
        <path d="M2 3.5h12v9H2z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        <path
          d="M4.4 6.2l2.4 2.3-2.4 2.3M7.8 11h3.8"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
})
