import type { DiscoveredModel, ProviderContext } from './types.js'
import { offReasoningWire } from '../reasoning/planner.js'

const PROBE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAA5ElEQVR42u2ZSQ7EIAwEQ4v/f5m5z6Jh8QKifE3S3QWOROLSWntOLj2HFwAAAAAAAAAAkFnVRbWUn5esj141KPfnPUYkNS7610eWMWpCdFMMZaa30FF++jU1bZF+QVO7pJ9V1kbpp/S1V/' +
  'pxl6vOQjHLP+h1zw5ELv+II98DZwDE90+3Ly0EAAAAAADA/8oaBHb40kLHAMR3UZ/jVS0UuQndXre9xDGbMOIiV3Xv9LMt5McwrqwwJydNBfuZqynF1VCn2nhP/7bIn5FNY+w1pXzLdOqcOOPQwfcAAAAAAAAAAGTWC9bYPYtb35C4AAAAAElFTkSuQmCC'

const PROBE_TEXT = 'Describe this image in 3 words.'

export type VisionProbeVerdict = 'supported' | 'unsupported' | 'inconclusive'

const IMAGE_REJECTION_PATTERNS: RegExp[] = [
  /does\s*not\s*support\s*(image|vision|multimodal)/i,
  /(image|vision|multimodal)\s*(input|content|modality)?\s*(is\s*)?not\s*support/i,
  /unsupported?\s*(image|vision|multimodal|content[_\s]?type)/i,
  /(image|vision)\s*(input\s*)?not\s*allowed/i,
  /no\s*(image|vision|multimodal)\s*(support|capability|input)/i,
  /image_url/i,
  /content[_\s]?type.*image/i,
  /不支持(图片|图像|视觉|多模态)/,
  /(图片|图像|视觉|多模态)输入?不支持/,
]

export const classifyVisionProbeOutcome = (
  httpStatus: number | null,
  bodyText: string
): VisionProbeVerdict => {
  if (httpStatus !== null && httpStatus >= 200 && httpStatus < 300) {
    return 'supported'
  }
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    if (IMAGE_REJECTION_PATTERNS.some((pattern) => pattern.test(bodyText))) {
      return 'unsupported'
    }
    return 'inconclusive'
  }
  return 'inconclusive'
}

type VisionProbeReceipt = { verdict: VisionProbeVerdict; ts: number }

const STORE_KEY = 'gemo.visionProbe.v1'
const SUPPORTED_TTL_MS = 7 * 24 * 60 * 60 * 1000
const UNSUPPORTED_TTL_MS = 24 * 60 * 60 * 1000

const memoryStore = new Map<string, VisionProbeReceipt>()

const readStore = (): Record<string, VisionProbeReceipt> => {
  try {
    if (typeof localStorage === 'undefined') {
      return Object.fromEntries(memoryStore)
    }
    const raw = localStorage.getItem(STORE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, VisionProbeReceipt>) : {}
  } catch {
    return Object.fromEntries(memoryStore)
  }
}

const writeStore = (store: Record<string, VisionProbeReceipt>): void => {
  try {
    if (typeof localStorage === 'undefined') {
      memoryStore.clear()
      for (const [key, value] of Object.entries(store)) {
        memoryStore.set(key, value)
      }
      return
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(store))
  } catch {
  }
}

export const cachedVisionVerdict = (providerId: string, modelId: string): VisionProbeVerdict | null => {
  const receipt = readStore()[`${providerId}::${modelId}`]
  if (!receipt) {
    return null
  }
  const ttl = receipt.verdict === 'supported' ? SUPPORTED_TTL_MS : UNSUPPORTED_TTL_MS
  if (Date.now() - receipt.ts > ttl) {
    return null
  }
  return receipt.verdict
}

const recordVisionVerdict = (providerId: string, modelId: string, verdict: VisionProbeVerdict): void => {
  if (verdict === 'inconclusive') {
    return
  }
  const store = readStore()
  store[`${providerId}::${modelId}`] = { verdict, ts: Date.now() }
  writeStore(store)
}

const inFlight = new Map<string, Promise<VisionProbeVerdict>>()

const runVisionProbe = async (provider: ProviderContext, modelId: string): Promise<VisionProbeVerdict> => {
  const base = provider.baseUrl.replace(/\/+$/, '')
  // Hidden probe: never reason silently. Honor the model's real off switch.
  const reasoning = offReasoningWire(provider, modelId)
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: modelId,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PROBE_TEXT },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${PROBE_PNG_BASE64}` } },
            ],
          },
        ],
        max_tokens: 24,
        stream: false,
        ...reasoning,
      }),
    })
    const bodyText = await response.text().catch(() => '')
    const verdict = classifyVisionProbeOutcome(response.status, bodyText)
    recordVisionVerdict(provider.id, modelId, verdict)
    return verdict
  } catch {
    return 'inconclusive'
  }
}

export const probeModelVision = async (
  provider: ProviderContext,
  modelId: string
): Promise<VisionProbeVerdict> => {
  const cached = cachedVisionVerdict(provider.id, modelId)
  if (cached) {
    return cached
  }
  const key = `${provider.id}::${modelId}`
  const existing = inFlight.get(key)
  if (existing) {
    return existing
  }
  const probe = runVisionProbe(provider, modelId).finally(() => inFlight.delete(key))
  inFlight.set(key, probe)
  return probe
}

export const resetVisionProbeStore = (): void => {
  memoryStore.clear()
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORE_KEY)
    }
  } catch {
    /* noop */
  }
}

export const VISION_PROBE_IMAGE = PROBE_PNG_BASE64

export const metadataHasImageInput = (model: DiscoveredModel | null | undefined): boolean =>
  Array.isArray(model?.inputModalities) && model!.inputModalities!.includes('image')
