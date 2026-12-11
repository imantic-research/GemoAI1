/**
 * Gemo Tools v2 — كتالوج أدوات الصور.
 *
 * ست أدوات موحدة؛ توليد الصور يمر حصرًا عبر المسار الموحّد
 * core/imagePipeline (مسار تنفيذ واحد للتوليد في كل التطبيق).
 */

import {
  analyzeImage,
  applyImageOps,
  canvasToDataUrl,
  rememberGeneratedImage,
  resolveImageSource,
  upscaleImage,
  varyImage,
  type ImageExportFormat,
} from '../imageOps.js'
import type { GemoToolDefinition, ToolExecuteResult, ToolContext } from '../core/types.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const fail = (summary: string, output: string, reason: ToolExecuteResult['reason'] = 'aborted'): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason,
})

const deliverImage = (dataUrl: string, prompt: string, label: string): ToolExecuteResult => {
  rememberGeneratedImage(dataUrl, prompt)
  return {
    ok: true,
    summary: label,
    output: `${label}. The image is displayed in the chat (the user can open or download it). ${prompt ? `Prompt: ${prompt.slice(0, 120)}` : ''}`.trim(),
    imageBlocks: [{ url: dataUrl, prompt }],
  }
}

const imageGenerateTool: GemoToolDefinition = {
  name: 'image_generate',
  category: 'image',
  description:
    'Generate a real image from a text prompt (runs directly on request — no extra approval). The request may be auto-rewritten into a detailed English scene prompt for higher fidelity. Later image tools can reference the result as "latest".',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'What to depict — subject, style, composition', maxLength: 1000 },
      size: { type: 'string', description: 'Optional WxH, e.g. "1024x1024"' },
      quality: { type: 'string', enum: ['high', 'hd', 'standard'], description: 'Quality preset (default high)' },
    },
    required: ['prompt'],
  },
  execute: async (input, context) => {
    const prompt = asText(input.prompt).trim().slice(0, 1000)
    if (!prompt) {
      return fail('Empty prompt', 'Error: empty image prompt.')
    }
    // التحميل الكسول: سلسلة مزودي الصور ثقيلة (إعدادات/حصص) ولا تُجلب إلا عند التنفيذ
    const { getImageGenTarget } = await import('../../providers/store.js')
    const { generateChatImage } = await import('../core/imagePipeline.js')
    const target = getImageGenTarget()
    const result = await generateChatImage(
      target
        ? { context: target.context, modelId: target.modelId, source: target.source }
        : null,
      {
        prompt,
        size: asText(input.size).trim().toLowerCase(),
        quality: asText(input.quality).trim().toLowerCase() as 'high' | 'hd' | 'standard' | undefined,
        signal: context.signal,
      },
      {
        enhance: true,
        enhanceContext: context.model
          ? { provider: context.provider, model: context.model }
          : undefined,
      }
    )
    if (!result.ok) {
      return fail(
        `Generation failed (${result.kind})`,
        `Image generation failed (${result.kind})${result.error.message ? `: ${result.error.message}` : ''}.\n${result.guidance}\nDo not fall back to SVG/canvas drawing unless the user explicitly asks for code-drawn graphics, and never pretend an image was generated.`,
        result.reason
      )
    }
    return {
      ok: true,
      summary: 'Image generated',
      output: `Image generated successfully${result.enhanced ? ' (the request was auto-rewritten into a detailed English scene prompt, semantics preserved)' : ''} with model ${target?.modelId ?? ''}. It is displayed in the chat. Subsequent image tools can reference it as "latest" or by history number.`,
      imageBlocks: [{ url: result.src, prompt }],
    }
  },
  risk: 'generate',
  timeoutMs: 90_000,
  parallelSafe: false,
  retryOnTransient: false,
  isAvailable: (availability) => availability.imageReady,
  settingsKey: 'image_generate',
  maxCallsPerTurn: 5,
}

const imageEditTool: GemoToolDefinition = {
  name: 'image_edit',
  category: 'image',
  description:
    'Edit an image with real canvas operations: resize/crop/rotate/flip plus filters (brightness, contrast, saturate, grayscale, sepia, invert, hue-rotate, blur). Source defaults to the latest generated image ("latest"), or pass a URL.',
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Image URL or "latest" (default)' },
      ops: {
        type: 'object',
        description: 'Operations to apply',
        properties: {
          resize: {
            type: 'object',
            properties: {
              width: { type: 'integer' },
              height: { type: 'integer' },
              fit: { type: 'string', enum: ['cover', 'contain', 'stretch'] },
            },
          },
          crop: {
            type: 'object',
            properties: { x: { type: 'integer' }, y: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' } },
          },
          rotate: { type: 'number', description: 'Degrees clockwise' },
          flip_h: { type: 'boolean' },
          flip_v: { type: 'boolean' },
          background: { type: 'string', description: 'CSS color for letterbox areas' },
          filters: {
            type: 'object',
            properties: {
              brightness: { type: 'number', description: '1 = original' },
              contrast: { type: 'number' },
              saturate: { type: 'number' },
              grayscale: { type: 'boolean' },
              sepia: { type: 'boolean' },
              invert: { type: 'boolean' },
              hue: { type: 'number', description: 'Hue-rotate degrees (-360..360)' },
              blur: { type: 'number', description: 'Blur px (0-40)' },
            },
          },
        },
      },
    },
    required: ['ops'],
  },
  execute: async (input, context) => {
    const ops = (input.ops ?? {}) as Record<string, unknown>
    const filters = (ops.filters ?? {}) as Record<string, unknown>
    try {
      const { image } = await resolveImageSource(asText(input.source), context.signal)
      const canvas = applyImageOps(image, {
        ...(ops.resize
          ? {
              resize: {
                width: asNumber((ops.resize as Record<string, unknown>).width),
                height: asNumber((ops.resize as Record<string, unknown>).height),
                fit: (asText((ops.resize as Record<string, unknown>).fit) || 'stretch') as 'cover' | 'contain' | 'stretch',
              },
            }
          : {}),
        ...(ops.crop
          ? {
              crop: {
                x: asNumber((ops.crop as Record<string, unknown>).x) ?? 0,
                y: asNumber((ops.crop as Record<string, unknown>).y) ?? 0,
                width: asNumber((ops.crop as Record<string, unknown>).width) ?? image.width,
                height: asNumber((ops.crop as Record<string, unknown>).height) ?? image.height,
              },
            }
          : {}),
        rotate: asNumber(ops.rotate),
        flipH: ops.flip_h === true,
        flipV: ops.flip_v === true,
        background: asText(ops.background) || undefined,
        filters: {
          brightness: asNumber(filters.brightness),
          contrast: asNumber(filters.contrast),
          saturate: asNumber(filters.saturate),
          grayscale: filters.grayscale === true,
          sepia: filters.sepia === true,
          invert: filters.invert === true,
          hue: asNumber(filters.hue),
          blur: asNumber(filters.blur),
        },
      })
      if (canvas.width === image.width && canvas.height === image.height && Object.keys(ops).length === 0) {
        return fail('No-op edit', 'The ops object was empty — nothing to change. Pass at least one operation.')
      }
      const dataUrl = canvasToDataUrl(canvas, 'png')
      return deliverImage(dataUrl, `edit of ${asText(input.source) || 'latest'}`, 'Edited image (canvas operations applied)')
    } catch (error) {
      return fail('Edit failed', `Image edit failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  },
  risk: 'generate',
  timeoutMs: 20_000,
  parallelSafe: false,
  retryOnTransient: false,
  settingsKey: 'image_edit',
  maxCallsPerTurn: 8,
}

const imageAnalyzeTool: GemoToolDefinition = {
  name: 'image_analyze',
  category: 'image',
  description:
    'Analyze an image with real pixel inspection: dimensions, aspect ratio, transparency and dominant colors. Source defaults to "latest".',
  parameters: {
    type: 'object',
    properties: { source: { type: 'string', description: 'Image URL or "latest" (default)' } },
    required: [],
  },
  execute: async (input, context) => {
    try {
      const { image } = await resolveImageSource(asText(input.source), context.signal)
      const analysis = analyzeImage(image)
      return {
        ok: true,
        summary: `${analysis.width}×${analysis.height}`,
        output: [
          'Image analysis (real pixel inspection):',
          `- dimensions: ${analysis.width}×${analysis.height} px (${analysis.megapixels} MP)`,
          `- aspect ratio: ${analysis.aspectRatio}`,
          `- transparent area: ${Math.round(analysis.transparentRatio * 100)}%`,
          `- dominant colors: ${analysis.dominantColors.map((color) => `${color.hex} (~${Math.round(color.ratio * 100)}%)`).join(', ')}`,
        ].join('\n'),
      }
    } catch (error) {
      return fail('Image analysis failed', error instanceof Error ? error.message : String(error))
    }
  },
  risk: 'readonly',
  timeoutMs: 15_000,
  parallelSafe: true,
  retryOnTransient: false,
  settingsKey: 'image_analyze',
  maxCallsPerTurn: 8,
}

const imageUpscaleTool: GemoToolDefinition = {
  name: 'image_upscale',
  category: 'image',
  description: 'Upscale an image by a factor (2-4) with high-quality resampling, up to 4096px. Source defaults to "latest".',
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Image URL or "latest" (default)' },
      factor: { type: 'integer', description: 'Upscale factor (default 2)' },
    },
    required: [],
  },
  execute: async (input, context) => {
    const factor = asNumber(input.factor) ?? 2
    try {
      const { image } = await resolveImageSource(asText(input.source), context.signal)
      if (image.width * factor > 4096 || image.height * factor > 4096) {
        return fail('Too large', `Upscaling to ${image.width * factor}×${image.height * factor} would exceed the 4096px limit.`)
      }
      const canvas = upscaleImage(image, factor)
      const dataUrl = canvasToDataUrl(canvas, 'png')
      return deliverImage(dataUrl, `upscaled ×${factor} (resampling)`, `Upscaled ×${factor} → ${canvas.width}×${canvas.height} (high-quality resampling)`)
    } catch (error) {
      return fail('Upscale failed', error instanceof Error ? error.message : String(error))
    }
  },
  risk: 'generate',
  timeoutMs: 25_000,
  parallelSafe: false,
  retryOnTransient: false,
  settingsKey: 'image_upscale',
  maxCallsPerTurn: 5,
}

const imageVariationTool: GemoToolDefinition = {
  name: 'image_variation',
  category: 'image',
  description: 'Create a deterministic variation of an image (mirror/scale/hue/brightness transform driven by a seed). Source defaults to "latest".',
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Image URL or "latest" (default)' },
      seed: { type: 'string', description: 'Variation seed (default: auto)' },
    },
    required: [],
  },
  execute: async (input, context) => {
    try {
      const { image } = await resolveImageSource(asText(input.source), context.signal)
      const seed = asText(input.seed) || String(Date.now())
      const canvas = varyImage(image, seed)
      const dataUrl = canvasToDataUrl(canvas, 'png')
      return deliverImage(dataUrl, `variation (seed ${seed.slice(0, 16)})`, 'Created a real variation (mirror/scale/hue/brightness transform)')
    } catch (error) {
      return fail('Variation failed', error instanceof Error ? error.message : String(error))
    }
  },
  risk: 'generate',
  timeoutMs: 15_000,
  parallelSafe: false,
  retryOnTransient: false,
  settingsKey: 'image_variation',
  maxCallsPerTurn: 5,
}

const imageExportTool: GemoToolDefinition = {
  name: 'image_export',
  category: 'image',
  description:
    'Export an image to a specific format (png/jpeg/webp) with a chosen file name, delivered as a chat file. Source defaults to "latest".',
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Image URL or "latest" (default)' },
      format: { type: 'string', enum: ['png', 'jpeg', 'webp'], description: 'Output format (default png)' },
      quality: { type: 'number', description: 'jpeg/webp quality 0-1 (default 0.92)' },
      path: { type: 'string', description: 'File name for the export (default image.png)' },
    },
    required: [],
  },
  execute: async (input, context) => {
    const path = asText(input.path).trim() || 'image.png'
    const format = (asText(input.format) || 'png') as ImageExportFormat
    try {
      const { image } = await resolveImageSource(asText(input.source), context.signal)
      const dataUrl = canvasToDataUrl(image.source, format, asNumber(input.quality) ?? 0.92)
      return deliverImage(dataUrl, path, `exported image (${format}, file name "${path}")`)
    } catch (error) {
      return fail('Export failed', `Could not export the image: ${error instanceof Error ? error.message : String(error)}`)
    }
  },
  risk: 'generate',
  timeoutMs: 15_000,
  parallelSafe: false,
  retryOnTransient: false,
  settingsKey: 'image_export',
  maxCallsPerTurn: 4,
}

export const toolFacts: readonly GemoToolDefinition[] = [
  imageGenerateTool,
  imageEditTool,
  imageAnalyzeTool,
  imageUpscaleTool,
  imageVariationTool,
  imageExportTool,
]

export type { ToolContext }
