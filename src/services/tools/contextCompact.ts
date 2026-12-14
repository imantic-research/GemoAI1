import type { OpenAIChatMessage } from '../api/openai.js'
import { estimateMessagesTokens } from './tokenEstimate.js'

const RECENT_FULL = 4
const SOFT_KEEP = 6
const SOFT_LIMIT = 1000
const OLD_TOOL_LIMIT = 240

export const estimateTokens = (messages: OpenAIChatMessage[]): number =>
  estimateMessagesTokens(messages)

/** ضغط مسار الأدوات: يقلّص مخرجات الأدوات القديمة ويبقي الحديثة كاملة */
export const compactToolTrail = (
  trail: OpenAIChatMessage[],
  budgetTokens: number
): { trail: OpenAIChatMessage[]; compacted: boolean; summary: string } => {
  if (estimateTokens(trail) <= budgetTokens) {
    return { trail, compacted: false, summary: '' }
  }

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

export const trimTrailToSafeBoundary = (
  trail: OpenAIChatMessage[],
  maxMessages: number
): OpenAIChatMessage[] => {
  if (!Number.isFinite(maxMessages) || maxMessages <= 0 || trail.length <= maxMessages) {
    return trail
  }
  let start = trail.length - maxMessages
  while (start < trail.length && trail[start].role === 'tool') {
    start += 1
  }
  return trail.slice(start)
}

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
    digest = `…[earlier digest truncated for length]\n${digest.slice(-maxChars)}`
  }
  return digest
}

/**
 * تنظيف المسار قبل إرساله للنموذج: كل رسالة tool يجب أن تقترن باستدعائها؛
 * الاستدعاءات المعلّقة بلا نتيجة تُختم برسالة نتيجة صريحة «لم تُنفَّذ»
 * (بديل sanitizeTrailForResume القديم — يُستخدم كل جولة أدوات، لا للاستئناف).
 */
export const sanitizeTrailForModel = (trail: OpenAIChatMessage[]): OpenAIChatMessage[] => {
  const pending = new Map<string, number>()
  const cleaned: OpenAIChatMessage[] = []
  for (const message of trail) {
    if (message.role === 'tool') {
      const callId = typeof message.tool_call_id === 'string' ? message.tool_call_id : null
      if (callId && pending.has(callId)) {
        pending.delete(callId)
        cleaned.push(message)
      }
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
