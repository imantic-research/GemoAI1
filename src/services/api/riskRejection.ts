import { ApiError } from './client.js'
import { classifyChatErrorKind } from '../providers/operationRegistry.js'

const RISK_REJECTION_RE = new RegExp(
  [
    '高风险',
    '高危',
    '风控',
    '敏感内容',
    '内容敏感',
    '违规内容',
    '涉嫌违规',
    '被(?:安全|审核|风控|内容)[^。！？]{0,16}拒绝',
    '因[^。！？]{0,12}(?:风险|敏感|违规)[^。！？]{0,8}拒绝',
    '违反[^。！？]{0,12}(?:政策|规定|法律|社区|内容)',
    // ---- English ----
    'high[ -]?risk',
    'content[ _-]filter',
    'content(?:[- ]filtering| moderation)',
    'moderation (?:policy|system|filter|layer)',
    'safety (?:system|policy|filter|guideline|check|layer)',
    'sensitive content',
    'inappropriate content',
    'harmful (?:content|request)',
    'unsafe content',
    'violat(?:es?|ed|ing) (?:our|the|content|usage|safety|provider|applicable)',
    '(?:deemed|considered|classified|flagged|identified|marked) as (?:high[ -]?risk|sensitive|unsafe|harmful|inappropriate|violating)',
    'rejected (?:due to|because of|for) [^.,;！？。]{0,32}(?:risk|safety|policy|sensitiv|moderation|filter)',
    'policy (?:violation|restrictions?)',
    'flagged (?:as|by) (?:our|the)? ?(?:content|risk|safety|moderation)',
  ].join('|'),
  'i'
)

const RISK_REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 403, 422, 451])

export const classifyRiskMessage = (
  status: number | undefined,
  message: string | null | undefined
): 'content-risk' | null => {
  if (!message || !RISK_REJECTION_RE.test(message)) {
    return null
  }
  if (classifyChatErrorKind(message) === 'model') {
    return null
  }
  if (status === undefined || RISK_REJECTION_STATUSES.has(status)) {
    return 'content-risk'
  }
  return null
}

export const classifyRiskRejection = (error: unknown): 'content-risk' | null => {
  if (!(error instanceof ApiError)) {
    return null
  }
  return classifyRiskMessage(error.status, error.message)
}

export const isProviderRiskRejection = (error: unknown): boolean =>
  classifyRiskRejection(error) !== null

export const RISK_STAGE_NOTE =
  'provider content-risk engine rejected this request (not processed) — not a Gemo or network fault; reword the request or switch model/provider'
