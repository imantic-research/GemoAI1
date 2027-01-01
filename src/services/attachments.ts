import { create } from 'zustand'
import type { LinkedMessage, TranslationMessage } from '../i18n/index.js'
import { classifyApiError, getUploadErrorInfo } from './api/errors.js'
import type { FilePurpose } from './api/types.js'
import { ACCEPT_FILE_EXTS } from './uploadExts.js'
/** A zip stays a plain attachment in chat-only Gemo (no workspace import). */
const isZipName = (name: string) => name.toLowerCase().endsWith('.zip')

export const ACCEPTED_EXTS = ACCEPT_FILE_EXTS
export const ACCEPT = ACCEPTED_EXTS.map((ext) => `.${ext}`).join(',')
const ACCEPTED_EXT_SET = new Set<string>(ACCEPTED_EXTS)
export const MAX_SIZE_MB = 64
export const MAX_USER_DATA_SIZE_MB = 32
export const MAX_ZIP_SIZE_MB = 50
export const MAX_COUNT = 50

export const getFileExt = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Case-insensitive by construction: the set is lowercased and so is the probe. */
export const isAcceptedExt = (name: string) => ACCEPTED_EXT_SET.has(getFileExt(name))

const LAYOUT_RECOGNITION_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx'])

export const getUploadPurpose = (name: string, isImage: boolean): FilePurpose | null => {
  if (isImage) {
    return null
  }
  return LAYOUT_RECOGNITION_EXTS.has(getFileExt(name)) ? 'rich_layout_recognition' : 'user_data'
}

const getMaxSizeMB = (file: File) =>
  isZipName(file.name)
    ? MAX_ZIP_SIZE_MB
    : getUploadPurpose(file.name, isImage(resolveMimeType(file))) === 'user_data'
      ? MAX_USER_DATA_SIZE_MB
      : MAX_SIZE_MB

export const validateFiles = (files: File[], currentCount: number): TranslationMessage | null => {
  if (
    files.some(
      (file) => !isZipName(file.name) && !isAcceptedExt(file.name) && !isImage(resolveMimeType(file))
    )
  ) {
    return { key: 'uploadUnsupportedFormat' }
  }
  const oversized = files.find((file) => file.size > getMaxSizeMB(file) * 1024 * 1024)
  if (oversized) {
    return { key: 'uploadMaxMBSize', params: { size: getMaxSizeMB(oversized) } }
  }
  if (currentCount + files.length > MAX_COUNT) {
    return { key: 'uploadMaxFiles', params: { count: MAX_COUNT } }
  }
  return null
}

export const describeUploadError = (error: unknown): TranslationMessage => {
  if (classifyApiError(error) === 'serverBusy') {
    return { key: 'uploadServerBusy' }
  }
  if (getUploadErrorInfo(error)?.code === 'parseFailed') {
    return { key: 'uploadParseFailed' }
  }
  return { key: 'uploadFileStatusFailed' }
}

type NoticeListener = (notice: LinkedMessage) => void
const noticeListeners = new Set<NoticeListener>()

export const onUploadNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

const DELETE_FILE_DOCS_URL = 'https://api-docs.deepseek.com/api/delete-file'

export const describeUploadQuota = (error: unknown): LinkedMessage | undefined => {
  const info = getUploadErrorInfo(error)
  const link = { key: 'uploadDeleteFiles', href: DELETE_FILE_DOCS_URL } as const
  if (info?.code === 'fileCountLimit') {
    return { type: 'error', key: 'uploadFileCountLimit', params: { limit: info.limit ?? '' }, link }
  }
  if (info?.code === 'storageLimit') {
    return { type: 'error', key: 'uploadStorageLimit', params: { limit: info.limit ?? '' }, link }
  }
  return undefined
}

export type UploadTask =
  | { status: 'uploading' }
  /**
   * `local: true` = the file stays on this device (IndexedDB) and is never
   * uploaded. `serverId` is then null — a fake `local:<id>` server id is
   * never produced or sent to the API.
   */
  | { status: 'done'; serverId: string | null; local?: boolean }
  | { status: 'error'; error: TranslationMessage; retryable: boolean }

type UploadState = { tasks: Record<string, UploadTask> }

export const useUploads = create<UploadState>(() => ({ tasks: {} }))

const setTask = (id: string, task: UploadTask | null) =>
  useUploads.setState((state) => ({
    tasks: task
      ? { ...state.tasks, [id]: task }
      : Object.fromEntries(Object.entries(state.tasks).filter(([key]) => key !== id)),
  }))

export const pruneSentUploads = (sentFileIds: string[]) => {
  const sent = new Set(sentFileIds)
  useUploads.setState((state) => ({
    tasks: Object.fromEntries(
      Object.entries(state.tasks).filter(
        ([id, task]) => !(sent.has(id) && task.status === 'done')
      )
    ),
  }))
}

const pending = new Map<string, { promise: Promise<string>; controller: AbortController }>()

/**
 * Explicit local mode. Gemo has no server-side file-upload endpoint, so the
 * attachment is kept only in the local chat store for preview and for inline
 * text extraction. It returns null (no server id) and marks the task local so
 * every caller can see that nothing was uploaded.
 */
export const uploadAttachment = (
  _apiKey: string,
  id: string,
  _blob: Blob,
  _name: string,
  _isImage: boolean
): Promise<string | null> => {
  setTask(id, { status: 'done', serverId: null, local: true })
  return Promise.resolve(null)
}

export const cancelUpload = (id: string) => {
  pending.get(id)?.controller.abort()
  setTask(id, null)
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  pjpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  jxl: 'image/jxl',
  svg: 'image/svg+xml',
  svgz: 'image/svg+xml',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
}

export const resolveMimeType = (file: File) =>
  MIME_BY_EXT[getFileExt(file.name)] || file.type || ''

export const isImage = (mimeType: string) => mimeType.startsWith('image/')

export const getExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
}

export const formatSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
