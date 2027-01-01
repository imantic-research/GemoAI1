import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useUploads } from '../../services/attachments.js'
import { loadFile } from '../../services/chat/db.js'
import type { FileAttachment } from '../../services/chat/types.js'
import { FileCard } from '../files/FileCard.js'
import { openFileView } from '../files/filePreviewState.js'

const useFileUrl = (id: string) => {
  const [fileUrl, setFileUrl] = useState<{ id: string; url: string | null } | null>(null)
  useEffect(() => {
    let objectUrl: string | null = null
    let cancelled = false
    loadFile(id).then((blob) => {
      if (!cancelled) {
        if (blob) {
          try {
            objectUrl = URL.createObjectURL(blob)
          } catch {
            objectUrl = null
          }
        }
        setFileUrl({ id, url: objectUrl })
      }
    })
    return () => {
      cancelled = true
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [id])
  return fileUrl?.id === id ? fileUrl.url : undefined
}

const useUploadState = (file: FileAttachment) =>
  useUploads((state) => {
    if (file.serverId) {
      return null
    }
    const task = state.tasks[file.id]
    return task?.status === 'uploading' || task?.status === 'error' ? task : null
  })

export const MessageFile = ({
  file,
  onRetry,
}: {
  file: FileAttachment
  onRetry: (() => void) | null
}) => {
  const t = useTranslate()
  const url = useFileUrl(file.id)
  const upload = useUploadState(file)
  const uploading = upload?.status === 'uploading'
  const failed = upload?.status === 'error'
  const retryable = failed && upload.retryable
  const errorText = failed ? t(upload.error.key, upload.error.params) : undefined
  const retry = retryable ? onRetry : null

  const openPreview =
    url && !uploading
      ? () =>
          void openFileView({
            name: file.name,
            size: file.size,
            mime: file.mimeType,
            blobUrl: url,
            entry: `attach-${file.id}`,
          })
      : undefined

  return (
    <FileCard
      name={file.name}
      size={file.size}
      status={uploading ? 'uploading' : failed ? 'error' : 'done'}
      local={file.local === true || file.serverId === null}
      thumbnailUrl={file.isImage && url ? url : null}
      error={errorText}
      onRetry={retry ?? undefined}
      onOpen={openPreview}
      onPreview={openPreview}
    />
  )
}
