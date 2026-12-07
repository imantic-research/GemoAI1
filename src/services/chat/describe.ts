import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus } from '../api/errors.js'
// v1.22.1：服务商内容风控拒绝的识别（持久化形态 —— status + message）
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
    // 导入的历史可能来自不同版本；不识别的文案沿用保存时的原文。
    const message =
      localMessage && isTranslationKey(localMessage.key)
        ? translate(localMessage.key, localMessage.params)
        : reply.error.message
    // 历史补传错误刷新后仍需说明原因，恢复沿用附件卡片或重新生成。
    if (kind === 'upload') {
      return { text: message || translate('uploadFileStatusFailed') }
    }
    if (kind === 'network') {
      return { text: translate('commonNetworkErrorToast') }
    }
    // v9.5.1：配额耗尽（provider 返回 quota_exceeded，等待重试无意义）优先展示明确文案，
    // 不落入 429 的「稍后重试」——误导用户等待。
    if (/quota[_ ]?exceeded/i.test(reply.error.message ?? '')) {
      return { text: message || translate('errorQuotaExceeded') }
    }
    // v1.22.1：服务商内容风控拒绝（「请求因被视为高风险而被拒绝」）——
    // 绝不把服务商原文（可能是用户读不懂的语言）直接摔给用户。诚实本地化：
    // 这是服务商安全引擎的判定（不是 Gemo/网络的错），请求未被处理；
    // 原始报文保真展示（可复制），并给出「切换模型」的行动入口。
    // 分类只认 status + message —— 刷新 / 归档导入后同样成立。
    if (classifyRiskMessage(status, reply.error.message) === 'content-risk') {
      return {
        text: translate('replyRiskRejected'),
        action: 'switchModel',
        detail: reply.error.message || undefined,
      }
    }
    // v1.48.5（用户命令 «افصل أخطاء Mimo API عن أخطاء Firebase»）：上游服务商错误
    // （Worker 错误分类器写入 error.serverType 的 provider_* 机器类型）优先于
    // HTTP 状态归类 —— 即使 Worker 包装成 502，用户也应看到「服务商问题」的真相，
    // 而不是「服务器忙」或更糟的「会话无法验证」。服务商标文保真展示（可复制），
    // 绝不逼用户重新登录 —— 这正是用户规格 6 的根修。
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
        // v1.48.4（401 根修）：Gemo Worker 鉴权拒绝（auth_session）= 会话身份问题
        // （Firebase ID token 过期 / 失效）—— 绝不再误报成「API Key 无效或已被删除」。
        // Worker 报文特征明确（Invalid Firebase ID token … / Missing bearer token），
        // 历史归档里的旧回复同样能据其原文归位；用户自配服务商的真实 Key 错误
        // 才使用「更换 API Key」文案。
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
        // v1.20.1（用户规格 Phase 4 · 消灭不可见失败）：空报错文案绝不显示成空白 ——
        // 旧实现对 message === '' 的错误返回 null，界面什么都不画（中断流 / 协议
        // 拒绝的报错原文为空）。现在按错误种类给诚实的兜底文案：中断 → 响应被
        // 切断；协议 → 响应形状异常；其余 → 通用失败说明。错误永远可见。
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
  // 归档不带结构化错误，错误文案保存在模板中，仍按错误提示展示。
  if (reply.status === 'error' && template) {
    return { text: template }
  }
  // v1.20.1（用户规格 Phase 5B）：历史版本落盘的「done + 零内容」回复（本版本
  // 已在收尾处拦截为 error）—— 刷新后仍要如实说明，绝不渲染无解释的空白。
  if (
    reply.status === 'done' &&
    reply.stopReason !== 'refusal' &&
    !template &&
    !hasRenderableContent(reply)
  ) {
    return { text: translate('errorEmptyResponse') }
  }
  if (reply.stopReason === 'refusal') {
    // 导入的拒绝回复优先展示归档中的模板，普通正文仍不可展示。
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
