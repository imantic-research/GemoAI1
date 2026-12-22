import clsx from 'clsx'
import type { ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import { IconCloseFill14, IconEyeOutline16, IconRefreshOutline16 } from '../base/icons.js'
import { FileIcon } from './FileIcon.js'
import styles from './FileCard.module.css'

export const FileCard = ({
  name,
  size,
  status = 'done',
  local = false,
  error,
  onRetry,
  onRemove,
  onOpen,
  onPreview,
}: {
  name: string
  size: number
  status?: 'uploading' | 'done' | 'error'
  /** File stays on this device (local preview only — not uploaded). */
  local?: boolean
  error?: string
  onRetry?: () => void
  onRemove?: () => void
  onOpen?: () => void
  onPreview?: () => void
}) => {
  const t = useTranslate()
  const ext = getExtension(name)
  let icon: ReactNode = <FileIcon ext={ext} />
  let description = [ext, formatSize(size)].filter(Boolean).join(' ')
  if (status === 'uploading') {
    icon = <span className={styles.spinner} />
    description = t('uploadFileStatusUploading')
  } else if (status === 'error') {
    if (onRetry) {
      icon = <IconRefreshOutline16 />
    }
    description = error ?? t('uploadFileStatusFailed')
  } else if (local) {
    description = t('uploadFileStatusLocal')
  }
  const onClick = status === 'error' ? onRetry : status === 'done' ? onOpen : undefined
  return (
    <div
      className={clsx(
        styles.card,
        onRemove && styles.editable,
        status === 'error' && (onRemove || onRetry) && styles.failed,
        onClick && styles.clickable
      )}
      title={
        status === 'error'
          ? onRetry
            ? t('uploadRetry', { message: description })
            : description
          : name
      }
      onClick={onClick}
    >
      <div className={clsx(styles.icon, status === 'error' && onRetry && styles.retry)}>{icon}</div>
      <div className={styles.content}>
        <div className={styles.caption}>{name}</div>
        <div className={styles.subCaption}>{description}</div>
      </div>
      {onPreview && status !== 'uploading' ? (
        <button
          type="button"
          className={styles.preview}
          aria-label={t('filePreviewOpen')}
          title={t('filePreviewOpen')}
          onClick={(event) => {
            event.stopPropagation()
            onPreview()
          }}
        >
          <IconEyeOutline16 />
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className={clsx(styles.remove, status === 'error' && !onRetry && styles.invalidRemove)}
          aria-label={t('delete')}
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
        >
          <IconCloseFill14 />
        </button>
      ) : null}
    </div>
  )
}
