import { ApiError } from './client.js'
import { classifyChatErrorKind } from '../providers/operationRegistry.js'

/**
 * v1.22.1 — Provider Content-Risk Rejection Intelligence（生产实测根修）。
 *
 * 真实用户会话（MiMo Token Plan, 2026-11）：任何请求 —— 包括「Creat file html」
 * 这类无害指令 —— 都被服务商内容风控以「请求因被视为高风险而被拒绝 · 您的请求
 * 未处理」拒绝。旧行为：Gemo 把服务商原文原样摔在用户脸上（对非中文用户是不可
 * 读的墙），用户反复重试撞同一堵墙，且没有任何一句说明「这不是 Gemo 或网络的错，
 * 是服务商的安全引擎拒绝了这次请求」。
 *
 * 根修三层：
 *  1. 分类（本模块）：从服务商真实报文中识别「内容风控拒绝」这一类失败
 *     —— 多语言模式（中/英），带诚实的排除规则（模型级拒绝 / 限流 / 鉴权
 *     / 配额绝不是内容风控，绝不误判）；
 *  2. 呈现（describe.ts）：落成诚实、本地化的提示 + 可复制的原始报文 +
 *     「切换模型」行动入口 —— 用户第一次就知道墙在哪里、能做什么；
 *  3. 记录（stream.ts）：内容风控是「内容 × 服务商」的判定，绝不是模型能力
 *     证据 —— 显式跳过 chat.completion 回执（不能因为一句无害请求被风控拦下
 *     就把整个模型禁用七天）。
 *
 * 铁律：这里只识别、只呈现、只指路 —— 绝不替服务商放行内容，绝不静默重试
 * （同一内容重发只会再撞一次墙），绝不把责任推给用户或网络。
 */

/**
 * 内容风控拒绝的识别模式（服务商真实报文的语言工厂是中英混合）：
 * - 中文：高风险 / 风控 / 敏感 / 违规 / 安全审核拒绝 ……（MiMo 原文：
 *   「请求因被视为高风险而被拒绝」）；
 * - 英文：content filter / moderation / safety policy / high-risk /
 *   flagged / violates policy ……（OpenAI content_filter、Azure content
 *   filter、各家自建风控的常见措辞）。
 *
 * 全部模式都要求与「拒绝/未处理」语境共现或自身已含判定语义 —— 避免把
 * 「risk assessment doc」这类正常讨论误判成失败分类。
 */
const RISK_REJECTION_RE = new RegExp(
  [
    // ---- 中文（MiMo / 国内容量网关的真实报文） ----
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

/** 风控拒绝典型落在这些状态码上；流内错误帧没有状态码（kind: 'stream'） */
const RISK_REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 403, 422, 451])

/**
 * 内容风控分类（持久化形态可用 —— 只依赖 status + message，刷新/归档后同样能判）。
 * 返回 'content-risk' 或 null。
 *
 * 优先级：模型级拒绝（operationRegistry 的真实报文模式）先判 —— 「Unsupported
 * model」这类报文永远不落入内容风控（能力回执层拥有它）；内容风控第二。
 */
export const classifyRiskMessage = (
  status: number | undefined,
  message: string | null | undefined
): 'content-risk' | null => {
  if (!message || !RISK_REJECTION_RE.test(message)) {
    return null
  }
  // 模型级拒绝优先：能力回执的领地，绝不重叠（「Unsupported model」≠ 风控）
  if (classifyChatErrorKind(message) === 'model') {
    return null
  }
  // 流内错误帧（kind:'stream'）没有 HTTP 状态码 —— 报文本身已是判定证据；
  // HTTP 层只接受风控典型状态码，避免把网络代理的杂散文案误判。
  if (status === undefined || RISK_REJECTION_STATUSES.has(status)) {
    return 'content-risk'
  }
  return null
}

/** ApiError 形态的便捷包装（stream.ts 的 catch 分支用） */
export const classifyRiskRejection = (error: unknown): 'content-risk' | null => {
  if (!(error instanceof ApiError)) {
    return null
  }
  return classifyRiskMessage(error.status, error.message)
}

/** 布尔便捷判定（调用方 if 分支用） */
export const isProviderRiskRejection = (error: unknown): boolean =>
  classifyRiskRejection(error) !== null

/**
 * v1.22.1：风控拒绝到达时的诚实时间线阶段行（chat 与 agent 共用一份真话）。
 * 只描述事实与出路，绝不推测内容「为什么敏感」，绝不出现威胁性措辞。
 */
export const RISK_STAGE_NOTE =
  'provider content-risk engine rejected this request (not processed) — not a Gemo or network fault; reword the request or switch model/provider'
