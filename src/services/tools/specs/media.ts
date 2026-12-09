import type { BuiltinToolName } from '../types.js'
import type { ToolSpec } from '../specTypes.js'

export const mediaSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  image_generate: {
    name: 'image_generate',
    spec: {
      type: 'function',
      function: {
        name: 'image_generate',
        description:
          "Generate a real image from text via the configured image model (provider's /images/generations — not SVG/canvas drawing). Call whenever the user asks to create/draw/design a picture, photo, illustration, artwork or poster. Pass the user's request verbatim in prompt (any language; auto-rewritten into a rich English scene) plus any requested visual details exactly. If no image model is configured, say so honestly and point to Settings → Providers → Image Model — never substitute an SVG/HTML drawing.",
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'The image request — user intent verbatim (any language) plus any details the user asked for' },
            size: {
              type: 'string',
              description: "Output size like '1024x1024' (square), '1536x1024' (wide) or '1024x1536' (tall). Omit for the provider default.",
            },
            quality: {
              type: 'string',
              description: "Quality tier: 'high' (default) or 'standard' when the user wants it faster. Omit for high.",
            },
          },
          required: ['prompt'],
        },
      },
    },
  },
  image_edit: {
    name: 'image_edit',
    spec: {
      type: 'function',
      function: {
        name: 'image_edit',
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
                  properties: {
                    x: { type: 'integer' },
                    y: { type: 'integer' },
                    width: { type: 'integer' },
                    height: { type: 'integer' },
                  },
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
      },
    },
  },
  image_analyze: {
    name: 'image_analyze',
    spec: {
      type: 'function',
      function: {
        name: 'image_analyze',
        description:
          'Inspect an image with real pixel analysis: dimensions, aspect ratio, megapixels, transparent-area ratio, dominant color palette with proportions.',
        parameters: {
          type: 'object',
          properties: { source: { type: 'string', description: 'Image URL or "latest" (default)' } },
          required: [],
        },
      },
    },
  },
  image_upscale: {
    name: 'image_upscale',
    spec: {
      type: 'function',
      function: {
        name: 'image_upscale',
        description:
          'Upscale an image by a factor (1.1-4) using multi-step high-quality resampling. Honest note: this is real resampling (crisp edges, no AI-invented detail).',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Image URL or "latest" (default)' },
            factor: { type: 'number', description: 'Scale factor (default 2, max 4)' },
          },
          required: [],
        },
      },
    },
  },
  image_variation: {
    name: 'image_variation',
    spec: {
      type: 'function',
      function: {
        name: 'image_variation',
        description:
          'Create a variation of an image: a deterministic transform mix (mirror, scale/crop, hue, brightness, saturation) driven by a seed — a genuinely new image, not a copy.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Image URL or "latest" (default)' },
            seed: { type: 'string', description: 'Variation seed; different seeds give different results' },
          },
          required: [],
        },
      },
    },
  },
  image_export: {
    name: 'image_export',
    spec: {
      type: 'function',
      function: {
        name: 'image_export',
        description:
          'Save an image into the workspace as a real binary file (png/jpeg/webp) and show it in the chat for download.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Image URL or "latest" (default)' },
            path: { type: 'string', description: 'Destination file name, e.g. hero.png' },
            format: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
            quality: { type: 'number', description: '0-1 (jpeg/webp only, default 0.92)' },
          },
          required: [],
        },
      },
    },
  },
}
