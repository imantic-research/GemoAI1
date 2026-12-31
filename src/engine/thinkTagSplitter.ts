/**
 * Real-time streaming splitter for inline reasoning tags (<think>, <thought>,
 * <reasoning>) emitted inside assistant text deltas by OpenAI-compatible
 * gateways (Ollama, vLLM, DeepSeek proxies, OpenRouter, LM Studio, etc.).
 *
 * Zero artificial delay: normal text outside tags is emitted immediately on
 * every chunk. Only a trailing partial tag prefix (at most ~12 chars, e.g.
 * `<th`) is held until the next chunk disambiguates it.
 */

export type SplitChunk =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }

const TAG_NAMES = ['think', 'thought', 'reasoning'] as const

const OPEN_TAGS = TAG_NAMES.map((name) => `<${name}>`)
const CLOSE_TAGS = TAG_NAMES.map((name) => `</${name}>`)

/** Length of the longest suffix of `input` that is a strict prefix of any tag in `tags`. */
const partialTagSuffixLength = (input: string, tags: readonly string[]): number => {
  const lower = input.toLowerCase()
  const maxCheck = Math.min(lower.length, Math.max(...tags.map((t) => t.length)) - 1)
  for (let len = maxCheck; len >= 1; len -= 1) {
    const suffix = lower.slice(lower.length - len)
    if (tags.some((tag) => tag.startsWith(suffix))) {
      return len
    }
  }
  return 0
}

export type ThinkTagSplitter = {
  push: (chunk: string) => SplitChunk[]
  flush: () => SplitChunk[]
  readonly inThinking: boolean
}

export const createThinkTagSplitter = (): ThinkTagSplitter => {
  let buffer = ''
  let activeTag: string | null = null

  const findNextTag = (input: string, tags: readonly string[]): { index: number; tag: string } | null => {
    const lower = input.toLowerCase()
    let bestIndex = -1
    let bestTag = ''
    for (const tag of tags) {
      const idx = lower.indexOf(tag)
      if (idx !== -1 && (bestIndex === -1 || idx < bestIndex)) {
        bestIndex = idx
        bestTag = tag
      }
    }
    return bestIndex === -1 ? null : { index: bestIndex, tag: bestTag }
  }

  const push = (chunk: string): SplitChunk[] => {
    if (!chunk) {
      return []
    }
    buffer += chunk
    const out: SplitChunk[] = []
    while (buffer.length > 0) {
      if (activeTag === null) {
        const open = findNextTag(buffer, OPEN_TAGS)
        if (open) {
          if (open.index > 0) {
            out.push({ type: 'text', text: buffer.slice(0, open.index) })
          }
          // Extract bare name from `<name>` -> `name`
          activeTag = open.tag.slice(1, -1)
          buffer = buffer.slice(open.index + open.tag.length)
          continue
        }
        // No complete open tag: emit everything except a possible partial `<...` suffix.
        const hold = partialTagSuffixLength(buffer, OPEN_TAGS)
        const emitEnd = buffer.length - hold
        if (emitEnd > 0) {
          out.push({ type: 'text', text: buffer.slice(0, emitEnd) })
          buffer = buffer.slice(emitEnd)
        }
        break
      }
      // Only THIS block's own closing tag ends it — a literal `</thought>` or
      // `</reasoning>` inside <think> content must stay as reasoning text.
      const closeTag = `</${activeTag}>`
      const close = findNextTag(buffer, [closeTag])
      if (close) {
        if (close.index > 0) {
          out.push({ type: 'reasoning', text: buffer.slice(0, close.index) })
        }
        activeTag = null
        buffer = buffer.slice(close.index + close.tag.length)
        continue
      }
      // Hold only a suffix that could be a partial of the active closing tag.
      const hold = partialTagSuffixLength(buffer, [closeTag])
      const emitEnd = buffer.length - hold
      if (emitEnd > 0) {
        out.push({ type: 'reasoning', text: buffer.slice(0, emitEnd) })
        buffer = buffer.slice(emitEnd)
      }
      break
    }
    return out
  }

  const flush = (): SplitChunk[] => {
    if (!buffer) {
      return []
    }
    const text = buffer
    buffer = ''
    return [{ type: activeTag === null ? 'text' : 'reasoning', text }]
  }

  return {
    push,
    flush,
    get inThinking() {
      return activeTag !== null
    },
  }
}
