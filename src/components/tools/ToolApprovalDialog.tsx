import { useEffect, useRef } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useToolApproval } from '../../services/tools/approval.js'
import styles from './ToolApprovalDialog.module.css'

/**
 * One modal for the tool approval gate. It renders only while a side-effecting
 * tool call (for example an http_request POST) waits for the user's decision.
 */
export const ToolApprovalDialog = () => {
  const t = useTranslate()
  const pending = useToolApproval((state) => state.pending)
  const decide = useToolApproval((state) => state.decide)
  const allowRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!pending) {
      return
    }
    allowRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Escape means "deny this tool", not "stop the whole reply": keep the
        // composer's global Escape-to-stop shortcut from also firing.
        event.preventDefault()
        event.stopImmediatePropagation()
        decide?.(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [pending, decide])

  if (!pending || !decide) {
    return null
  }
  return (
    <div className={styles.backdrop} role="presentation">
      <div
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="tool-approval-title"
        aria-describedby="tool-approval-body"
        data-testid="tool-approval-dialog"
      >
        <h2 id="tool-approval-title" className={styles.title}>
          {t('toolApprovalTitle')}
        </h2>
        <p id="tool-approval-body" className={styles.body}>
          {t('toolApprovalBody', { tool: pending.tool, action: pending.action })}
        </p>
        <p className={styles.hint}>{t('toolApprovalHint')}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.deny} onClick={() => decide(false)}>
            {t('toolApprovalDeny')}
          </button>
          <button ref={allowRef} type="button" className={styles.allow} onClick={() => decide(true)}>
            {t('toolApprovalAllow')}
          </button>
        </div>
      </div>
    </div>
  )
}
