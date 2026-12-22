import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
  TextBlockParam,
} from '../api/types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  ToolTraceEntry,
  UserMessage,
} from './types.js'
import { estimateTextTokens } from '../tools/tokenEstimate.js'
import { selectContextRounds } from './openaiRequest.js'
import { screenReplyText } from '../policy/responsePolicy.js'

const isRealServerFileId = (serverId: string | null | undefined): serverId is string =>
  typeof serverId === 'string' && serverId.length > 0 && !serverId.startsWith('local:')

/** Only real uploaded file ids become provider file blocks — never a local id. */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    isRealServerFileId(serverId)
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

/** Explicit note for files that live only on this device (not uploaded). */
const localAttachmentNote = (files: FileAttachment[]): string =>
  files
    .filter(({ serverId, local }) => local === true || !isRealServerFileId(serverId))
    .map((file) => `${file.name} (${file.isImage ? 'image' : 'file'} — local only, not uploaded)`)
    .join(', ')

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  if (reply.status !== 'streaming' && reply.status !== 'pending') {
    return reply
  }
  const next: AssistantMessage = reply.status === 'pending' ? { ...reply, status: 'streaming' } : reply
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        return event.content_block.type === 'tool_use' ? { ...next, prefix: false } : next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

const isTerminalStatus = (status: ReplyStatus): boolean =>
  status === 'done' || status === 'stopped' || status === 'error'

const TRACE_MAX_ENTRIES = 8
const TRACE_SUMMARY_MAX = 160
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /\b(?:api[_-]?key|access[_-]?token|token|secret|password|authorization)=([^&\s]+)/gi,
]

/** Remove credential-looking values from a trace summary before persisting/replaying it. */
export const redactTraceSummary = (text: string): string =>
  SECRET_PATTERNS.reduce((value, pattern) => value.replace(pattern, (match) =>
    match.includes('=') ? `${match.slice(0, match.indexOf('=') + 1)}[redacted]` : '[redacted]'
  ), text).slice(0, TRACE_SUMMARY_MAX)

/** Compact, persisted record of the tool work done in this reply. */
export const toolTraceOf = (reply: AssistantMessage): ToolTraceEntry[] | undefined => {
  const trace: ToolTraceEntry[] = []
  for (const block of reply.blocks) {
    if (block.type !== 'tool_step') {
      continue
    }
    const status: ToolTraceEntry['status'] =
      block.status === 'done'
        ? 'done'
        : block.status === 'user_cancelled' ||
            block.status === 'aborted' ||
            block.status === 'interrupted'
          ? 'cancelled'
          : 'failed'
    trace.push({
      tool: block.tool,
      status,
      summary: redactTraceSummary(block.result?.summary ?? ''),
      startedAt: block.startedAt,
      ...(block.endedAt !== undefined
        ? { durationMs: Math.max(0, block.endedAt - block.startedAt) }
        : {}),
    })
    if (trace.length >= TRACE_MAX_ENTRIES) {
      break
    }
  }
  return trace.length > 0 ? trace : undefined
}

/** One text line per tool step — replayed in later turns as model context. */
export const formatToolTraceForContext = (trace?: ToolTraceEntry[]): string => {
  if (!trace || trace.length === 0) {
    return ''
  }
  return [
    '[Tool activity in this turn]',
    ...trace.map((entry) => `- ${entry.tool}: ${entry.status}${entry.summary ? ` — ${entry.summary}` : ''}`),
  ].join('\n')
}

export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => {
  if (isTerminalStatus(reply.status)) {
    return reply
  }
  const toolTrace = toolTraceOf(reply)
  return {
    ...reply,
    status,
    error,
    ...(toolTrace ? { toolTrace } : {}),
    // v2.1 (S2) — التسوية النهائية تنهي حالة الاستمرار الداخلية أيضًا.
    continuing: undefined,
    blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
      // Provider-emitted reasoning and text are never dropped on settle. The
      // display layer shows what the provider actually sent; it never invents.
      if (block.type === 'text') {
        return [{ ...block, text: screenReplyText(block.text).text }]
      }
      if (block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined) {
        return [{ ...block, endedAt: now }]
      }
      if (
        (block.type === 'tool_step' || block.type === 'process_stage') &&
        (block.status === 'running' || block.status === 'active')
      ) {
        if (block.type === 'tool_step') {
          return [{ ...block, status: 'aborted', endedAt: now }]
        }
        return [{ ...block, status: 'failed', detail: block.detail ?? 'interrupted', endedAt: now }]
      }
      return [block]
    }),
  }
}

export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

export const hasRenderableContent = (reply: AssistantMessage): boolean =>
  reply.blocks.some((block) => {
    switch (block.type) {
      case 'text':
        if (block.isTemplate || block.isDelivery) {
          return false
        }
        return block.text.trim().length > 0
      case 'image':
        return true
      case 'tool_step':
        return true
      // Process stages, research progress and thinking are not an answer.
      // Counting them here made an empty turn look complete: the retry notice
      // (`process_stage`) kept the second empty attempt "renderable", so the
      // reply settled as done and the real empty-response error was hidden.
      default:
        return false
    }
  })

export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        block.type === 'tool_step' ||
        block.type === 'research_progress' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  // v2.12: 'interrupted' (stream dropped with no completion signal) is the
  // same class of truncation as 'max_tokens' — both leave continuable partial
  // text, both heal by resuming with the partial as prefix.
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' &&
      (reply.stopReason === 'max_tokens' || reply.stopReason === 'interrupted'))
  )
}

const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  (getReplyText(message) !== '' || (message.toolTrace?.length ?? 0) > 0)

const toUserParam = ({ content, files }: UserMessage): MessageParam => {
  const blocks = toFileBlocks(files)
  const localNote = localAttachmentNote(files)
  const text = [
    content,
    localNote ? `[Local attachments kept on the user's device, not uploaded: ${localNote}]` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  return blocks.length === 0
    ? { role: 'user', content: text }
    : {
        role: 'user',
        content: [...blocks, ...(text ? [{ type: 'text' as const, text }] : [])],
      }
}

const toAssistantParam = (
  message: AssistantMessage,
  prefix = false,
  thinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const { blocks } = message
  const content: AssistantBlockParam[] = []
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  // Persisted tool trace of earlier turns travels with the assistant turn so
  // follow-up questions can refer to the work already done.
  if (!prefix) {
    const traceText = formatToolTraceForContext(message.toolTrace)
    if (traceText) {
      content.push({ type: 'text', text: `${text ? '\n\n' : ''}${traceText}` })
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string,
  contextTokens?: number | null,
  budget?: { systemPromptTokens?: number; reserveTokens?: number }
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    if (reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  const allRounds = getContextRounds(history)
  let rounds: [UserMessage, AssistantMessage][]
  if (contextTokens && contextTokens > 0) {
    const prefixText = prefix?.prefix ? getReplyText(prefix).trim() : ''
    rounds = selectContextRounds(history, question, contextTokens, {
      systemPromptTokens: budget?.systemPromptTokens ?? 0,
      reserveTokens: (budget?.reserveTokens ?? 0) + (prefixText ? estimateTextTokens(prefixText) : 0),
    })
  } else {
    rounds = allRounds
  }
  for (const [user, reply] of rounds) {
    if (
      !user.content &&
      toFileBlocks(user.files).length === 0 &&
      !localAttachmentNote(user.files)
    ) {
      continue
    }
    appendReminder(reply.latestReminder)
    messages.push(toUserParam(user), toAssistantParam(reply))
  }
  appendReminder(latestReminder)
  messages.push(toUserParam(question))
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
