import { ApiError } from './client.js'

/**
 * 接口失败的统一分类。各调用方按自己的场景给同一种情况配不同文案，
 * 例如余额不足在回答、上传、朗读里措辞不同，所以这里只归类，不生成文案。
 */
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

/** 按 HTTP 状态码归类；没有状态码（请求没到达服务端）时按网络问题处理 */
export const classifyStatus = (status: number | undefined): ApiErrorCondition => {
  if (status === 401) {
    return 'unauthorized'
  }
  // v1.18.4.1 (P1): 403/404/408 كانت تقع في 'other' بلا تمييز — forbidden
  // (مفتاح صالح لكن لا صلاحية للموديل/النقطة)، modelMissing (موديل غير موجود
  // عند المزوّد)، timeout (مهلة العميل). التمييز يمنح رفض إعادة المحاولة
  // الصحيح: إعادة محاولة 403/404 عديمة الجدوى تمامًا كـ 401.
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
  // v1.20.1：timeout 独立种类（连接 / 首响应 / 流空闲）—— 不再落 network 或 other
  if (error.status === undefined) {
    if (error.kind === 'timeout') {
      return 'timeout'
    }
    return error.kind === 'network' ? 'network' : 'other'
  }
  return classifyStatus(error.status)
}

/** 重试可能成功的情况：网络、限流、服务端繁忙、超时；参数或鉴权类错误重试无用 */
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

/** 服务端判定附件失效的情况：本地有原件时重新上传即可自愈 */
export type FileErrorCode = 'fileIdMissing' | 'fileDataMissing' | 'invalidFileId'

/** 400 只带 message 文本，按文案前缀区分；顺序无关，互不重叠 */
const FILE_ERROR_PATTERNS: ReadonlyArray<readonly [FileErrorCode, RegExp]> = [
  ['fileIdMissing', /file_ids do not exist or are not created under your account/i],
  ['fileDataMissing', /file data not found for file_id/i],
  ['invalidFileId', /\.source\.file_id: invalid file_id/i],
]

/**
 * 只识别「附件 file_id 失效」这一类 400：服务端查不到文件、文件数据丢失、file_id 格式非法。
 * 其余错误（限流、余额、purpose 不合规等）不在这里处理，保持原有失败提示。
 */
export const getFileErrorCode = (error: unknown): FileErrorCode | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  return FILE_ERROR_PATTERNS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? null
}

/** 从报错文案里取出服务端 file_id，用于只重置真正失效的附件 */
export const extractFileIds = (message: string): string[] => [
  ...new Set(message.match(/file-api-[\w-]+/g) ?? []),
]

/**
 * v1.24.1：服务商回「上下文超出窗口」的典型报错（400 + 常见措辞 —— OpenAI /
 * Anthropic / DeepSeek / 各兼容网关的措辞并集，含中英）。命中即由 stream.ts 的
 * overflow 恢复路径按档位收缩窗口假设并重发，任务不丢。
 * 注意：绝不匹配内容风控 / 配额 / 模型不存在类报文 —— 那些是另一条恢复路径。
 */
export const isContextOverflowError = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status === 400 &&
  /context\s*(?:length|window)|maximum\s+context|context_length_exceeded|too\s+many\s+(?:tokens|input)|prompt\s+is\s+too\s+long|input\s+length\s+exceeds|exceeds?\s+(?:the\s+)?(?:model's?\s+)?(?:maximum\s+)?(?:context|token)|reduce\s+the\s+length|上下文.{0,8}(?:长度|超出|过长)|超出.{0,8}(?:上下文|长度|限制)/i.test(
    error.message
  )

/** 上传失败里能识别出具体原因的情况；其余统一按「上传失败」处理 */
export type UploadErrorCode = 'fileCountLimit' | 'storageLimit' | 'parseFailed'

export type UploadErrorInfo = { code: UploadErrorCode; limit?: string }

/** 服务端无法解析文件内容：图片损坏或尺寸过大、格式不受支持、加密、文档解析失败 */
const PARSE_FAILED_PATTERNS = [
  /You have uploaded an (unsupported|invalid) (file|image)/i,
  /The image is too large to process/i,
  /password-protected/i,
  /Failed to recognize the file/i,
]

/**
 * 识别 Files API 上传的 400。配额类文案带上限数值，单个 Key 与账号合计（across all sub keys）共用同一提示。
 */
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
