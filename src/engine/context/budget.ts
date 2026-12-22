import type { ChatMessage, ToolSpec } from '../provider/types.js'

/**
 * Context and token budget.
 *
 * The goal is efficient input, not zero cost: tool definitions, tool results
 * and history all cost provider tokens. This module decides what goes into a
 * request and reports what it did, so the cost is visible and testable.
 *
 * Token counts here are estimates. They are labelled as estimates everywhere
 * they surface; only provider-reported usage is exact.
 */

export type TokenEstimator = (text: string) => number

export type ContextLimits = {
  /** Model context window in tokens. */
  contextWindow: number
  /** Tokens reserved for the model output. */
  outputReserve: number
  /** Maximum characters kept from one tool result. */
  maxToolResultChars?: number
  /** Maximum number of history messages kept (newest first). */
  maxHistoryMessages?: number
}

export type ContextReport = {
  estimatedInputTokens: number
  estimated: true
  droppedHistoryMessages: number
  truncatedToolResults: number
  toolsIncluded: number
  historyMessages: number
}

export type PreparedContext = {
  messages: ChatMessage[]
  tools: ToolSpec[]
  report: ContextReport
}

export type PrepareContextInput = {
  system?: string
  history: readonly ChatMessage[]
  userMessage: ChatMessage
  tools?: readonly ToolSpec[]
  limits: ContextLimits
  estimate: TokenEstimator
}

const DEFAULT_MAX_TOOL_RESULT_CHARS = 8_000
const DEFAULT_MAX_HISTORY_MESSAGES = 40

const messageText = (message: ChatMessage): string => {
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content.map((part) => (part.type === 'text' ? part.text : '[image]')).join('\n')
  }
  return ''
}

const estimateMessage = (message: ChatMessage, estimate: TokenEstimator): number => {
  let total = 4 + estimate(messageText(message))
  for (const call of message.toolCalls ?? []) {
    total += 4 + estimate(call.name) + estimate(call.arguments)
  }
  return total
}

const estimateTools = (tools: readonly ToolSpec[], estimate: TokenEstimator): number =>
  tools.reduce(
    (total, tool) =>
      total + 8 + estimate(tool.name) + estimate(tool.description) + estimate(JSON.stringify(tool.parameters)),
    0,
  )

const truncateToolResult = (message: ChatMessage, maxChars: number): { message: ChatMessage; truncated: boolean } => {
  if (message.role !== 'tool' || typeof message.content !== 'string') {
    return { message, truncated: false }
  }
  if (message.content.length <= maxChars) return { message, truncated: false }
  const kept = message.content.slice(0, maxChars)
  return {
    message: {
      ...message,
      content: `${kept}\n\n[tool result truncated: ${message.content.length - maxChars} characters omitted]`,
    },
    truncated: true,
  }
}

/**
 * Build the request context within the model budget.
 *
 * Order of work: reserve output, add the current user message, add tool
 * definitions, then add history newest-first while it fits. A message is
 * dropped whole; it is never cut in the middle.
 */
export const prepareContext = (input: PrepareContextInput): PreparedContext => {
  const { estimate, limits } = input
  const maxToolResultChars = limits.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS
  const maxHistoryMessages = limits.maxHistoryMessages ?? DEFAULT_MAX_HISTORY_MESSAGES
  const budget = Math.max(0, limits.contextWindow - limits.outputReserve)

  let truncatedToolResults = 0
  const normalize = (message: ChatMessage): ChatMessage => {
    const result = truncateToolResult(message, maxToolResultChars)
    if (result.truncated) truncatedToolResults += 1
    return result.message
  }

  const userMessage = normalize(input.userMessage)
  const messages: ChatMessage[] = []
  let used = 0

  if (input.system) {
    const system: ChatMessage = { role: 'system', content: input.system }
    messages.push(system)
    used += estimateMessage(system, estimate)
  }
  messages.push(userMessage)
  used += estimateMessage(userMessage, estimate)

  const tools = [...(input.tools ?? [])]
  const toolCost = estimateTools(tools, estimate)
  let toolsIncluded = tools.length
  if (used + toolCost > budget) {
    // Tool definitions are optional; history is not. Drop tools before history.
    tools.length = 0
    toolsIncluded = 0
  } else {
    used += toolCost
  }

  const kept: ChatMessage[] = []
  let dropped = 0
  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    if (kept.length >= maxHistoryMessages) {
      dropped += index + 1
      break
    }
    const message = normalize(input.history[index])
    const cost = estimateMessage(message, estimate)
    if (used + cost > budget) {
      dropped += index + 1
      break
    }
    kept.unshift(message)
    used += cost
  }

  return {
    messages: [...messages.slice(0, messages.length - 1), ...kept, userMessage],
    tools,
    report: {
      estimatedInputTokens: used,
      estimated: true,
      droppedHistoryMessages: dropped,
      truncatedToolResults,
      toolsIncluded,
      historyMessages: kept.length,
    },
  }
}
