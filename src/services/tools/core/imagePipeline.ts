/**
 * Gemo Tools v2 — مسار تنفيذ الصور الموحّد (مسار واحد لا أكثر).
 *
 * كان في النظام القديم ثلاثة مسارات منفصلة تنفّذ نفس منطق توليد الصور
 * (أداة image_generate، التوجيه المباشر في مسار البث، وإعادة التوليد).
 * هذا الموديول هو المسار الوحيد: تحسين المطالبة (اختياري) → توليد حقيقي
 * عبر api/imageGen → تذكّر الصورة → تسجيل الحصة ونتيجة العملية →
 * تصنيف الأخطاء مع إرشاد موحّد.
 */

import { ApiError } from '../../api/client.js'
import { generateImage, classifyImageError, type ImageErrorKind } from '../../api/imageGen.js'
import { enhanceImagePrompt } from '../imagePromptEnhance.js'
import { rememberGeneratedImage } from '../imageOps.js'
import { recordImageGenerationOutcome } from '../../providers/operationRegistry.js'
import { recordImageGenerated } from '../../chat/imageQuota.js'
import type { ProviderContext } from '../../providers/types.js'

export type ImageGenerationGuidance = Record<ImageErrorKind, string>

export const IMAGE_FAILURE_GUIDANCE: ImageGenerationGuidance = {
  'no-endpoint':
    'The selected image provider has NO image generation API (all endpoint paths returned 404). Tell the user clearly: this provider cannot generate images at all — they should add a provider that offers real image generation (z.ai / Zhipu GLM-Image or CogView, OpenAI DALL-E, SiliconFlow FLUX...) in Settings > Providers > Add, then select it under Settings > Providers > Image Model and press Test.',
  auth: 'The image endpoint rejected the API key (401/403). Tell the user to check the key of the image provider in Settings > Providers.',
  model: 'The endpoint rejected this model id for image generation. Suggest picking a different image model (or provider) in Settings > Providers > Image Model.',
  quota: 'The image request was rate-limited or the account balance is insufficient (402/429). Tell the user to top up or retry in a moment.',
  params: 'The provider rejected the generation parameters. Retry once without size/quality parameters; if it still fails, this provider + model combination is not compatible.',
  server: 'The image service returned a server error (5xx). Retry once; if it persists, tell the user the provider is having trouble right now.',
  network: 'The image request never reached the provider (offline or blocked). Tell the user to check the network or the provider base URL.',
  unknown: 'The exact cause is unknown; the user can verify the provider in Settings > Providers > Image Model (Test button).',
}

export type ChatImageInput = {
  prompt: string
  size?: string
  quality?: 'high' | 'hd' | 'standard'
  signal?: AbortSignal
}

export type ChatImageSuccess = {
  ok: true
  src: string
  finalPrompt: string
  enhanced: boolean
  endpoint?: string
}

export type ChatImageFailure = {
  ok: false
  kind: ImageErrorKind
  error: ApiError
  guidance: string
  reason: 'resource_exhausted' | 'provider_error' | 'network_error'
}

export type ChatImageResult = ChatImageSuccess | ChatImageFailure

const noImageModelFailure = (): ChatImageFailure => ({
  ok: false,
  kind: 'no-endpoint',
  error: new ApiError('http', 'No image generation model is configured', 400),
  guidance: [
    'No image generation model is configured, so a real image cannot be generated right now.',
    'Tell the user clearly (in their language): real image generation needs an image model.',
    'Guide them: Settings → Providers → Image Model — pick any configured provider and an image model there (it can be a different provider than the chat one), then use the Test button to verify it works.',
    'Do NOT write an SVG, HTML or canvas drawing as a substitute for the requested photo/artwork, and do NOT pretend an image was generated. Offering a vector/code drawing is acceptable ONLY if the user explicitly asks for SVG or code-drawn graphics.',
  ].join('\n'),
  reason: 'resource_exhausted',
})

/**
 * المسار الموحّد لتوليد صورة واحدة. لا يُستدعى generateImage من أي
 * مكان آخر في التطبيق.
 */
export const generateChatImage = async (
  target: { context: ProviderContext; modelId: string; providerId?: string; source?: string } | null,
  input: ChatImageInput,
  options: {
    enhance?: boolean
    enhanceContext?: { provider: ProviderContext; model: string }
    recordQuota?: boolean
  } = {}
): Promise<ChatImageResult> => {
  const prompt = input.prompt.trim().slice(0, 1000)
  if (!prompt) {
    return {
      ok: false,
      kind: 'params',
      error: new ApiError('http', 'Empty image prompt', 400),
      guidance: 'The image prompt was empty. Ask the user what exactly to depict, then try again.',
      reason: 'provider_error',
    }
  }
  if (!target) {
    return noImageModelFailure()
  }

  let finalPrompt = prompt
  let enhanced = false
  if (options.enhance !== false && options.enhanceContext) {
    const enhancedPrompt = await enhanceImagePrompt(
      options.enhanceContext.provider,
      options.enhanceContext.model,
      prompt,
      input.signal
    )
    if (enhancedPrompt) {
      finalPrompt = enhancedPrompt
      enhanced = true
    }
  }

  const sizeValid = typeof input.size === 'string' && /^\d{3,4}x\d{3,4}$/.test(input.size) ? input.size : undefined
  const qualityValid = (['high', 'hd', 'standard'] as const).includes(
    input.quality as 'high' | 'hd' | 'standard'
  )
    ? (input.quality as 'high' | 'hd' | 'standard')
    : 'high'

  try {
    const result = await generateImage(target.context, target.modelId, finalPrompt, input.signal, {
      ...(sizeValid ? { size: sizeValid } : {}),
      quality: qualityValid,
    })
    rememberGeneratedImage(result.src, finalPrompt)
    recordImageGenerationOutcome(target.context.id, target.modelId, {
      ok: true,
      endpoint: result.endpoint,
    })
    if (options.recordQuota !== false) {
      recordImageGenerated(result.quota)
    }
    return {
      ok: true,
      src: result.src,
      finalPrompt,
      enhanced,
      endpoint: result.endpoint,
    }
  } catch (error) {
    const apiError =
      error instanceof ApiError
        ? error
        : new ApiError('network', error instanceof Error ? error.message : String(error))
    const info = classifyImageError(apiError)
    recordImageGenerationOutcome(target.context.id, target.modelId, {
      ok: false,
      kind: info.kind,
      detail: info.message,
    })
    return {
      ok: false,
      kind: info.kind,
      error: apiError,
      guidance: IMAGE_FAILURE_GUIDANCE[info.kind],
      reason:
        info.kind === 'no-endpoint'
          ? 'resource_exhausted'
          : info.kind === 'network'
            ? 'network_error'
            : 'provider_error',
    }
  }
}
