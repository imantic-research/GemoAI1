import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus } from '../api/errors.js'
import { classifyRiskMessage } from '../api/riskRejection.js'
import type { AssistantMessage } from './types.js'
import { hasRenderableContent } from './reply.js'

export type Notice = {
  text: string
  presentation?: 'response'
  action?: 'apiKey' | 'topUp' | 'switchModel' | 'signIn'
  detail?: string
  /** v2.7 — سياق العرض: «error» أحمر كامل، «soft» تحذير هادئ (اقتطاع). */
  tone?: 'error' | 'soft'
}

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

export const describeReply = (reply: AssistantMessage): Notice | null => {
  const notice = describeReplyNotice(reply)
  // v2.7 — كل إشعار بلا نبرة صريحة هو خطأ (أمر «بي احمر بي دقه»): الرفض
  // والفشل والعطل أحمر كامل؛ الاقطاع (max_tokens) وحده «soft» هادئ.
  if (notice && !notice.tone) {
    notice.tone = 'error'
  }
  return notice
}

const describeReplyNotice = (reply: AssistantMessage): Notice | null => {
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
      // v2.10.1 — not every "network" error is the user's connection: a
      // provider outage (upstream 503 / response.failed) reaches the client
      // as provider_unavailable with a real message. Show that truth instead
      // of a generic "check your network status" when the message is not a
      // browser network failure.
      const detail = (reply.error.message ?? '').trim()
      const generic =
        !detail ||
        /^(failed to fetch|network\s?error|load failed|network request failed|fetch failed|the operation was aborted\.?|aborted)$/i.test(
          detail
        )
      if (!generic) {
        const serverType = reply.error.serverType ?? ''
        if (/^provider_(error|unavailable|content_filter)$/.test(serverType)) {
          return { text: translate('replyProviderUpstreamError'), detail }
        }
        return { text: detail }
      }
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
    // v3.0 — الحد اليومي الكلاودي (10M توكن/يوم): الرسالة من السيرفر تحمل
    // العدّاد والخطة، فتُعرض كما هي مع زر فتح صفحة الاستخدام (switchModel
    // يفتح منتقي النماذج؛ صفحة الاستخدام أقرب مسار للعدّاد).
    if (/^daily_limit_reached$/.test(serverType)) {
      return { text: translate('replyDailyLimitReached'), detail: message || undefined }
    }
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
  // v2.1 (S6) — فلترة المحتوى دلالة مستقلة، لا تُختلط برفض مُصاغ.
  if (reply.stopReason === 'content_filter') {
    return { text: translate('replyContentFiltered') }
  }
  // v2.1 (S2) — بلوغ حد التوكنات ليس اكتمالًا طبيعيًا: يظهر الاقتطاع بوضوح.
  if (reply.status === 'done' && reply.stopReason === 'max_tokens' && !template && hasRenderableContent(reply)) {
    return { text: translate('replyTruncated'), tone: 'soft' }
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
