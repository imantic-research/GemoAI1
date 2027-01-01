import type { OpenAIChatMessage, OpenAIContentPart } from '../api/openai.js'
import type { FileAttachment, AssistantMessage, Message, UserMessage } from './types.js'
import { formatToolTraceForContext, getContextRounds, getReplyReasoning, getReplyText } from './reply.js'
import { estimateContentTokens, estimateTextTokens } from '../tools/tokenEstimate.js'
import { planRoundSelection, truncateReplyToTokens, UNKNOWN_CONTEXT_WINDOW_TOKENS } from './contextPlan.js'
import { normalizeOutgoingText } from './textNormalize.js'
import { CONTINUATION_USER_INSTRUCTION } from '../../engine/continuationSeam.js'
import * as db from './db.js'
import { compressForVision, imageDims } from '../uploads/imageCompress.js'
import type { ImageDims } from '../uploads/imageCompress.js'

export { estimateImageTokens } from '../uploads/imageCompress.js'
export { estimateContentTokens } from '../tools/tokenEstimate.js'

type CachedImage = { dataUrl: string; width: number; height: number }
const dataUrlCache = new Map<string, CachedImage>()
/* v2.24 (تحسين نظام الكاش): سقف 32 بدل 16 + إخلاء LRU فعلي داخل حلقة —
   إعادة إرسال نفس الصور في جولات متعددة تعود من الذاكرة بلا إعادة ضغط. */
const DATA_URL_CACHE_MAX = 32
const imageCacheKey = (file: FileAttachment): string =>
  `${file.id}:${file.size}:${file.mimeType}`

/**
 * R5-TTFT — جذر موازي لتحميل المرفقات: كل ملفات الجولة تُقرأ من IDB في
 * نفس اللحظة (Promise.all) بدل طابور تسلسلي كان يضيف مجموع أزمنة القراءة
 * إلى زمن أول كلمة. المُحمِّل قابل للحقن للاختبار الصرف.
 */
export type FileBlobLoader = (fileId: string) => Promise<Blob | undefined>

const loadBlobsInParallel = async (
  files: FileAttachment[],
  loader: FileBlobLoader
): Promise<Map<string, Blob>> => {
  const blobs = new Map<string, Blob>()
  const settled = await Promise.all(
    files.map(async (file) => {
      try {
        const blob = await loader(file.id)
        return blob ? ([file.id, blob] as const) : null
      } catch {
        return null
      }
    })
  )
  for (const entry of settled) {
    if (entry) {
      blobs.set(entry[0], entry[1])
    }
  }
  return blobs
}

export const loadImageDataUrls = async (
  files: FileAttachment[],
  loader: FileBlobLoader = (fileId) => db.loadFile(fileId)
): Promise<Map<string, string>> => {
  const images = new Map<string, string>()
  const targets = files.filter((file) => file.isImage && !images.has(file.id))
  if (targets.length === 0) {
    return images
  }
  const needed = targets.filter((file) => !dataUrlCache.has(imageCacheKey(file)))
  const blobs = await loadBlobsInParallel(needed, loader)
  const conversions = await Promise.all(
    needed.map(async (file) => {
      const blob = blobs.get(file.id)
      if (!blob) {
        return null
      }
      try {
        const result = await compressForVision(blob, file.mimeType)
        return [file.id, imageCacheKey(file), result] as const
      } catch {
        return null
      }
    })
  )
  for (const entry of conversions) {
    if (entry) {
      const [id, key, result] = entry
      images.set(id, result.dataUrl)
      dataUrlCache.set(key, result)
      if (result.width > 0 && result.height > 0) {
        imageDims.set(id, { width: result.width, height: result.height })
      }
      while (dataUrlCache.size > DATA_URL_CACHE_MAX) {
        const oldest = dataUrlCache.keys().next().value
        if (oldest === undefined) {
          break
        }
        dataUrlCache.delete(oldest)
      }
    }
  }
  for (const file of targets) {
    const key = imageCacheKey(file)
    const cached = dataUrlCache.get(key)
    if (cached) {
      dataUrlCache.delete(key)
      dataUrlCache.set(key, cached)
      images.set(file.id, cached.dataUrl)
      if (cached.width > 0 && cached.height > 0) {
        imageDims.set(file.id, { width: cached.width, height: cached.height })
      }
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
const TEXT_ATTACHMENT_TOTAL_CHARS = 240_000
const TEXT_ATTACHMENT_MAX_FILES = 6

export type TextAttachmentLimits = { maxChars: number; totalChars: number; maxFiles: number }

const DEFAULT_TEXT_ATTACHMENT_LIMITS: TextAttachmentLimits = {
  maxChars: TEXT_ATTACHMENT_MAX_CHARS,
  totalChars: TEXT_ATTACHMENT_TOTAL_CHARS,
  maxFiles: TEXT_ATTACHMENT_MAX_FILES,
}

/**
 * v3.5.0 — حدود الملفات النصية تتبع نافذة النموذج. كانت ثابتة (120k حرف/ملف،
 * 240k إجمالاً، 6 ملفات) مهما كانت النافذة، فعلى نموذج 1M كان يُقصّ ملف
 * كبير أو يُهمَل ملف سابع مع وجود متسع كبير. حتى 256k لا يتغير شيء؛ فوقها
 * تتصاعد الحدود خطياً حتى 4× (وسقف 12 ملفاً) عند 1M.
 */
export const textAttachmentLimitsFor = (contextTokens: number | null | undefined): TextAttachmentLimits => {
  const window = contextTokens && contextTokens > 0 ? contextTokens : UNKNOWN_CONTEXT_WINDOW_TOKENS
  const scale = Math.min(4, Math.max(1, window / 262_144))
  return {
    maxChars: Math.round(TEXT_ATTACHMENT_MAX_CHARS * scale),
    totalChars: Math.round(TEXT_ATTACHMENT_TOTAL_CHARS * scale),
    maxFiles: Math.min(12, Math.round(TEXT_ATTACHMENT_MAX_FILES * Math.min(2, scale))),
  }
}

/**
 * Truncate long text files keeping the head (65%) and tail (35%) so both file
 * headers/imports and trailing error traces/conclusions remain visible while
 * staying strictly within `maxChars`.
 */
export const truncateTextHeadTail = (
  text: string,
  maxChars: number
): { text: string; truncated: boolean; omittedChars: number } => {
  if (maxChars <= 0 || text.length <= maxChars) {
    return { text, truncated: false, omittedChars: 0 }
  }
  const makeMarker = (omitted: number) =>
    `\n\n... [${omitted.toLocaleString('en-US')} characters omitted] ...\n\n`
  let marker = makeMarker(Math.max(1, text.length - maxChars))
  if (marker.length >= maxChars) {
    return { text: text.slice(0, maxChars), truncated: true, omittedChars: text.length - maxChars }
  }
  let innerBudget = maxChars - marker.length
  let headChars = Math.floor(innerBudget * 0.65)
  let tailChars = Math.max(0, innerBudget - headChars)
  let omittedChars = text.length - headChars - tailChars
  // Recompute once in case marker digit count changed.
  marker = makeMarker(omittedChars)
  innerBudget = Math.max(0, maxChars - marker.length)
  headChars = Math.floor(innerBudget * 0.65)
  tailChars = Math.max(0, innerBudget - headChars)
  omittedChars = text.length - headChars - tailChars
  return {
    text: `${text.slice(0, headChars)}${marker}${tailChars > 0 ? text.slice(-tailChars) : ''}`,
    truncated: true,
    omittedChars,
  }
}

export type TextAttachment = {
  name: string
  text: string
  truncated: boolean
  omittedChars?: number
}

export const loadTextAttachments = async (
  files: FileAttachment[],
  loader: FileBlobLoader = (fileId) => db.loadFile(fileId),
  limits: TextAttachmentLimits = DEFAULT_TEXT_ATTACHMENT_LIMITS
): Promise<Map<string, TextAttachment>> => {
  const texts = new Map<string, TextAttachment>()
  const eligible = files.filter(
    (file) => isTextualAttachment(file) && !texts.has(file.id)
  )
  const batch = eligible.slice(0, limits.maxFiles)
  if (batch.length === 0) {
    return texts
  }
  // R5-TTFT — قراءة الملفات النصية بالتوازي أيضاً: نفس جذر Promise.all.
  const settled = await Promise.all(
    batch.map(async (file) => {
      try {
        const blob = await loader(file.id)
        if (!blob) {
          return null
        }
        const raw = await blob.text()
        return [file.id, { name: file.name, raw }] as const
      } catch {
        return null
      }
    })
  )
  let remainingBudget = limits.totalChars
  for (const entry of settled) {
    if (!entry || remainingBudget <= 0) {
      continue
    }
    const [id, { name, raw }] = entry
    const cap = Math.min(limits.maxChars, remainingBudget)
    const cut = truncateTextHeadTail(raw, cap)
    remainingBudget -= Math.min(raw.length, cap)
    texts.set(id, {
      name,
      text: cut.text,
      truncated: cut.truncated,
      omittedChars: cut.omittedChars,
    })
  }
  return texts
}

const textAttachmentParts = (
  message: UserMessage,
  texts: Map<string, TextAttachment>
): string[] => {
  const parts: string[] = []
  const skipped: string[] = []
  for (const file of message.files) {
    const loaded = texts.get(file.id)
    if (!loaded) {
      if (isTextualAttachment(file)) {
        skipped.push(file.name)
      }
      continue
    }
    parts.push(
      [
        `--- Attached file: ${loaded.name} ---`,
        loaded.text,
        loaded.truncated
          ? `(file truncated; ${loaded.omittedChars ?? 0} characters omitted from the middle)`
          : '--- end of file ---',
      ].join('\n')
    )
  }
  if (skipped.length > 0) {
    parts.push(
      `[Note: ${skipped.length} attached text file(s) could not be included due to attachment limits or read failure: ${skipped.join(', ')}]`
    )
  }
  return parts
}

const dimsOfFile = (
  file: FileAttachment,
  dims: Map<string, ImageDims>
): ImageDims | null => {
  const stored = dims.get(file.id)
  if (stored) {
    return stored
  }
  if (file.width && file.height) {
    return { width: file.width, height: file.height }
  }
  return null
}

const toUserMessage = (
  message: UserMessage,
  images: Map<string, string>,
  texts: Map<string, TextAttachment>,
  dims: Map<string, ImageDims> = imageDims,
  allowPlaceholder = true
): OpenAIChatMessage | null => {
  const parts: OpenAIContentPart[] = []
  for (const file of message.files) {
    if (!file.isImage) {
      continue
    }
    const url = images.get(file.id)
    if (url) {
      parts.push({ type: 'image_url', image_url: { url } })
      continue
    }
    if (allowPlaceholder) {
      const fileDims = dimsOfFile(file, dims)
      parts.push({
        type: 'text',
        text: `[image attached earlier: ${file.name} (${fileDims?.width ?? '?'}×${fileDims?.height ?? '?'})]`,
      })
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

export { UNKNOWN_CONTEXT_WINDOW_TOKENS, contextBudgetFor } from './contextPlan.js'

export type PlannedRound = {
  user: UserMessage
  reply: AssistantMessage
  /** text actually sent for the assistant turn (may be a tail of the full reply) */
  replyText: string
  truncated: boolean
}

export type ContextPlan = {
  rounds: PlannedRound[]
  budgetTokens: number
  usedTokens: number
  totalRounds: number
  omitted: number
}

/**
 * Plans which history rounds fit the context budget.
 * Delegates the math to the pure context planner so it stays testable.
 */
export const planContextRounds = (
  history: Message[],
  question: UserMessage,
  contextTokens: number | null | undefined,
  options?: {
    reserveTokens?: number
    systemPromptTokens?: number
    /** already-extracted rounds, so the caller does not extract them twice */
    rounds?: [UserMessage, AssistantMessage][]
  }
): ContextPlan => {
  const inputs = (options?.rounds ?? getContextRounds(history)).map(([user, reply]) => ({
    user,
    reply,
    replyText: getReplyText(reply),
  }))
  const plan = planRoundSelection(inputs, question, contextTokens, options)
  return {
    rounds: plan.rounds.map(({ round, replyText, truncated }) => ({
      user: round.user,
      reply: round.reply,
      replyText,
      truncated,
    })),
    budgetTokens: plan.budgetTokens,
    usedTokens: plan.usedTokens,
    totalRounds: plan.totalRounds,
    omitted: plan.omitted,
  }
}

export const selectContextRounds = (
  history: Message[],
  question: UserMessage,
  contextTokens: number | null | undefined,
  options?: { reserveTokens?: number; systemPromptTokens?: number }
): [UserMessage, AssistantMessage][] =>
  planContextRounds(history, question, contextTokens, options).rounds.map(
    (round) => [round.user, round.reply] as [UserMessage, AssistantMessage]
  )


export { toUserMessage }

export const toOpenAIMessages = (
  systemPrompt: string,
  history: Message[],
  question: UserMessage,
  images: Map<string, string>,
  prefix?: AssistantMessage,
  contextTokens?: number | null,
  texts?: Map<string, TextAttachment>,
  reserveTokens?: number,
  preparedPlan?: ContextPlan,
  dims?: Map<string, ImageDims>,
  /** Reasoning-anchored retry after an answerless turn (end_turn with reasoning only). */
  reasoningContinuation?: { reasoning: string; instruction: string }
): OpenAIChatMessage[] => {
  const safeTexts = texts ?? new Map<string, TextAttachment>()
  const dimsMap = dims ?? imageDims
  const messages: OpenAIChatMessage[] = [{ role: 'system', content: systemPrompt }]
  // v2.9.1 (R3-context) — خطة السياق تُحسب مرة واحدة في مسار الطلب وتُمرَّر
  // هنا. إعادة الحساب كانت تمرّ على كل الجولات مرة ثانية بتقدير مختلف قليلاً
  // (نص رسالة النظام الحقيقي)، فيمكن أن تختار الطبقتان مجموعتين مختلفتين:
  // مرفقات جولات غير مُرسلة تُقرأ من التخزين، وجولات مُرسلة بلا خلاصة.
  const plan =
    preparedPlan ??
    planContextRounds(history, question, contextTokens, {
      reserveTokens,
      systemPromptTokens: estimateTokens(systemPrompt),
    })
  const urlDims = new Map<string, ImageDims>()
  const registerDims = (files: FileAttachment[]) => {
    for (const file of files) {
      if (!file.isImage) {
        continue
      }
      const url = images.get(file.id)
      const fileDims = url ? dimsOfFile(file, dimsMap) : null
      if (url && fileDims) {
        urlDims.set(url, fileDims)
      }
    }
  }
  registerDims(question.files)
  for (const { user } of plan.rounds) {
    registerDims(user.files)
  }
  const prefixText = prefix?.prefix ? getReplyText(prefix).trim() : ''
  // Continuation from a turn that stopped during thinking: replay the
  // provider reasoning itself (reasoning_content), not just an empty prefix.
  const prefixReasoning = prefix?.prefix && !prefixText ? getReplyReasoning(prefix) : ''
  const kept: OpenAIChatMessage[] = []
  let remaining =
    plan.budgetTokens -
    (prefixText ? estimateTokens(prefixText) : 0) -
    (prefixReasoning ? estimateTokens(prefixReasoning) : 0)
  for (const { user, reply, replyText } of plan.rounds) {
    const userMessage = toUserMessage(user, images, safeTexts, dimsMap, true)
    if (!userMessage) {
      continue
    }
    const userTokens = estimateContentTokens(userMessage.content, urlDims)
    if (userTokens > remaining) {
      // حتى سؤال المستخدم لا يتسع: تخطّي هذه الجولة أفضل من إرسال نصفها.
      continue
    }
    // v2.9.1 (R3-context) — عند حجز بادئة استئناف تقلّ المساحة، وكانت الجولة
    // التي لا تتسع تُسقَط كاملةً — فتبقى جولات أقدم وتضيع الجولة الأحدث (وهي
    // الأهم)، وينشأ فجوة في التاريخ. الآن يُقصّ ذيل الرد بقدر المساحة.
    const traceText = formatToolTraceForContext(reply.toolTrace)
    let replyOut = replyText
    if (userTokens + estimateTokens(replyText) + estimateTokens(traceText) > remaining) {
      replyOut = truncateReplyToTokens(replyText, remaining - userTokens - estimateTokens(traceText))
      if (replyText.trim() && !replyOut && !traceText) {
        continue
      }
    }
    const assistantOut = [replyOut, traceText].filter(Boolean).join('\n\n')
    if (!assistantOut.trim()) {
      continue
    }
    remaining -= userTokens + estimateTokens(assistantOut)
    kept.push(userMessage, { role: 'assistant', content: assistantOut })
  }
  messages.push(...kept)
  const current = toUserMessage(question, images, safeTexts, dimsMap, false)
  if (current) {
    messages.push(current)
  }
  if (prefixText) {
    messages.push({ role: 'assistant', content: prefixText })
    // v2.12 — the explicit continue instruction. Verified live against the
    // provider: a bare trailing assistant message is NOT continued (the model
    // restarts its answer); with this exact instruction the continuation is
    // character-exact. The same constant the Worker's recovery uses.
    messages.push({ role: 'user', content: CONTINUATION_USER_INSTRUCTION })
  } else if (prefixReasoning) {
    messages.push({ role: 'assistant', content: '', reasoning_content: prefixReasoning })
    messages.push({ role: 'user', content: CONTINUATION_USER_INSTRUCTION })
  }
  if (reasoningContinuation && reasoningContinuation.reasoning.trim()) {
    messages.push({
      role: 'assistant',
      content: '',
      reasoning_content: reasoningContinuation.reasoning,
    })
    messages.push({ role: 'user', content: reasoningContinuation.instruction })
  }
  return messages
}
