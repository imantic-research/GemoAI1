/**
 * responsesWire.ts — OpenAI Responses API wire translation (v2.10).
 *
 * GPT-6-era gateways (Codex CLI / Codex Desktop relays such as
 * https://jarvisai.to/v1) speak the Responses API at POST {base}/responses
 * and reject Chat Completions outright (verified live: "This service only
 * supports the Responses API", plus streaming-only). These pure helpers
 * translate between the two wire shapes so every layer — the SPA engine
 * adapter and the Worker proxy — reuses ONE conversion:
 *   - chat messages       -> Responses `input` items (+ `instructions`)
 *   - chat tools          -> flat Responses function tools
 *   - reasoning_effort    -> reasoning: { effort }
 *
 * Live-verified against jarvisai.to on 2026-12-17: text streaming, reasoning
 * summaries, function calls, and full function_call/function_call_output
 * round-trips with exactly these item shapes.
 */

export type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/** OpenAI chat-completions wire message (loose JSON — both callers feed it). */
export type WireChatMessage = {
  role: string
  content: string | WireContentPart[] | null
  tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string } }[]
  tool_call_id?: string
}

export type ResponsesInputItem = Record<string, unknown>

const textOfContent = (content: WireChatMessage['content']): string => {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  return content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

const imagesOfContent = (content: WireChatMessage['content']): ResponsesInputItem[] => {
  if (!Array.isArray(content)) {
    return []
  }
  return content
    .filter((part): part is { type: 'image_url'; image_url: { url: string } } => part.type === 'image_url')
    .map((part) => ({ type: 'input_image', image_url: part.image_url.url }))
}

/**
 * System/developer messages travel as `instructions`; everything else becomes
 * an input item. Assistant tool_calls become function_call items and tool
 * messages become function_call_output items — the exact shapes the gateway
 * round-trips (verified with a real get_weather call).
 */
export const responsesInputItems = (messages: WireChatMessage[]): ResponsesInputItem[] => {
  const items: ResponsesInputItem[] = []
  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') {
      continue
    }
    if (message.role === 'tool') {
      items.push({
        type: 'function_call_output',
        call_id: message.tool_call_id ?? '',
        output: textOfContent(message.content),
      })
      continue
    }
    const text = textOfContent(message.content)
    const images = imagesOfContent(message.content)
    if (message.role === 'assistant') {
      if (text) {
        items.push({ role: 'assistant', content: text })
      }
      for (const call of message.tool_calls ?? []) {
        items.push({
          type: 'function_call',
          call_id: call.id ?? '',
          name: call.function?.name ?? '',
          arguments: call.function?.arguments ?? '',
        })
      }
      continue
    }
    // user (and any unknown role): plain string when text-only, parts when
    // images are attached — both are first-class Responses input shapes.
    if (images.length > 0) {
      items.push({
        role: 'user',
        content: [
          ...(text ? [{ type: 'input_text', text }] : []),
          ...images,
        ],
      })
    } else {
      items.push({ role: 'user', content: text })
    }
  }
  return items
}

/** System + developer messages join into the Responses `instructions`. */
export const responsesInstructions = (messages: WireChatMessage[]): string | undefined => {
  const parts = messages
    .filter((message) => message.role === 'system' || message.role === 'developer')
    .map((message) => textOfContent(message.content).trim())
    .filter((part) => part.length > 0)
  return parts.length > 0 ? parts.join('\n\n') : undefined
}

type WireTool = {
  type?: string
  function?: { name?: string; description?: string; parameters?: Record<string, unknown> }
}

/** Nested chat tools -> flat Responses function tools. */
export const responsesTools = (tools: unknown): { type: 'function'; name: string; description: string; parameters: Record<string, unknown> }[] | undefined => {
  if (!Array.isArray(tools)) {
    return undefined
  }
  const flat = tools
    .filter((tool): tool is WireTool => typeof tool === 'object' && tool !== null)
    .map((tool) => ({
      type: 'function' as const,
      name: tool.function?.name ?? '',
      description: tool.function?.description ?? '',
      parameters: tool.function?.parameters ?? { type: 'object', properties: {} },
    }))
    .filter((tool) => tool.name.length > 0)
  return flat.length > 0 ? flat : undefined
}

const RESPONSES_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh'])

/**
 * v2.10.1 — GPT-6 reasoning is slow and silent by default: with no explicit
 * effort the gateway picks its own high level (measured live: ~52s before any
 * text) and it only streams summaries when `summary` is requested. So:
 *  - effort "none" stays the honest off switch (fastest path);
 *  - any other effort keeps the requested level and asks for `summary: "auto"`
 *    so Thinking renders live while the model works;
 *  - Auto (no valid effort) uses the shortest reasoning level, "low".
 */
export const responsesReasoning = (
  payload: Record<string, unknown>
): { reasoning: { effort?: string; summary?: 'auto' } } => {
  const effort = payload.reasoning_effort
  const normalized =
    typeof effort === 'string' && RESPONSES_EFFORTS.has(effort.trim().toLowerCase())
      ? effort.trim().toLowerCase()
      : undefined
  if (normalized === 'none') {
    return { reasoning: { effort: 'none' } }
  }
  return { reasoning: { effort: normalized ?? 'low', summary: 'auto' } }
}

/**
 * Chat-completions-only fields the Responses API must never receive. The
 * gateway (and the official API) reject unknown params instead of ignoring
 * them, so the strip is explicit, not accidental.
 */
export const CHAT_ONLY_FIELDS = [
  'messages',
  'stream_options',
  'logit_bias',
  'logprobs',
  'top_logprobs',
  'n',
  'service_tier',
  'prediction',
  'user',
  'reasoning_effort',
  'max_tokens',
  'max_completion_tokens',
  'max_output_tokens',
  'functions',
  'function_call',
] as const
