/**
 * Composer mention contract — one place that parses mention tokens and turns
 * them into a durable turn intent.
 *
 * Supported tokens:
 *  - `@tools` / `@tool` → model may call tools this turn.
 *  - `@web` / `@research` → quick single web search before the model reply.
 *  - `@deepresearch` (or the Deep Research composer chip) → full deep research.
 *
 * Unknown tokens (`@3d`, `@plugin`, `@plan`, …) are plain text: they are never
 * stripped from the message and activate nothing.
 */

export type SearchMode = 'quick' | 'deep'

export type ParsedTurnMentions = {
  /** Message text with recognised mention tokens removed. */
  messageText: string
  toolsRequested: boolean
  searchMode: SearchMode | null
}

const TURN_MENTION_RE = /@(?:deepresearch|research|web|tools?)\b\s*/gi

const TOOLS_RE = /@tools?\b/i
const DEEP_RE = /@deepresearch\b/i
const QUICK_RE = /@(?:web|research)\b/i

export const parseTurnMentions = (
  raw: string,
  toolChip?: 'deepresearch' | null,
): ParsedTurnMentions => {
  const text = `${toolChip === 'deepresearch' ? '@deepresearch ' : ''}${raw}`
  const toolsRequested = TOOLS_RE.test(text)
  const searchMode: SearchMode | null = DEEP_RE.test(text) ? 'deep' : QUICK_RE.test(text) ? 'quick' : null
  const stripped = text.replace(TURN_MENTION_RE, ' ').replace(/\s{2,}/g, ' ').trim()
  return {
    messageText: stripped || raw.trim(),
    toolsRequested,
    searchMode,
  }
}

export type TurnIntentFlags = {
  tools: boolean
  searchMode: SearchMode | null
}

/** Intent for a brand-new turn. */
export const intentFromMentions = (parsed: ParsedTurnMentions): TurnIntentFlags => ({
  tools: parsed.toolsRequested,
  searchMode: parsed.searchMode,
})

/** Search mode of an existing reply (legacy replies without a mode were quick). */
export const searchModeOfReply = (reply?: {
  search?: boolean
  searchMode?: SearchMode
} | null): SearchMode | null => {
  if (!reply || reply.search !== true) {
    return null
  }
  return reply.searchMode ?? 'quick'
}

/**
 * Intent after an edit / regenerate / retry.
 *
 * Explicit mention tokens in the edited text win. When the text carries no
 * mention token, the previous turn's intent is kept so editing a message never
 * silently drops tools or search.
 */
export const inheritTurnIntent = (input: {
  parsed: ParsedTurnMentions
  previousTools: boolean
  previousSearchMode: SearchMode | null
}): TurnIntentFlags => {
  const explicit = input.parsed.toolsRequested || input.parsed.searchMode !== null
  if (explicit) {
    return intentFromMentions(input.parsed)
  }
  return {
    tools: input.previousTools,
    searchMode: input.previousSearchMode,
  }
}
