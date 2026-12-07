/**
 * Tool specs — media (item 4: the agent registry was one 1,200-line literal;
 * each domain now lives in its own module and tools.ts composes them).
 *
 * Pure data: moving these entries out of tools.ts cannot change behaviour.
 */
import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'


export const mediaSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  image_generate: {
    name: 'image_generate',
    spec: {
      type: 'function',
      function: {
        name: 'image_generate',
        description:
          "Generate a high-quality image from a text prompt using the configured image model (real image generation via the provider's /images/generations API — NOT SVG, canvas or CSS drawing). Call this whenever the user asks to create, draw, paint, design or make a picture, photo, illustration, artwork, anime, render, or poster. Pass the user's visual request in the prompt VERBATIM (any language is fine — v1.49 automatically rewrites it into a rich English scene prompt with faithful semantics before generation). If you add visual details the user asked for (style, colors, subject), include them exactly. Also use it to produce FRAMES for an animated GIF: call it several times with the same scene but small progressive changes (pose / position / expression), then pass the generated frame images to gif_assemble. If it reports that no image model is configured, tell the user honestly and point them to Settings → Providers → Image Model — never write an SVG/HTML drawing as a substitute for a requested photo or artwork.",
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
  gif_generate: {
    name: 'gif_generate',
    spec: {
      type: 'function',
      function: {
        name: 'gif_generate',
        description:
          'Generate a REAL animated GIF (GIF89a, real per-frame rendering + LZW encoding) from an animation PRESET: bounce | pulse | orbit | wave | typing | spinner | countdown | progress | particles | marquee. Presets render geometric shapes and text only — they CANNOT draw custom subjects. If the user wants an animated GIF of a real subject (a cat, a logo, a character): do NOT use presets and do NOT web-search — call image_generate 4-8 times with the same scene and small progressive changes to create frames, then gif_assemble those frames into the GIF.',
        parameters: {
          type: 'object',
          properties: {
            preset: {
              type: 'string',
              enum: [
                'bounce',
                'pulse',
                'orbit',
                'wave',
                'typing',
                'spinner',
                'countdown',
                'progress',
                'particles',
                'marquee',
              ],
              description: 'Animation preset (geometric shapes + text only)',
            },
            text: { type: 'string', description: 'Text shown (typing/marquee/spinner/progress/pulse presets)' },
            width: { type: 'integer', description: 'Canvas width px (64-800, default 320)' },
            height: { type: 'integer', description: 'Canvas height px (64-800, default 240)' },
            fps: { type: 'integer', description: 'Frames per second (2-30, default 12)' },
            duration_ms: { type: 'integer', description: 'Total duration in ms (200-15000, default 1600)' },
            loop: { type: 'integer', description: 'Loop count (0 = infinite, default 0)' },
            colors: {
              type: 'object',
              properties: {
                background: { type: 'string', description: 'Hex color, e.g. #0f1220' },
                primary: { type: 'string' },
                secondary: { type: 'string' },
                text: { type: 'string' },
              },
            },
            options: {
              type: 'object',
              description: 'Preset params: bounces/count/cycles/amplitude/from (see preset docs)',
              properties: {
                bounces: { type: 'number' },
                count: { type: 'number' },
                cycles: { type: 'number' },
                amplitude: { type: 'number' },
                from: { type: 'number' },
                size: { type: 'number' },
              },
            },
          },
          required: ['preset'],
        },
      },
    },
  },
  gif_assemble: {
    name: 'gif_assemble',
    spec: {
      type: 'function',
      function: {
        name: 'gif_assemble',
        description:
          'Assemble multiple images into one animated GIF (each image becomes a frame, normalized to the first image size). THIS IS THE WAY to create an animated GIF of any custom subject (a cat, a logo, a character): first generate 4-8 frames with image_generate (same scene, small progressive changes in pose / position / expression), then pass the frame URLs here. Never fetch GIFs from the web when the user asks you to MAKE one — the user wants your own creation.',
        parameters: {
          type: 'object',
          properties: {
            images: {
              type: 'array',
              items: { type: 'string' },
              description: 'Image sources (URL / "latest"), 1-40 frames',
            },
            delay_ms: { type: 'integer', description: 'Per-frame delay (default 200ms)' },
            loop: { type: 'integer', description: 'Loop count (0 = infinite)' },
          },
          required: ['images'],
        },
      },
    },
  },
  gif_extract_frames: {
    name: 'gif_extract_frames',
    spec: {
      type: 'function',
      function: {
        name: 'gif_extract_frames',
        description:
          'Decode an animated GIF and extract its frames as PNG images (real GIF89a LZW decoding). Frames are shown in the chat with their delays. Source: "latest", a data URL, a workspace .gif path, or http(s).',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'GIF source (default "latest")' },
            max_frames: { type: 'integer', description: 'Frames to extract (1-12, default 6, evenly spaced)' },
          },
          required: [],
        },
      },
    },
  },
  gif_edit: {
    name: 'gif_edit',
    spec: {
      type: 'function',
      function: {
        name: 'gif_edit',
        description:
          'Transform an animated GIF: resize, reverse, speed change, trim a frame range, set loop count. Real decode → transform → re-encode.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'GIF source (default "latest")' },
            resize: {
              type: 'object',
              properties: {
                width: { type: 'integer' },
                height: { type: 'integer' },
              },
            },
            speed: { type: 'number', description: 'Speed multiplier (2 = twice as fast)' },
            reverse: { type: 'boolean', description: 'Play backwards' },
            trim: {
              type: 'object',
              properties: {
                from: { type: 'integer', description: 'First frame index (inclusive)' },
                to: { type: 'integer', description: 'Last frame index (inclusive)' },
              },
            },
            loop: { type: 'integer', description: 'Loop count (0 = infinite)' },
          },
          required: [],
        },
      },
    },
  },
  gif_optimize: {
    name: 'gif_optimize',
    spec: {
      type: 'function',
      function: {
        name: 'gif_optimize',
        description:
          'Reduce a GIF file size with real re-encoding: palette reduction (max_colors), downscale (scale 0-1), frame-rate reduction (fps). Reports before/after sizes.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'GIF source (default "latest")' },
            max_colors: { type: 'integer', description: 'Palette size cap (2-256, default 128)' },
            scale: { type: 'number', description: 'Scale factor 0-1 (e.g. 0.5 = half size)' },
            fps: { type: 'integer', description: 'Drop frames to cap the frame rate' },
          },
          required: [],
        },
      },
    },
  },
  gif_preview: {
    name: 'gif_preview',
    spec: {
      type: 'function',
      function: {
        name: 'gif_preview',
        description:
          'Show an animated GIF in the chat (inline preview). Use after generating/editing to display it, or to preview a workspace .gif file.',
        parameters: {
          type: 'object',
          properties: { source: { type: 'string', description: 'GIF source (default "latest")' } },
          required: [],
        },
      },
    },
  },
  gif_export: {
    name: 'gif_export',
    spec: {
      type: 'function',
      function: {
        name: 'gif_export',
        description: 'Save a GIF into the workspace as a real .gif binary file and show it for download.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'GIF source (default "latest")' },
            path: { type: 'string', description: 'Destination file name (default auto)' },
          },
          required: [],
        },
      },
    },
  },
}
