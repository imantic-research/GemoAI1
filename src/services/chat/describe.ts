import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus } from '../api/errors.js'
import { classifyRiskMessage } from '../api/riskRejection.js'
import type { AssistantMessage } from './types.js'
import { hasRenderableContent } from './reply.js'

export type Notice = {
  text: string
  /** 模板答复使用正文样式；其余统一为红色错误提示。 */
  presentation?: 'response'
  /** 需要用户处理的问题附带的操作 */
  action?: 'apiKey' | 'topUp' | 'switchModel' | 'signIn'
  /** v1.22.1：服务商原始报文（内容风控等）—— 灰色小字如实展示、可复制，真相不丢 */
  detail?: string
}

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    const { kind, status, localMessage } = reply.error
    const message =
      localMessage && isTranslationKey(localMessage.key)
        ? translate(localMessage.key, localMessage.params)
        : reply.error.message
    if (kind === 'upload') {
      return { text: message || translate('uploadFileStatusFailed') }
    }
    if (kind === 'network') {
      return { text: translate('commonNetworkErrorToast') }
    }
    if (/quota[_ ]?exceeded/i.test(reply.error.message ?? '')) {
      return { text: message || translate('errorQuotaExceeded') }
    }
    if (classifyRiskMessage(status, reply.error.message) === 'content-risk') {
      return {
        text: translate('replyRiskRejected'),
        action: 'switchModel',
        detail: reply.error.message || undefined,
      }
    }
    const serverType = reply.error.serverType ?? ''
    if (/^provider_(auth|forbidden|unconfigured)$/.test(serverType)) {
      return { text: translate('replyProviderKeyError'), detail: message || undefined }
    }
    if (/^provider_rate_limited$/.test(serverType)) {
      return { text: translate('replyRateLimited'), detail: message || undefined }
    }
    if (/^provider_insufficient_balance$/.test(serverType)) {
      return { text: translate('replyInsufficientBalance'), action: 'topUp', detail: message || undefined }
    }
    if (/^provider_(error|content_filter)$/.test(serverType)) {
      return { text: translate('replyProviderUpstreamError'), detail: message || undefined }
    }
    switch (classifyStatus(status)) {
      case 'unauthorized': {
        const raw = reply.error.message ?? ''
        if (
          reply.error.localMessage?.key === 'replySessionExpired' ||
          /auth_session|invalid firebase id token|missing bearer/i.test(raw)
        ) {
          return { text: translate('replySessionExpired'), action: 'signIn' }
        }
        return { text: translate('replyInvalidApiKey'), action: 'apiKey' }
      }
      case 'insufficientBalance':
        return { text: translate('replyInsufficientBalance'), action: 'topUp' }
      case 'rateLimited':
        return { text: translate('replyRateLimited') }
      case 'serverBusy':
        return { text: translate('completionServerBusyToast') }
      default:
        if (message) {
          return { text: message }
        }
        if (kind === 'interrupted') {
          return { text: translate('errorResponseInterrupted') }
        }
        if (kind === 'protocol') {
          return { text: translate('errorResponseProtocol') }
        }
        if (kind === 'timeout') {
          return { text: translate('errorResponseTimeout') }
        }
        return { text: translate('errorResponseUnknown') }
    }
  }
  const template = getTemplateText(reply)
  if (reply.status === 'error' && template) {
    return { text: template }
  }
  if (
    reply.status === 'done' &&
    reply.stopReason !== 'refusal' &&
    !template &&
    !hasRenderableContent(reply)
  ) {
    return { text: translate('errorEmptyResponse') }
  }
  if (reply.stopReason === 'refusal') {
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
