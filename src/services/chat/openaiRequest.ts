import type { OpenAIChatMessage, OpenAIContentPart } from '../api/openai.js'
import type { FileAttachment, AssistantMessage, Message, UserMessage } from './types.js'
import { getContextRounds, getReplyText } from './reply.js'
import { estimateTextTokens } from '../agent/tokenEstimate.js'
// v1.46.0（用户实测 «عربي مع انجليزي او حركه يخرب الرد» 根修）：出站用户文本清洗
import { normalizeOutgoingText } from './textNormalize.js'
import * as db from './db.js'

/**
 * 会话历史 → OpenAI 兼容请求的转换：
 * - 图片附件以 base64 data URL 内联（vision 模型）；本地没有原件或模型不支持图片时跳过；
 * - v9.7.5 文本附件修复：html / css / js / json / md / txt 等文本文件此前被静默丢弃
 *   （普通对话里模型完全看不到用户发的文件 —— 只有一块空白）。现在读取原件内容，
 *   以「--- 文件: 名字 ---」段注入用户消息（每文件上限 120KB，超出如实截断标注），
 *   普通对话也能真正读到用户上传的代码与文档；
 * - 思考块与服务端工具块不回传；正文块拼接为字符串；
 * - 续写时把已有回答作为末尾 assistant 消息（仅正文，思考不回传）。
 */

const toDataUrl = (blob: Blob, mimeType: string) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('read file failed'))
    reader.readAsDataURL(mimeType ? new Blob([blob], { type: mimeType }) : blob)
  })

/** 收集请求里出现的图片附件并转成 data URL；失败与无法内联的静默跳过。
 *  v1.0.9 LRU 缓存：同一附件（fileId 不变）的 base64 只编码一次 ——
 *  此前每条消息 / 每次重试都从 IndexedDB 重读 blob 并 FileReader 重编码，
 *  多图会话每轮自讨数百毫秒主线程开销。缓存命中路径零 IO 零编码。 */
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
      // LRU 触碰：删掉重插（Map 保持插入序 = LRU 序）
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
      // 本地原件缺失的附件不进入请求
    }
  }
  return images
}

// ---------- v9.7.5 文本附件（普通对话可见性修复） ----------

/** 视为文本读入的扩展名（代码 / 标记 / 数据类文件 —— 与项目工具链对齐） */
const TEXTUAL_EXT_RE =
  /\.(html?|xhtml|css|scss|less|m?js|cjs|jsx|ts|tsx|json|jsonc|md|markdown|txt|text|log|svg|xml|yml|yaml|toml|ini|cfg|conf|env|csv|tsv|py|pyw|rb|php|java|kt|kts|swift|c|h|cpp|hpp|cs|go|rs|dart|scala|sh|bash|zsh|fish|ps1|bat|cmd|sql|graphql|gql|vue|svelte|astro|gradle?|properties|gitignore|dockerfile|makefile|lock)$/i

/** 无扩展名但按名字可识别的常见文本文件 */
const TEXTUAL_NAME_RE = /^(dockerfile|makefile|gemfile|cmakelists\.txt|procfile|justfile)$/i

export const isTextualAttachment = (file: FileAttachment): boolean =>
  !file.isImage && (TEXTUAL_EXT_RE.test(file.name) || TEXTUAL_NAME_RE.test(file.name.trim()))

/** 单个文本附件的注入上限（字符）；超出部分截断并如实标注 */
const TEXT_ATTACHMENT_MAX_CHARS = 120_000
/** 单次请求最多注入的文本附件数（超出如实说明未读入，防预算爆炸） */
const TEXT_ATTACHMENT_MAX_FILES = 6

export type TextAttachment = { name: string; text: string; truncated: boolean }

/** 读取文本类附件原件（IndexedDB → text）；失败/缺失的不注入（绝不伪造内容） */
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
      // 读取失败的原件不进入请求
    }
  }
  return texts
}

/** 文本附件 → 用户消息里的具名段落（模型可按文件名引用） */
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

/** token 估算：统一多语言口径（v1.0.9 —— 旧 /3 估算对阿拉伯语低估 2–3 倍） */
const estimateTokens = (text: string): number => estimateTextTokens(text)

/** 消息内容（字符串或多模态零件数组）的 token 估算；图片零件按典型视觉 tile 成本计 */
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

/**
 * v1.24.1（根修：能力不再被默默限死）：模型未入服务商目录册时的窗口回落值。
 * 旧回落 32K 把所有未编目的现代模型（多为 128K 级）一律按 32K 预算压历史与
 * trail —— 长会话 / 长任务刚跑起来就被裁掉大半上下文，模型被迫在"失忆"状态下
 * 工作（用户实测「模型抱怨拿不到自己的上下文和工具」的直接根因之一）。
 * 回落提高到 131072（当前生态主流窗口）；若真实窗口更小，服务商会回 400
 * context-length 类错误 —— stream.ts 的 overflow 恢复路径按半折收缩窗口假设
 * 并重发（有界两档），小窗口模型同样安全，大窗口模型恢复全部能力。
 */
export const UNKNOWN_CONTEXT_WINDOW_TOKENS = 131_072

/** v1.1.0 统一预算口径：窗口 70% − 系统提示 − 本轮提问 − 后置注入/工具 schema 预留 */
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

/** v1.1.0 预算内保留的轮次选取（共享单一实现）：
 *  * 调用方（buildOpenAIRequest）在加载附件前先用它限定 IO 范围 ——
 *    旧实现把全部历史轮次的图片都重读重编码（LRU 也只是缓解），多数轮次
 *    随后被预算裁掉，纯属浪费；
 *  * 预估口径「只少不多」：文本附件内容在加载前不可知，不计入预选成本
 *    （exact 预算在 toOpenAIMessages 内部重算）—— 预选结果必然 ⊇ 精确保留集，
 *    绝不会出现「轮次被保留而附件没加载」的丢失。
 *  * 图片按视觉 tile 近似（1100/张）——与 exact 口径一致。
 *  v1.47.0（用户命令 «تحسينات في نضام استهلاك سياق و ادقه فهم و ديناميكي»）
 *  两项动态预算升级：
 *  ① skip-too-big：旧实现遇到第一个放不下的轮次就 break —— 中间一个超大轮
 *    会把更旧的廉价轮次整段饿死。现在跳过放不下的、继续尝试更旧的 ——
 *    同一预算装下更多真实上下文（动态装箱，绝对不超预算）；
 *  ② origin anchor：会话第一轮（任务的定义处）若没被保留且预算有余，
 *    强制收编 —— 模型始终知道「这段对话从哪开始」，长会话理解力显著提升。 */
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
    // ① skip-too-big：放不下 → 跳过继续尝试更旧的（不再 break 饿死廉价旧轮次）
    if (roundTokens > remaining) {
      continue
    }
    remaining -= roundTokens
    kept.unshift([user, reply])
  }
  // ② origin anchor：第一轮定义了任务 —— 能塞下就永远在场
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

/**
 * 组装 OpenAI 兼容请求的消息序列。
 * images / texts 已由调用方预先加载（本轮提问 + 上下文里的全部附件）。
 * contextTokens（v9.2 审计修复）：模型上下文窗口；超预算时从最旧的完整轮次开始丢弃，
 * 保证长会话不 400 / 不被服务端静默截断 —— 系统提示、本轮提问与续写前缀永远保留。
 * reserveTokens（v1.0.9 预算完整性）：调用方在 toOpenAIMessages 之后追加的全部开销 ——
 * 自主契约 / 工具 schema / 项目规则 / 记忆 / 语义检索 / 技能等 system 注入与
 * tools 声明的估算 token。旧实现预算只减 systemPrompt + question，这些注入
 * 一概不进预算 → 实发 payload 可轻易超出「70% 窗口」的既定目标。
 */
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
  // v1.1.0：轮次选取共享 selectContextRounds（预选与精确同源，不再各写一套预算逻辑）
  const rounds = selectContextRounds(history, question, contextTokens, {
    reserveTokens,
    systemPromptTokens: estimateTokens(systemPrompt),
  })
  const prefixText = prefix?.prefix ? getReplyText(prefix).trim() : ''
  // v1.1.0：预算裁剪统一在 selectContextRounds 完成（含续写前缀成本）——
  // 此处只负责装配；轮次成本按实际内容重估一次（图片 tile + 文本附件加载后的正文）
  const kept: OpenAIChatMessage[] = []
  let remaining =
    contextBudgetFor(contextTokens, estimateTokens(systemPrompt), question, reserveTokens) -
    (prefixText ? estimateTokens(prefixText) : 0)
  for (const [user, reply] of rounds) {
    const userMessage = toUserMessage(user, images, safeTexts)
    // 没有文字也没有可内联图片的轮次连同回答一起省略
    if (!userMessage) {
      continue
    }
    // v1.0.9 修复：多模态轮次此前按 question.content 估成本（图片轮一律算错）——
    // 现在按该轮自己的内容估（文本零件 + 图片 tile）。
    const roundTokens =
      estimateContentTokens(userMessage.content) + estimateTokens(getReplyText(reply))
    // v1.47.0：与 selectContextRounds 同口径 —— 放不下 → 跳过（不 break）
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
