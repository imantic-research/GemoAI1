import { ApiError } from './client.js'

export type ApiErrorCondition =
  | 'unauthorized'
  | 'forbidden'
  | 'modelMissing'
  | 'timeout'
  | 'insufficientBalance'
  | 'tooLarge'
  | 'rateLimited'
  | 'serverBusy'
  | 'network'
  | 'other'

export const classifyStatus = (status: number | undefined): ApiErrorCondition => {
  if (status === 401) {
    return 'unauthorized'
  }
  if (status === 403) {
    return 'forbidden'
  }
  if (status === 404) {
    return 'modelMissing'
  }
  if (status === 408) {
    return 'timeout'
  }
  if (status === 402) {
    return 'insufficientBalance'
  }
  if (status === 413) {
    return 'tooLarge'
  }
  if (status === 429) {
    return 'rateLimited'
  }
  if ((status ?? 0) >= 500) {
    return 'serverBusy'
  }
  return 'other'
}

export const classifyApiError = (error: unknown): ApiErrorCondition => {
  if (!(error instanceof ApiError)) {
    return 'other'
  }
  if (error.status === undefined) {
    if (error.kind === 'timeout') {
      return 'timeout'
    }
    return error.kind === 'network' ? 'network' : 'other'
  }
  return classifyStatus(error.status)
}

export const isRetryableApiError = (error: unknown): boolean => {
  const condition = classifyApiError(error)
  return (
    !(error instanceof ApiError) ||
    condition === 'network' ||
    condition === 'rateLimited' ||
    condition === 'serverBusy' ||
    condition === 'timeout'
  )
}

export type FileErrorCode = 'fileIdMissing' | 'fileDataMissing' | 'invalidFileId'

const FILE_ERROR_PATTERNS: ReadonlyArray<readonly [FileErrorCode, RegExp]> = [
  ['fileIdMissing', /file_ids do not exist or are not created under your account/i],
  ['fileDataMissing', /file data not found for file_id/i],
  ['invalidFileId', /\.source\.file_id: invalid file_id/i],
]

export const getFileErrorCode = (error: unknown): FileErrorCode | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  return FILE_ERROR_PATTERNS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? null
}

export const extractFileIds = (message: string): string[] => [
  ...new Set(message.match(/file-api-[\w-]+/g) ?? []),
]

export const CONTEXT_OVERFLOW_PATTERN =
  /context\s*(?:length|window)|maximum\s+context|context_length_exceeded|too\s+many\s+(?:tokens|input)|prompt\s+is\s+too\s+long|input\s+length\s+exceeds|exceeds?\s+(?:the\s+)?(?:model's?\s+)?(?:maximum\s+)?(?:context|token)|reduce\s+the\s+length|上下文.{0,8}(?:长度|超出|过长)|超出.{0,8}(?:上下文|长度|限制)/i

/** v3.8.1 — المحرك يصنّف 413 بنفسه (context_overflow)؛ كان فرع تقليص النافذة
 *  يقبل 400 فقط فيظهر الخطأ خاماً عند المزوّدين الذين يجيبون 413. */
export const isContextOverflowError = (error: unknown): boolean => {
  if (!(error instanceof ApiError)) {
    return false
  }
  if (error.status === 413 || error.serverType === 'context_overflow') {
    return true
  }
  return error.status === 400 && CONTEXT_OVERFLOW_PATTERN.test(error.message)
}

export type UploadErrorCode = 'fileCountLimit' | 'storageLimit' | 'parseFailed'

export type UploadErrorInfo = { code: UploadErrorCode; limit?: string }

const PARSE_FAILED_PATTERNS = [
  /You have uploaded an (unsupported|invalid) (file|image)/i,
  /The image is too large to process/i,
  /password-protected/i,
  /Failed to recognize the file/i,
]

export const getUploadErrorInfo = (error: unknown): UploadErrorInfo | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  const { message } = error
  const count = /User file count limit exceeded.*?limit (\d+)/i.exec(message)
  if (count) {
    return { code: 'fileCountLimit', limit: count[1] }
  }
  const storage = /User storage quota exceeded.*?limit ([\d.]+) GB/i.exec(message)
  if (storage) {
    return { code: 'storageLimit', limit: storage[1] }
  }
  if (PARSE_FAILED_PATTERNS.some((pattern) => pattern.test(message))) {
    return { code: 'parseFailed' }
  }
  return null
}
