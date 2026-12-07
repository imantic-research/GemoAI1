import type { OpenAIChatMessage } from '../api/openai.js'
import { estimateMessagesTokens } from './tokenEstimate.js'

/**
 * Context Compaction（v1.0.9 Graduated Compaction）：
 * agent trail 接近预算时的压缩 —— 保留全部 tool_call / tool 配对结构
 * （OpenAI 协议要求），把较早的工具输出收敛为摘要，注入一段「已完成的总结」
 * 系统消息。绝不静默丢弃未应答的 tool_calls。
 *
 * v1.0.9 根因修复（对照 v9.5.1）：
 *  - 触发过晚：40% 窗口 ≈ 128K 模型要堆 ~52K token 垃圾才压缩 → 改 22% 提前管理；
 *  - 悬崖式截断：老输出一刀切到 220 字符，模型丢失中间过程 → 改三级阶梯
 *    （最近 RECENT_FULL 条保全文 → 次新 SOFT_KEEP 条保 1000 字符 → 更早保 240）；
 *  - 估算失真：chars/4 对阿拉伯语 / 中日韩低估 2–3 倍 → 统一走 tokenEstimate。
 */

/** 阶梯 1：最近 N 条工具输出保留全文 */
const RECENT_FULL = 4
/** 阶梯 2：次新 N 条保留 SOFT_LIMIT 字符（过程上下文仍然可用） */
const SOFT_KEEP = 6
const SOFT_LIMIT = 1000
/** 阶梯 3：更早的工具输出保留的字符数（只留锚点） */
const OLD_TOOL_LIMIT = 240

/** token 估算：统一多语言口径（tokenEstimate.ts 是全应用唯一估算器） */
export const estimateTokens = (messages: OpenAIChatMessage[]): number =>
  estimateMessagesTokens(messages)

/** 压缩 agent trail：三级阶梯截断老工具输出 + 注入完成总结；配对结构保持完整 */
export const compactAgentTrail = (
  trail: OpenAIChatMessage[],
  budgetTokens: number
): { trail: OpenAIChatMessage[]; compacted: boolean; summary: string } => {
  if (estimateTokens(trail) <= budgetTokens) {
    return { trail, compacted: false, summary: '' }
  }

  // 从后往前收集工具消息索引，划分三级保留区
  const toolIndexes: number[] = []
  for (let index = 0; index < trail.length; index += 1) {
    if (trail[index].role === 'tool') {
      toolIndexes.push(index)
    }
  }
  const fullFrom = toolIndexes[Math.max(0, toolIndexes.length - RECENT_FULL)] ?? trail.length
  const softFrom = toolIndexes[Math.max(0, toolIndexes.length - RECENT_FULL - SOFT_KEEP)] ?? fullFrom

  const limitFor = (index: number): number => {
    if (index >= fullFrom) {
      return Number.POSITIVE_INFINITY
    }
    return index >= softFrom ? SOFT_LIMIT : OLD_TOOL_LIMIT
  }

  const compactedTrail: OpenAIChatMessage[] = []
  const completed: string[] = []
  for (let index = 0; index < trail.length; index += 1) {
    const message = trail[index]
    if (
      message.role === 'tool' &&
      typeof message.content === 'string' &&
      message.content.length > limitFor(index)
    ) {
      const limit = limitFor(index)
      const head = message.content.slice(0, limit)
      const note = `${head}\n…[compacted: ${message.content.length} → ${limit} chars]`
      if (head.trim()) {
        completed.push(head.replace(/\s+/g, ' ').slice(0, 120))
      }
      compactedTrail.push({ ...message, content: note })
    } else {
      compactedTrail.push(message)
    }
  }

  // 完成总结（给模型的续跑锚点）
  const summary = [
    'CONTEXT COMPACTION NOTICE: earlier tool outputs were compacted to save context.',
    `Completed tool operations so far (${completed.length}):`,
    ...completed.slice(-12).map((line, index) => `${index + 1}. ${line}`),
    'Continue the task from these observations. Do not repeat completed operations.',
  ].join('\n')

  return {
    trail: [...compactedTrail, { role: 'user' as const, content: summary }],
    compacted: true,
    summary,
  }
}

// ---------- v1.24.1 Safe Trail Trimming ----------
//
// 根因修复（恢复即丢工作）：v1.1.0 起 resume / 检查点都用硬 `slice(-80)` 保留最新
// 80 条 —— 切割边界可能正好落在 assistant(tool_calls) 与它的 tool 结果之间。
// sanitizeTrailForResume 随后把「开头孤儿 tool 结果」静默丢弃 → 已完成的步骤
// 在恢复现场里凭空消失，恢复注记却声称「以上是已完成的工作」→ 模型重做已完成
// 的步骤（用户实测「恢复后从头再来」的根因之一）。
//
// trimTrailToSafeBoundary：同样保留最新 N 条，但起始边界绝不落在孤儿 tool 结果
// 上 —— 起点若是一条 tool 消息（其配对 assistant 在窗口之外），起点后移到最近
// 的安全位置。窗口内的配对结构完全无损。
export const trimTrailToSafeBoundary = (
  trail: OpenAIChatMessage[],
  maxMessages: number
): OpenAIChatMessage[] => {
  if (!Number.isFinite(maxMessages) || maxMessages <= 0 || trail.length <= maxMessages) {
    return trail
  }
  let start = trail.length - maxMessages
  // 起点落在 tool 结果上 → 其 assistant 必在窗口外 → 一路前进到非 tool 消息
  while (start < trail.length && trail[start].role === 'tool') {
    start += 1
  }
  return trail.slice(start)
}

// ---------- v1.24.1 Toolless Fallback Digest ----------
//
// 根因修复（服务商拒收 tools 参数 → 全部工作清零）：旧恢复路径 `resetTrail([])`
// 一刀切抹掉整个 agent trail —— 模型失去本任务里所有已完成步骤的结果，只能
// 从零重做（或口头假完成）。trail 里的 tool / assistant(tool_calls) 消息在无工具
// 请求里协议非法，必须移除，但「已完成的工作」本身可以压缩成一份诚实的进度
// 摘要（每轮一行、有界），作为 user 消息重新注入 —— 模型从已完成处继续，而不是
// 从零开始。
export const summarizeTrailForToollessFallback = (
  trail: OpenAIChatMessage[],
  maxChars = 12_000
): string => {
  const lines: string[] = []
  for (const message of trail) {
    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        const name = call.function?.name ?? 'unknown_tool'
        const args = (call.function?.arguments ?? '').replace(/\s+/g, ' ').slice(0, 120)
        lines.push(`→ called ${name}(${args})`)
      }
    } else if (message.role === 'tool' && typeof message.content === 'string') {
      // 结果封皮统一为「[tool:{name} status:{status}] 正文」—— 解析封皮，取状态
      const envelope = /^\[tool:([^\]]+) status:([^\]]+)\]/.exec(message.content)
      const name = envelope?.[1] ?? 'tool'
      const status = envelope?.[2] ?? 'result'
      const body = envelope
        ? message.content.slice(envelope[0].length)
        : message.content
      const brief = body.replace(/\s+/g, ' ').trim().slice(0, 160)
      lines.push(`← ${name} [${status}] ${brief}`)
    }
  }
  if (lines.length === 0) {
    return ''
  }
  let digest = lines.join('\n')
  if (digest.length > maxChars) {
    // 保尾：最新完成的工作对续跑最有价值
    digest = `…[earlier digest truncated for length]\n${digest.slice(-maxChars)}`
  }
  return digest
}

// ---------- v1.1.0 Resume Trail Sanitization ----------
//
// 根因修复（恢复即 400）：检查点可能在「一轮工具调用执行到一半」时落盘 ——
// 用户停止 / 报错时，trail 末尾会残留没有 tool 结果配对的 assistant(tool_calls)
// 消息（或反向的孤儿 tool 结果）。OpenAI 严格服务商（OpenAI / DeepSeek / 多数
// 兼容端）对消息序列配对有硬性要求：带 tool_calls 的 assistant 之后必须紧跟
// 对应的 tool 消息。带着破损 trail 恢复 → 第一轮请求直接 400。
//
// sanitizeTrailForResume：返回一个配对完整、可安全续跑的 trail ——
//  - 对每个 tool_call 生成缺失的占位 tool 结果（"interrupted, no result"）；
//  - 丢弃开头 / 中间的孤儿 tool 结果（找不到对应 assistant 的）；
//  - 绝不静默吞掉已完成的工具结果（已完成的工作对恢复至关重要）。

export const sanitizeTrailForResume = (trail: OpenAIChatMessage[]): OpenAIChatMessage[] => {
  const pending = new Map<string, number>() // callId → 在已清洗序列中等待配对的位置
  const cleaned: OpenAIChatMessage[] = []
  for (const message of trail) {
    if (message.role === 'tool') {
      const callId = typeof message.tool_call_id === 'string' ? message.tool_call_id : null
      if (callId && pending.has(callId)) {
        pending.delete(callId)
        cleaned.push(message) // 合法配对
      }
      // 孤儿 tool 结果（配对的 assistant 已被丢弃 / 从未存在）→ 丢弃
      continue
    }
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      cleaned.push(message)
      for (const call of message.tool_calls) {
        if (typeof call.id === 'string' && call.id) {
          pending.set(call.id, cleaned.length - 1)
        }
      }
      continue
    }
    cleaned.push(message)
  }
  if (pending.size === 0) {
    return cleaned
  }
  // 补齐缺失的 tool 结果（保持与 tool_calls 相同的顺序）
  const placeholderByIndex = new Map<number, OpenAIChatMessage[]>()
  for (const [callId, index] of pending) {
    const list = placeholderByIndex.get(index) ?? []
    list.push({
      role: 'tool',
      tool_call_id: callId,
      content:
        'This call was interrupted before a result was produced (task stopped mid-round). Treat it as NOT executed; re-issue it only if still needed.',
    })
    placeholderByIndex.set(index, list)
  }
  const withPlaceholders: OpenAIChatMessage[] = []
  for (let index = 0; index < cleaned.length; index += 1) {
    withPlaceholders.push(cleaned[index])
    const placeholders = placeholderByIndex.get(index)
    if (placeholders) {
      withPlaceholders.push(...placeholders)
    }
  }
  return withPlaceholders
}
