import { memo } from 'react'
import { resolveMimeType, useUploads, type UploadTask } from '../../services/attachments.js'
import type { DraftAttachment } from '../../services/chat/drafts.js'
import { useTranslate } from '../../i18n/index.js'
import { FileCard } from '../files/FileCard.js'
import { openFileView } from '../files/filePreviewState.js'
import styles from './ChatInput.module.css'

const UPLOADING: UploadTask = { status: 'uploading' }

export const DraftAttachments = memo(function DraftAttachments({
  items,
  onRetry,
  onRemove,
}: {
  items: DraftAttachment[]
  onRetry: (id: string) => void
  onRemove: (id: string) => void
}) {
  if (items.length === 0) {
    return null
  }
  return (
    <div className={styles.attachments}>
      {items.map((item) => (
        <AttachmentItem
          key={item.id}
          item={item}
          onRetry={() => onRetry(item.id)}
          onRemove={() => onRemove(item.id)}
        />
      ))}
    </div>
  )
})

const AttachmentItem = ({
  item,
  onRetry,
  onRemove,
}: {
  item: DraftAttachment
  onRetry: () => void
  onRemove: () => void
}) => {
  const t = useTranslate()
  const task = useUploads((state) => state.tasks[item.id] ?? UPLOADING)
  const status = task.status
  const error = task.status === 'error' ? t(task.error.key, task.error.params) : undefined
  const retry = task.status === 'error' && task.retryable ? onRetry : undefined
  const local = task.status === 'done' && task.local === true
  const openPreview = () => {
    void openFileView({
      name: item.file.name,
      size: item.file.size,
      mime: resolveMimeType(item.file),
      file: item.file,
      entry: `draft-${item.id}`,
    })
  }

  return (
    <FileCard
      name={item.file.name}
      size={item.file.size}
      status={status}
      local={local}
      compact
      thumbnailUrl={item.isImage ? item.previewUrl : null}
      error={error}
      onRetry={retry}
      onRemove={onRemove}
      onPreview={openPreview}
    />
  )
}
