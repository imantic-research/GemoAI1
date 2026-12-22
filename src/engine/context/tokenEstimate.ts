/**
 * The single token estimator shared by the SPA and the Worker.
 * Every value it returns is an ESTIMATE, never a provider-billed count.
 * Use `asTokenEstimate()` at API/UI boundaries to mark it as estimated.
 */
export type TokenEstimate = { tokens: number; estimated: true }

export const asTokenEstimate = (tokens: number): TokenEstimate => ({
  tokens: Math.max(0, Math.round(Number.isFinite(tokens) ? tokens : 0)),
  estimated: true,
})

/** Shared image estimate (default fallback when dimensions are unknown: 1100). */
export const DEFAULT_IMAGE_TOKENS = 1100

export const estimateImageTokens = (width: number, height: number): number =>
  Math.max(184, Math.round((Math.max(0, width) * Math.max(0, height)) / 3147))

export const estimateTextTokens = (text: string, options?: { dense?: boolean }): number => {
  if (!text) {
    return 0
  }
  const dense = options?.dense === true
  let ascii = 0
  let asciiDense = 0
  let arabic = 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) {
      ascii += 1
      if (
        dense &&
        ((code >= 0x21 && code <= 0x2f) || // ! " # $ % & ' ( ) * + , - . /
          (code >= 0x3a && code <= 0x40) || // : ; < = > ? @
          (code >= 0x5b && code <= 0x60) || // [ \ ] ^ _ `
          (code >= 0x7b && code <= 0x7e)) // { | } ~
      ) {
        asciiDense += 1
      }
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjk += 1
    } else if (code >= 0x0600 && code <= 0x06ff) {
      arabic += 1
    } else if (
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff)
    ) {
      cjk += 1
    } else if (
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    ) {
      arabic += 1
    } else {
      other += 1
    }
  }
  const asciiTokens = dense
    ? (ascii - asciiDense) / 4 + asciiDense / 1.8
    : ascii / 4
  return Math.ceil(asciiTokens + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

/**
 * Estimate tokens for one OpenAI-style content value (text or content parts).
 * The single implementation used by both the request builder and the SPA.
 */
export const estimateContentTokens = (
  content:
    | string
    | ({ type?: string; text?: string; image_url?: { url?: string } } | null)[]
    | null
    | undefined,
  dimsByUrl?: Map<string, { width: number; height: number }>
): number => {
  if (typeof content === 'string') {
    return estimateTextTokens(content)
  }
  if (!Array.isArray(content)) {
    return 0
  }
  let total = 0
  for (const part of content) {
    if (!part) {
      continue
    }
    if (part.type === 'text' && typeof part.text === 'string') {
      total += estimateTextTokens(part.text)
    } else if (part.type === 'image_url') {
      const url = part.image_url?.url
      const dims = url ? dimsByUrl?.get(url) : undefined
      total += dims ? estimateImageTokens(dims.width, dims.height) : DEFAULT_IMAGE_TOKENS
    }
  }
  return total
}

export const estimateMessageTokens = (
  message: {
    content?: unknown
    tool_calls?: { function: { arguments: string } }[] | null
  }
): number => {
  let total = 8
  const content = message.content
  if (typeof content === 'string') {
    total += estimateTextTokens(content)
  } else if (Array.isArray(content)) {
    for (const part of content as { type?: string; text?: string; image_url?: { url?: string } }[]) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        total += estimateTextTokens(part.text)
      } else if (part?.type === 'image_url') {
        total += DEFAULT_IMAGE_TOKENS
      }
    }
  }
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      total += estimateTextTokens(call.function?.arguments ?? '', { dense: true }) + 12
    }
  }
  return total
}

export const estimateMessagesTokens = (
  messages: { content?: unknown; tool_calls?: { function: { arguments: string } }[] | null }[]
): number => {
  let total = 0
  for (const message of messages) {
    total += estimateMessageTokens(message)
  }
  return total
}

export const estimateToolSpecsTokens = (
  tools: { function?: { name?: string; description?: string; parameters?: unknown } }[]
): number => {
  let denseChars = 0
  let proseChars = 0
  for (const tool of tools) {
    const fn = tool.function
    if (!fn) {
      continue
    }
    denseChars += (fn.name?.length ?? 0) + JSON.stringify(fn.parameters ?? {}).length + 48
    proseChars += fn.description?.length ?? 0
  }
  const structural = Math.ceil(denseChars * 0.45)
  const plain = denseChars - structural
  return Math.ceil(structural / 1.8 + plain / 4 + proseChars / 4)
}
