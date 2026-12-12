import { completeText } from '../api/openai.js'
import type { ProviderContext } from '../providers/types.js'

const isDetailedEnglishPrompt = (prompt: string): boolean => {
  if (prompt.length < 320) {
    return false
  }
  const ascii = prompt.replace(/[^\x20-\x7E]/g, '')
  return ascii.length / prompt.length > 0.92
}

const SYSTEM_PROMPT = [
  'You are an image-generation prompt engineer (the same role ChatGPT Images and Claude use before calling a diffusion model).',
  'Rewrite the user request into ONE rich English image prompt for a text-to-image diffusion model (FLUX family).',
  'Rules:',
  '1. Preserve the user\'s subject, count, actions and any quoted text EXACTLY — never invent a different subject or change the meaning. Translate faithfully from any language.',
  '2. Make the scene concrete: main subject with specific visual attributes, its action/pose, the setting/background, composition and framing (close-up / wide shot / angle), lighting (direction, warmth, mood), color palette, and medium/style (photograph, 3D render, flat illustration, watercolor...). For photographs add camera feel (lens, depth of field).',
  '3. ONE coherent scene in ONE paragraph of 60-110 words. No keyword stacking, no "masterpiece/8k/trending on artstation" spam, no artist names.',
  '4. If the user wants readable text in the image, keep it short and put the exact wording in double quotes. Otherwise prefer a prompt that needs no text.',
  '5. Output ONLY the final English prompt — no quotes around it, no explanations, no lists.',
].join('\n')

export const enhanceImagePrompt = async (
  context: ProviderContext,
  model: string,
  userPrompt: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const trimmed = userPrompt.trim()
  if (!trimmed || isDetailedEnglishPrompt(trimmed)) {
    return null
  }
  try {
    const enhanced = await completeText(
      context,
      {
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: trimmed.slice(0, 1200) },
        ],
        max_tokens: 600,
        temperature: 0.7,
      },
      signal
    )
    const prompt = enhanced.trim().replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 1200)
    if (prompt.length >= 24 && !/^(sure|okay|here|i can|sorry|عذرا|حسنا)/i.test(prompt)) {
      return prompt
    }
    return null
  } catch {
    return null
  }
}
