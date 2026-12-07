import type { OpenAIChatMessage, OpenAIContentPart } from '../api/openai.js'
import type { FileAttachment, AssistantMessage, Message, UserMessage } from './types.js'
import { getContextRounds, getReplyText } from './reply.js'
import { estimateTextTokens } from '../agent/tokenEstimate.js'
import { normalizeOutgoingText } from './textNormalize.js'
import * as db from './db.js'

const toDataUrl = (blob: Blob, mimeType: string) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('read file failed'))
    reader.readAsDataURL(mimeType ? new Blob([blob], { type: mimeType }) : blob)
  })

const dataUrlCache = new Map<string, string>()
const DATA_URL_CACHE_MAX = 16

export const loadImageDataUrls = async (files: FileAttachment[]): Promise<Map<string, string>> => {
  const images = new Map<string, string>()
  for (const file of files) {
    if (!file.isImage || images.has(file.id)) {
      continue
    }
    const cached = dataUrlCache.get(file.id)
    if (cached) {
      dataUrlCache.delete(file.id)
      dataUrlCache.set(file.id, cached)
      images.set(file.id, cached)
      continue
    }
    try {
      const blob = await db.loadFile(file.id)
      if (blob) {
        const url = await toDataUrl(blob, file.mimeType)
        images.set(file.id, url)
        dataUrlCache.set(file.id, url)
        if (dataUrlCache.size > DATA_URL_CACHE_MAX) {
          const oldest = dataUrlCache.keys().next().value
          if (oldest !== undefined) {
            dataUrlCache.delete(oldest)
          }
        }
      }
    } catch {
    }
  }
  return images
}

const TEXTUAL_EXT_RE =
  /\.(html?|xhtml|css|scss|less|m?js|cjs|jsx|ts|tsx|json|jsonc|md|markdown|txt|text|log|svg|xml|yml|yaml|toml|ini|cfg|conf|env|csv|tsv|py|pyw|rb|php|java|kt|kts|swift|c|h|cpp|hpp|cs|go|rs|dart|scala|sh|bash|zsh|fish|ps1|bat|cmd|sql|graphql|gql|vue|svelte|astro|gradle?|properties|gitignore|dockerfile|makefile|lock)$/i

const TEXTUAL_NAME_RE = /^(dockerfile|makefile|gemfile|cmakelists\.txt|procfile|justfile)$/i

export const isTextualAttachment = (file: FileAttachment): boolean =>
  !file.isImage && (TEXTUAL_EXT_RE.test(file.name) || TEXTUAL_NAME_RE.test(file.name.trim()))

const TEXT_ATTACHMENT_MAX_CHARS = 120_000
const TEXT_ATTACHMENT_MAX_FILES = 6

export type TextAttachment = { name: string; text: string; truncated: boolean }

export const loadTextAttachments = async (
  files: FileAttachment[]
): Promise<Map<string, TextAttachment>> => {
  const texts = new Map<string, TextAttachment>()
  for (const file of files) {
    if (!isTextualAttachment(file) || texts.has(file.id) || texts.size >= TEXT_ATTACHMENT_MAX_FILES) {
      continue
    }
    try {
      const blob = await db.loadFile(file.id)
      if (!blob) {
        continue
      }
      const raw = await blob.text()
      texts.set(file.id, {
        name: file.name,
        text: raw.length > TEXT_ATTACHMENT_MAX_CHARS ? raw.slice(0, TEXT_ATTACHMENT_MAX_CHARS) : raw,
        truncated: raw.length > TEXT_ATTACHMENT_MAX_CHARS,
      })
    } catch {
    }
  }
  return texts
}

const textAttachmentParts = (
  message: UserMessage,
  texts: Map<string, TextAttachment>
): string[] => {
  const parts: string[] = []
  for (const file of message.files) {
    const loaded = texts.get(file.id)
    if (!loaded) {
      continue
    }
    parts.push(
      [
        `--- Attached file: ${loaded.name} ---`,
        loaded.text,
        loaded.truncated ? `(file truncated at ${TEXT_ATTACHMENT_MAX_CHARS} characters)` : '--- end of file ---',
      ].join('\n')
    )
  }
  return parts
}

const toUserMessage = (
  message: UserMessage,
  images: Map<string, string>,
  texts: Map<string, TextAttachment>
): OpenAIChatMessage | null => {
  const parts: OpenAIContentPart[] = []
  for (const file of message.files) {
    const url = images.get(file.id)
    if (file.isImage && url) {
      parts.push({ type: 'image_url', image_url: { url } })
    }
  }
  const textSections = textAttachmentParts(message, texts)
  const content = [
    ...(message.content ? [normalizeOutgoingText(message.content)] : []),
    ...textSections,
  ].join('\n\n')
  if (content) {
    parts.push({ type: 'text', text: content })
  }
  if (parts.length === 0) {
    return message.content ? { role: 'user', content: message.content } : null
  }
  if (parts.length === 1 && parts[0].type === 'text') {
    return { role: 'user', content: parts[0].text }
  }
  return { role: 'user', content: parts }
}

const estimateTokens = (text: string): number => estimateTextTokens(text)

const estimateContentTokens = (content: string | OpenAIContentPart[] | null): number => {
  if (typeof content === 'string') {
    return estimateTokens(content)
  }
  if (!Array.isArray(content)) {
    return 0
  }
  let total = 0
  for (const part of content) {
    if (part.type === 'text') {
      total += estimateTokens(part.text)
    } else if (part.type === 'image_url') {
      total += 1100
    }
  }
  return total
}

export const UNKNOWN_CONTEXT_WINDOW_TOKENS = 131_072

export const contextBudgetFor = (
  contextTokens: number | null | undefined,
  systemPromptTokens: number,
  question: UserMessage,
  reserveTokens?: number
): number =>
  Math.floor((contextTokens && contextTokens > 0 ? contextTokens : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.7) -
  systemPromptTokens -
  estimateTokens(question.content) -
  (reserveTokens ?? 0)

export const selectContextRounds = (
  history: Message[],
  question: UserMessage,
  contextTokens: number | null | undefined,
  options?: { reserveTokens?: number; systemPromptTokens?: number }
): [UserMessage, AssistantMessage][] => {
  const rounds = getContextRounds(history)
  if (rounds.length === 0) {
    return []
  }
  const budget = contextBudgetFor(
    contextTokens,
    options?.systemPromptTokens ?? 0,
    question,
    options?.reserveTokens
  )
  if (budget <= 0) {
    return []
  }
  const roundCost = (user: UserMessage): number =>
    estimateTokens(user.content) +
    user.files.reduce((sum, file) => sum + (file.isImage ? 1100 : 0), 0) +
    16
  const kept: [UserMessage, AssistantMessage][] = []
  let remaining = budget
  for (let index = rounds.length - 1; index >= 0; index -= 1) {
    const [user, reply] = rounds[index]
    if (!user.content && user.files.length === 0) {
      continue
    }
    const replyTokens = estimateTokens(getReplyText(reply))
    const roundTokens = roundCost(user) + replyTokens
    if (roundTokens > remaining) {
      continue
    }
    remaining -= roundTokens
    kept.unshift([user, reply])
  }
  const origin = rounds[0]
  if (origin && (kept.length === 0 || kept[0]![0] !== origin[0])) {
    const originTokens = roundCost(origin[0]) + estimateTokens(getReplyText(origin[1]))
    if (originTokens <= remaining) {
      remaining -= originTokens
      kept.unshift(origin)
    }
  }
  return kept
}

export const toOpenAIMessages = (
  systemPrompt: string,
  history: Message[],
  question: UserMessage,
  images: Map<string, string>,
  prefix?: AssistantMessage,
  contextTokens?: number | null,
  texts?: Map<string, TextAttachment>,
  reserveTokens?: number
): OpenAIChatMessage[] => {
  const safeTexts = texts ?? new Map<string, TextAttachment>()
  const messages: OpenAIChatMessage[] = [{ role: 'system', content: systemPrompt }]
  const rounds = selectContextRounds(history, question, contextTokens, {
    reserveTokens,
    systemPromptTokens: estimateTokens(systemPrompt),
  })
  const prefixText = prefix?.prefix ? getReplyText(prefix).trim() : ''
  const kept: OpenAIChatMessage[] = []
  let remaining =
    contextBudgetFor(contextTokens, estimateTokens(systemPrompt), question, reserveTokens) -
    (prefixText ? estimateTokens(prefixText) : 0)
  for (const [user, reply] of rounds) {
    const userMessage = toUserMessage(user, images, safeTexts)
    if (!userMessage) {
      continue
    }
    const roundTokens =
      estimateContentTokens(userMessage.content) + estimateTokens(getReplyText(reply))
    if (roundTokens > remaining) {
      continue
    }
    remaining -= roundTokens
    kept.push(userMessage, { role: 'assistant', content: getReplyText(reply) })
  }
  messages.push(...kept)
  const current = toUserMessage(question, images, safeTexts)
  if (current) {
    messages.push(current)
  }
  if (prefixText) {
    messages.push({ role: 'assistant', content: prefixText })
  }
  return messages
}
