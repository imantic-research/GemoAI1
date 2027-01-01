/**
 * Context planning — pure, dependency-light, unit-testable.
 *
 * The old selection dropped a whole round when it did not fit, which left a
 * hole between old history and the current question. An oversized recent round
 * is now sent as a trimmed tail instead, so the model keeps the live state of
 * the work.
 */
import { DEFAULT_IMAGE_TOKENS, estimateTextTokens } from '../tools/tokenEstimate.js'
import type { FileAttachment, UserMessage } from './types.js'
import { estimateImageTokens, imageDims } from '../uploads/imageCompress.js'

export const UNKNOWN_CONTEXT_WINDOW_TOKENS = 131_072
const CONTEXT_BUDGET_RATIO = 0.7
/* v3.5.0 — الحجز للمخرَج والأدوات كان 30% من النافذة دائماً: معقول على 128k
   (≈38k) لكنه على نموذج 1M يُبقي ~300k من التاريخ خارج الطلب بلا سبب. الحجز
   الآن مقيّد بسقف 64k، فلا يتغير شيء حتى نافذة ~218k وتكبر الذاكرة الفعلية
   على النوافذ الأكبر فقط. */
const MAX_OUTPUT_RESERVE_TOKENS = 65_536
const IMAGE_TOKENS = DEFAULT_IMAGE_TOKENS
const ROUND_OVERHEAD_TOKENS = 16

/** Below this headroom a trimmed reply is too small to be useful, so the round is left out. */
const MIN_TRUNCATED_REPLY_TOKENS = 180
const TRIM_MARKER = '\n\n[Earlier lines of this reply were trimmed to fit the context window.]'
const CHARS_PER_TOKEN_GUESS = 3.2

export const contextBudgetFor = (
  contextTokens: number | null | undefined,
  systemPromptTokens: number,
  question: UserMessage,
  reserveTokens?: number
): number =>
  Math.floor(
    (contextTokens && contextTokens > 0 ? contextTokens : UNKNOWN_CONTEXT_WINDOW_TOKENS) -
      Math.min(
        (contextTokens && contextTokens > 0 ? contextTokens : UNKNOWN_CONTEXT_WINDOW_TOKENS) * (1 - CONTEXT_BUDGET_RATIO),
        MAX_OUTPUT_RESERVE_TOKENS
      )
  ) -
  systemPromptTokens -
  estimateTextTokens(question.content) -
  (reserveTokens ?? 0)

const fileImageTokens = (file: FileAttachment): number => {
  if (!file.isImage) {
    return 0
  }
  const stored = imageDims.get(file.id)
  if (stored) {
    return estimateImageTokens(stored.width, stored.height)
  }
  if (file.width && file.height) {
    return estimateImageTokens(file.width, file.height)
  }
  return IMAGE_TOKENS
}

export const roundCostTokens = (user: UserMessage): number =>
  estimateTextTokens(user.content) +
  user.files.reduce((sum, file) => sum + fileImageTokens(file), 0) +
  ROUND_OVERHEAD_TOKENS

const MIDDLE_TRIM_MARKER = '\n\n[Middle portion trimmed to fit the context window.]\n\n'

export const truncateReplyToTokens = (text: string, maxTokens: number): string => {
  if (maxTokens <= MIN_TRUNCATED_REPLY_TOKENS || !text.trim()) {
    return ''
  }
  const markerTokens = Math.max(estimateTextTokens(TRIM_MARKER), estimateTextTokens(MIDDLE_TRIM_MARKER))
  const room = maxTokens - markerTokens
  if (room <= 0) {
    return ''
  }
  let keepChars = Math.floor(room * CHARS_PER_TOKEN_GUESS)
  if (keepChars >= text.length) {
    return text
  }
  const sliceMiddleElided = (chars: number): string => {
    const headChars = Math.floor(chars * 0.4)
    const tailChars = Math.max(0, chars - headChars)
    if (headChars < 80 || tailChars < 120) {
      return `${text.slice(-chars)}${TRIM_MARKER}`
    }
    return `${text.slice(0, headChars)}${MIDDLE_TRIM_MARKER}${text.slice(-tailChars)}`
  }
  let out = sliceMiddleElided(keepChars)
  while (keepChars > 0 && estimateTextTokens(out) > maxTokens) {
    keepChars = Math.floor(keepChars * 0.75)
    if (keepChars <= 0) {
      return ''
    }
    out = sliceMiddleElided(keepChars)
  }
  return out.trim() ? out : ''
}

export type RoundInput = {
  user: UserMessage
  replyText: string
}

export type PlannedRound<T extends RoundInput = RoundInput> = {
  round: T
  replyText: string
  truncated: boolean
}

export type RoundPlan<T extends RoundInput = RoundInput> = {
  rounds: PlannedRound<T>[]
  budgetTokens: number
  usedTokens: number
  totalRounds: number
  omitted: number
}

export const planRoundSelection = <T extends RoundInput>(
  rounds: T[],
  question: UserMessage,
  contextTokens: number | null | undefined,
  options?: { reserveTokens?: number; systemPromptTokens?: number }
): RoundPlan<T> => {
  const budget = contextBudgetFor(
    contextTokens,
    options?.systemPromptTokens ?? 0,
    question,
    options?.reserveTokens
  )
  const kept: PlannedRound<T>[] = []
  let remaining = budget
  if (budget > 0) {
    for (let index = rounds.length - 1; index >= 0; index -= 1) {
      const round = rounds[index]!
      const { user, replyText } = round
      if (!user.content && user.files.length === 0) {
        continue
      }
      const cost = roundCostTokens(user)
      const roundTokens = cost + estimateTextTokens(replyText)
      if (roundTokens <= remaining) {
        remaining -= roundTokens
        kept.unshift({ round, replyText, truncated: false })
        continue
      }
      const trimmed = truncateReplyToTokens(replyText, remaining - cost)
      if (trimmed) {
        remaining -= cost + estimateTextTokens(trimmed)
        kept.unshift({ round, replyText: trimmed, truncated: true })
      }
    }
    const origin = rounds[0]
    if (origin && (kept.length === 0 || kept[0]!.round !== origin)) {
      const originCost = roundCostTokens(origin.user)
      const originTokens = originCost + estimateTextTokens(origin.replyText)
      if (originTokens <= remaining) {
        remaining -= originTokens
        kept.unshift({ round: origin, replyText: origin.replyText, truncated: false })
      }
    }
  }
  return {
    rounds: kept,
    budgetTokens: budget,
    usedTokens: budget - remaining,
    totalRounds: rounds.length,
    omitted: rounds.length - kept.length,
  }
}
