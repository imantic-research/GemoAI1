const sources = new Map<string, string>()
const MAX_ENTRIES = 200

export const rememberSuggestionSource = (answer: string, source: string): void => {
  const key = answer.trim()
  const label = source.trim()
  if (!key || !label) {
    return
  }
  sources.delete(key)
  sources.set(key, label)
  if (sources.size > MAX_ENTRIES) {
    const oldest = sources.keys().next().value
    if (oldest !== undefined) {
      sources.delete(oldest)
    }
  }
}

export const peekSuggestionSource = (text: string): string | undefined => {
  const key = text.trim()
  return key ? sources.get(key) : undefined
}
