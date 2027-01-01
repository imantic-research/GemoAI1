import clsx from 'clsx'
import { useRef, type ReactNode } from 'react'
import { useTranslate, type TranslationMessage, type TranslationKey } from '../../i18n/index.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { openPage } from '../../services/nav.js'
import { IconDownloadOutline16, IconUploadOutline14 } from '../base/icons.js'
import { Button } from '../base/Button.js'
import { ChatSearch } from './ChatSearch.js'
import styles from './DataSettings.module.css'

export type DataStatus = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

export const DataSettings = ({
  busy,
  importStatus,
  exportStatus,
  onSelectImport,
  onExport,
  onDeleteAll,
  exportBusy,
}: {
  busy: boolean
  importStatus: DataStatus
  exportStatus: DataStatus
  onSelectImport: (file: File) => void
  onExport: () => void
  onDeleteAll: () => void
  exportBusy: boolean
}) => {
  const t = useTranslate()
  const sessionCount = useChatStore((state) => state.sessions.length)
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <div className={styles.headerCopy}>
          <h2 className={styles.title}>{t('settingDialogAsideDataOptionLabel')}</h2>
          <p className={styles.subtitle}>
            {sessionCount === 1
              ? '1 local conversation stored on this device.'
              : `${sessionCount} local conversations stored on this device.`}
          </p>
        </div>
        <span className={styles.countBadge}>{sessionCount}</span>
      </header>

      <section className={styles.card}>
        <div className={styles.searchWrap}>
          <ChatSearch />
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionLabel}>Archive &amp; backup</div>
        <div className={styles.card}>
          <DataRow
            label={t('historyImport')}
            description={t('historyImportDescription')}
            status={importStatus}
            action={
              <>
                <Button
                  variant="outlined"
                  size="s"
                  className={styles.actionBtn}
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                >
                  <IconUploadOutline14 />
                  <span>{t('upload')}</span>
                </Button>
                <input
                  ref={inputRef}
                  type="file"
                  accept=".zip,application/zip,application/x-zip-compressed"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) {
                      onSelectImport(file)
                    }
                  }}
                />
              </>
            }
          />
          <DataRow
            label={t('exportAllLabel')}
            description={t('historyExportDescription')}
            status={exportStatus}
            action={
              <Button
                variant="outlined"
                size="s"
                className={styles.actionBtn}
                disabled={busy || exportBusy || sessionCount === 0}
                onClick={onExport}
              >
                <IconDownloadOutline16 />
                <span>{t('exportAllDownload')}</span>
              </Button>
            }
          />
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionLabel}>Danger zone</div>
        <div className={clsx(styles.card, styles.dangerCard)}>
          <DataRow
            label={t('deleteAllSessions')}
            description={t('deleteAllSessionsModalDescription')}
            status={null}
            action={
              <Button
                variant="dangerOutlined"
                size="s"
                className={styles.actionBtn}
                disabled={busy || sessionCount === 0}
                onClick={onDeleteAll}
              >
                {t('delete')}
              </Button>
            }
          />
        </div>
      </section>

      <footer className={styles.legalRow}>
        <button type="button" className={styles.legalLink} onClick={() => openPage('help')}>
          {t('welcomeFooterHelp')}
        </button>
        <span className={styles.legalDot} aria-hidden>·</span>
        <button type="button" className={styles.legalLink} onClick={() => openPage('terms')}>
          {t('welcomeFooterTerms')}
        </button>
        <span className={styles.legalDot} aria-hidden>·</span>
        <button type="button" className={styles.legalLink} onClick={() => openPage('privacy')}>
          {t('welcomeFooterPrivacy')}
        </button>
      </footer>
    </div>
  )
}

const DataRow = ({
  label,
  description,
  status,
  action,
}: {
  label: string
  description?: string
  status: DataStatus
  action: ReactNode
}) => {
  const t = useTranslate()
  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <div className={styles.rowLabel}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.rowDesc, status?.error && styles.rowError)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      <div className={styles.rowAction}>{action}</div>
    </div>
  )
}
