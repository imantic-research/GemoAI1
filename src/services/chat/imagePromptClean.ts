const COMMAND_PREFIX_RE =
  /^\s*(?:ممكن|ممكن\s+تعمل|من\s+فضلك|لوسمحت|please|pls|can\s+you|could\s+you|i\s+want|اريد|أريد|ابغى|عايز|عاوز|لولي)?\s*(?:اعمل(?:ي)?|اصنع(?:ي)?|أنشئ(?:ي)?|انشئ(?:ي)?|سوي(?:لي)?|صمم(?:ي)?|ارسم(?:ي)?|رسم(?:ي)?|خلق|حضر|عمل|make|creates?|created|generates?|generated|draw|paints?|renders?|designs?|sketch(?:es)?)\s*(?:لي|لِي|لي\s+لو\s+سمحت|me|for\s+me|us|a|an|the)?\s*(?:صور[هة]|صورة|صور\w*|image|images|picture|pictures|photos?|photograph\w*|pics?|pfp|artwork|logo|icon|wallpaper|poster|avatar|sticker|banner|thumbnail|drawing|painting|portrait|illustration)?\s*(?:لـ|لى|ل|من|of|for|about|with|showing|featuring|في)?\s*/iu

const POLITE_TAIL_RE = /[\s,،.]*(?:شكراً|شكرا|مشكور|thanks|thank\s+you|ty|please)[!.]*\s*$/iu

const METAPHOR_WORDS_RE = /^\s*(?:صور[هة]\s*(?:فقط)?|فقط\s+صور[هة]|a\s+photo\s*only|image\s+only)\s*(?:من|لـ|of|for)?\s*/iu

const stripEmojisOnlyForPrompt = (text: string): string => {
  return text
    .replace(/(?:[\u2700-\u27BF]\uFE0F?){2,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export const cleanImagePrompt = (text: string, referenceImageCount = 0): string => {
  let cleaned = (text ?? '').trim()
  let previous = ''
  for (let pass = 0; pass < 3 && cleaned !== previous; pass += 1) {
    previous = cleaned
    cleaned = cleaned.replace(COMMAND_PREFIX_RE, '')
  }
  cleaned = cleaned.replace(METAPHOR_WORDS_RE, '').replace(POLITE_TAIL_RE, '').trim()
  cleaned = stripEmojisOnlyForPrompt(cleaned)
  if (!cleaned) {
    cleaned = (text ?? '').trim()
  }
  if (referenceImageCount > 0 && /\b(?:like|similar|same\s+as|based\s+on)\b|مثل|زي|نفس\s+(?:هذه|هذا|الصور)/iu.test(text)) {
    cleaned += ` (follow the attached reference image${referenceImageCount > 1 ? 's' : ''} closely: match its style, composition and content as the user described)`
  }
  return cleaned.slice(0, 1800)
}

export type ImagePromptPreparation = {
  prompt: string
  refined: boolean
  referenceImages: number
}

const REFINE_SYSTEM_EN = [
  'You convert a user request into ONE precise English prompt for a text-to-image model.',
  'Rules:',
  '- Preserve EVERY requirement the user stated (subject, style, colors, composition, lighting, quantity, any text to render). Never add, drop, or change requirements.',
  '- The output is the prompt itself only - one paragraph, no headings, no quotes, no explanations, no markdown.',
  '- If the request references an attached image, include "match the attached reference image".',
  '- If the request is not an image description at all, return the most faithful literal English rendering of it.',
].join('\n')

export const refineImagePrompt = async (
  context: { baseUrl: string; apiKey: string },
  modelId: string,
  cleanedPrompt: string,
  referenceImages: number,
  signal?: AbortSignal
): Promise<string | null> => {
  if (!cleanedPrompt.trim() || !modelId) {
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  const onExternalAbort = () => controller.abort()
  signal?.addEventListener('abort', onExternalAbort, { once: true })
  try {
    const response = await fetch(`${context.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${context.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        temperature: 0.2,
        max_tokens: 260,
        messages: [
          { role: 'system', content: REFINE_SYSTEM_EN },
          {
            role: 'user',
            content: `${referenceImages > 0 ? `(${referenceImages} reference image${referenceImages > 1 ? 's' : ''} attached by the user)\n` : ''}User request: ${cleanedPrompt}`,
          },
        ],
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      return null
    }
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] }
    const raw = body.choices?.[0]?.message?.content?.trim() ?? ''
    if (!raw) {
      return null
    }
    const refined = raw
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```\s*$/, '')
      .replace(/^["“”«»\s]+|["“”«»\s]+$/g, '')
      .trim()
    if (!refined || refined.length > Math.max(600, cleanedPrompt.length * 6)) {
      return null
    }
    return refined.slice(0, 1800)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}

export const prepareImagePrompt = async (
  text: string,
  context: { baseUrl: string; apiKey: string },
  modelId: string,
  options?: { referenceImages?: number; signal?: AbortSignal }
): Promise<ImagePromptPreparation> => {
  const referenceImages = options?.referenceImages ?? 0
  const cleaned = cleanImagePrompt(text, referenceImages)
  const refined = await refineImagePrompt(context, modelId, cleaned, referenceImages, options?.signal)
  return {
    prompt: refined ?? cleaned,
    refined: refined !== null,
    referenceImages,
  }
}
