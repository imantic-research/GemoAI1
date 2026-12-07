import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useState } from 'react'
import { IconDownloadOutline16, IconEyeOutline16, IconPlayMediaOutline16 } from '../base/icons.js'
import { ChevronRight } from 'lucide-react'
import { Tooltip } from '../base/Tooltip.js'
import type { DeliveryFile } from '../../services/chat/fileDelivery.js'
import { downloadFile, formatBytes } from '../../services/chat/fileDelivery.js'
import { openFileView } from '../files/filePreviewState.js'
import { openFilesPanel } from '../files/filesPanelState.js'
import { FileIcon } from '../files/FileIcon.js'
import { isWebProject } from '../../services/preview/webPreview.js'
import { openLiveProject } from '../../services/preview/webProjectState.js'
import { listWorkspaceTree, readWorkspaceEntry } from '../../services/agent/workspaceFsTools.js'
import styles from './ProjectFiles.module.css'

const FileRow = ({ file, index, sessionId }: { file: DeliveryFile; index: number; sessionId?: string }) => {
  const t = useTranslate()
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? (file.name.slice(dot + 1) || '?') : '?'
  const slash = file.name.lastIndexOf('/')
  const dir = slash >= 0 ? (file.name.slice(0, slash + 1)) : ''
  const base = slash >= 0 ? (file.name.slice(slash + 1)) : file.name
  return (
    <div
      className={styles.fileRow}
      style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
      title={file.name}
    >
      <span className={styles.fileIconBox}>
        <FileIcon ext={ext.toUpperCase().slice(0, 4)} />
      </span>
      <span className={styles.fileText}>
        <span className={styles.fileName}>
          {dir ? <span className={styles.fileDir}>{dir}</span> : null}
          {base}
        </span>
        <span className={styles.fileMeta}>
          {ext.toUpperCase()} · {formatBytes(file.bytes)}
        </span>
      </span>
      {}
      {}
      <button
        type="button"
        className={styles.openButton}
        aria-label={t('deliveryPreview')}
        title={t('deliveryPreview')}
        onClick={() => {
          void (async () => {
            let text = file.code
            try {
              if (sessionId) {
                const live = await readWorkspaceEntry(sessionId, file.name)
                if (typeof live === 'string' && live.length > 0) {
                  text = live
                }
              }
            } catch {
            }
            void openFileView({
              name: file.name,
              size: file.bytes,
              text,
              language: file.language || ext,
              entry: sessionId
                ? `tracker-${sessionId}/${file.name}`
                : `delivery-${file.name}-${file.code.length}`,
            })
          })()
        }}
      >
        Open
        <ChevronRight size={13} strokeWidth={2} aria-hidden />
      </button>
      <button
        type="button"
        className={styles.fileAction}
        aria-label={t('deliveryDownloadFile')}
        title={t('deliveryDownloadFile')}
        onClick={() => downloadFile(file)}
      >
        <IconDownloadOutline16 />
      </button>
    </div>
  )
}

export const ProjectFiles = memo(function ProjectFiles({
  files,
  projectName,
  sessionId,
}: {
  files: DeliveryFile[]
  projectName: string
  sessionId?: string
}) {
  const t = useTranslate()
  const [zipping, setZipping] = useState(false)
  const [openingLive, setOpeningLive] = useState(false)
  useEffect(() => {
    if (!zipping) {
      return
    }
    const timer = setTimeout(() => setZipping(false), 1200)
    return () => clearTimeout(timer)
  }, [zipping])
  if (files.length === 0) {
    return null
  }
  const webProject = isWebProject(files)
  const openLive = async () => {
    setOpeningLive(true)
    try {
      const byName = new Map<string, { name: string; language: string; content: string }>()
      const webExt = /\.(html?|css|mjs|js|json|svg)$/i
      for (const file of files) {
        if (webExt.test(file.name)) {
          byName.set(file.name, { name: file.name, language: file.language, content: file.code })
        }
      }
      if (sessionId) {
        try {
          const listed = (await listWorkspaceTree(sessionId)).filter((file) => webExt.test(file.path))
          for (const file of listed) {
            const content = await readWorkspaceEntry(sessionId, file.path)
            if (content !== null && content.trim().length > 0) {
              byName.set(file.path, { name: file.path, language: '', content })
            }
          }
        } catch {
        }
      }
      const liveFiles = [...byName.values()]
      const totalBytes = liveFiles.reduce((sum, file) => sum + file.content.length, 0)
      const entry = `proj-${liveFiles.map((file) => file.name).sort().join('|')}-${totalBytes}`
      let server: { base: string; entry: string } | undefined
      if (sessionId) {
        try {
          const { isPreviewServerReady, publishPreviewProject, previewServerUrl, normalizePreviewPath } =
            await import('../../services/preview/previewServer.js')
          if (await isPreviewServerReady()) {
            const htmlEntry =
              liveFiles.find((file) => /^index\.html?$/i.test(file.name))?.name ??
              liveFiles.find((file) => /\.html?$/i.test(file.name))?.name
            const published = await publishPreviewProject(
              sessionId,
              liveFiles.map((file) => ({ name: file.name, content: file.content })),
              htmlEntry
            )
            if (published.ok) {
              const publishedEntry = normalizePreviewPath(htmlEntry ?? '') ?? 'index.html'
              server = { base: previewServerUrl(sessionId, publishedEntry), entry: publishedEntry }
            }
          }
        } catch {
          server = undefined
        }
      }
      openLiveProject(entry, projectName || 'Live project', liveFiles, sessionId ?? undefined, server)
    } finally {
      setOpeningLive(false)
    }
  }
  return (
    <div className={styles.card}>
      <div className={styles.head}>
        {}
        {sessionId ? (
          <Tooltip content={t('filesPanelViewAll')}>
            <button
              type="button"
              className={styles.zipButton}
              aria-label={t('filesPanelViewAll')}
              onClick={() => openFilesPanel(sessionId)}
            >
              <IconEyeOutline16 />
            </button>
          </Tooltip>
        ) : null}
        {webProject ? (
          <Tooltip content={t('liveProjectOpen')}>
            <button
              type="button"
              className={clsx(styles.zipButton, styles.liveButton)}
              aria-label={t('liveProjectOpen')}
              disabled={openingLive}
              onClick={() => {
                void openLive()
              }}
            >
              <IconPlayMediaOutline16 />
              <span className={styles.liveLabel}>{t('liveProjectOpen')}</span>
            </button>
          </Tooltip>
        ) : null}
        {}
        <Tooltip content={t('deliveryDownloadZip')}>
          <button
            type="button"
            className={clsx(styles.zipButton, zipping && styles.zipButtonDone)}
            aria-label={t('deliveryDownloadZip')}
            onClick={() => {
              setZipping(true)
              void import('../../services/chat/fileDelivery.js').then((module) => {
                module.downloadProjectZip(files, projectName)
              })
            }}
          >
            <IconDownloadOutline16 />
          </button>
        </Tooltip>
      </div>
      <div className={styles.list}>
        {files.map((file, index) => (
          <FileRow key={file.name} file={file} index={index} sessionId={sessionId} />
        ))}
      </div>
    </div>
  )
})
