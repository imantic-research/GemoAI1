import type { DiscoveredModel, ProviderContext } from './types.js'

/**
 * Vision Probe（v1.22.2 · 用户规格「图片说模型不支持」根修的第二/第三证据层）：
 *
 * 生产故障（用户实测）：模型明明支持看图（服务端 usage 里 image_tokens > 0），
 * Gemo 却回复「模型不支持图片」。根因：vision 判定只信 /models 的
 * input_modalities —— 而 Xiaomi MiMo Token Plan 端点（token-plan-sgp.*）的
 * /models 对全部 7 个模型都不返回任何模态元数据 → vision=false → 图片根本不发。
 *
 * 证据瀑布（诚实分层，绝不无证据断言）：
 *   1. models-endpoint  ：/models 元数据 input_modalities 含 image（最直接）；
 *   2. official-docs    ：MiMo 官方家族表（mimo pro/flash = vision-input）——
 *                         classifyModelModality 的文档证据，零延迟；
 *   3. live-probe       ：两者都没有时，发一次 64×64 像素探测图（约 16 image
 *                         tokens）—— 服务器真实接受 = supported；明确报「不支持
 *                         图片/视觉」= unsupported；网络/风控/配额等无关错误 =
 *                         inconclusive（不缓存，不冤枉）。
 *
 * 本模块是纯函数 + 显式 IO 两个层：classifyVisionProbeOutcome 可在 Node 测试；
 * probeModelVision 才做真实请求。回执存 localStorage（浏览器），TTL：
 * supported 7 天 / unsupported 24 小时（便宜可重试）/ inconclusive 不缓存。
 */

// ---------- 探测图（64×64 白底红圆 PNG · 285 字节 —— 真实有效图片，构建时生成） ----------

const PROBE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAA5ElEQVR42u2ZSQ7EIAwEQ4v/f5m5z6Jh8QKifE3S3QWOROLSWntOLj2HFwAAAAAAAAAAkFnVRbWUn5esj141KPfnPUYkNS7610eWMWpCdFMMZaa30FF++jU1bZF+QVO7pJ9V1kbpp/S1V/' +
  'pxl6vOQjHLP+h1zw5ELv+II98DZwDE90+3Ly0EAAAAAADA/8oaBHb40kLHAMR3UZ/jVS0UuQndXre9xDGbMOIiV3Xv9LMt5McwrqwwJydNBfuZqynF1VCn2nhP/7bIn5FNY+w1pXzLdOqcOOPQwfcAAAAAAAAAAGTWC9bYPYtb35C4AAAAAElFTkSuQmCC'

/** 探测提示词：中英并列 + 限长（即使真的看到图，也只花几个 token） */
const PROBE_TEXT = 'Describe this image in 3 words.'

// ---------- 结果分类（纯函数，Node 可测） ----------

export type VisionProbeVerdict = 'supported' | 'unsupported' | 'inconclusive'

/** 服务商「不接受图片输入」的明确报错特征（多语言：en / zh） */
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

/**
 * 把探测请求的真实结果分类成诚实裁决：
 * - 2xx                  → supported（服务器真的收下了图，usage.image_tokens 可证）；
 * - 4xx 且报错像图片拒绝  → unsupported（有明确反证）；
 * - 其余（401/402/429/超时/风控墙/5xx/网络）→ inconclusive（与视觉无关，
 *   绝不把无关失败当成「不支持图片」的证据 —— 诚实红线）。
 */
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

// ---------- 回执存储（浏览器 localStorage；Node/SSR 安全降级为内存） ----------

type VisionProbeReceipt = { verdict: VisionProbeVerdict; ts: number }

const STORE_KEY = 'gemo.visionProbe.v1'
const SUPPORTED_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 正证据 7 天
const UNSUPPORTED_TTL_MS = 24 * 60 * 60 * 1000 // 反证据便宜（探测只花 ~16 tokens），24h 后重试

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
    /* 隐私模式 / 配额满：探测回执是加速器不是真理 —— 丢掉也正确 */
  }
}

/** 已缓存的未过期裁决（无缓存 / 过期 → null —— 由证据瀑布继续往下走） */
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
    return // 与视觉无关的失败不缓存 —— 下次图片请求重试，诚实优先
  }
  const store = readStore()
  store[`${providerId}::${modelId}`] = { verdict, ts: Date.now() }
  writeStore(store)
}

// ---------- 探测执行（真实 IO） ----------

const inFlight = new Map<string, Promise<VisionProbeVerdict>>()

const runVisionProbe = async (provider: ProviderContext, modelId: string): Promise<VisionProbeVerdict> => {
  const base = provider.baseUrl.replace(/\/+$/, '')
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
      }),
    })
    const bodyText = await response.text().catch(() => '')
    const verdict = classifyVisionProbeOutcome(response.status, bodyText)
    recordVisionVerdict(provider.id, modelId, verdict)
    return verdict
  } catch {
    // 网络层失败（fetch throw）：与视觉无关 —— inconclusive，不缓存
    return 'inconclusive'
  }
}

/**
 * 懒探测入口：同一 provider::model 的并发调用共享同一 Promise（探测一次）。
 * 调用时机 = 用户真的带了图片且前两层证据都缺失 —— 平时不花一分钱。
 */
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

/** 测试辅助：清空回执（仅测试套件使用） */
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

/** 探测图片常量（测试可见 —— 断言探测请求真的带图） */
export const VISION_PROBE_IMAGE = PROBE_PNG_BASE64

/** 模型元数据快捷读取（capabilityRegistry / engine 共用） */
export const metadataHasImageInput = (model: DiscoveredModel | null | undefined): boolean =>
  Array.isArray(model?.inputModalities) && model!.inputModalities!.includes('image')
