import { ApiError, request } from './client.js'
import { getActiveProvider, getProviderContext } from '../providers/store.js'
// v1.20.1：结构化模态分类（MiMo 官方家族 + 通用命名）—— 语音选择器的判定真源
import { classifyModelModality } from '../providers/modelModality.js'
import { OPENAI_VOICES, type TtsVoice } from './voices.js'
import type { Provider } from '../providers/types.js'

export { DEEPSEEK_VOICES, OPENAI_VOICES } from './voices.js'
export type { TtsVoice } from './voices.js'

/**
 * 语音接口（跟随当前激活的服务商，使用同一个 API Key）：
 * - DeepSeek 专有接口：POST /v1/tools/asr（multipart WAV）、POST /v1/tools/tts（PCM 流）；
 * - OpenAI 兼容服务商：POST /audio/transcriptions、POST /audio/speech（pcm 24kHz 流），
 *   模型从 /models 列表里自动发现（whisper / tts 类），没有发现时回退 whisper-1 / tts-1；
 * - 鉴权都用 Authorization: Bearer，令牌即当前服务商的 Key，无需额外配置。
 */
export const TTS_SAMPLE_RATE = 24000

/** 服务商未列出音频模型时的回退（不支持的服务端会返回 4xx，按原样提示） */
export const FALLBACK_ASR_MODEL = 'whisper-1'
export const FALLBACK_TTS_MODEL = 'tts-1'

// ---------- 音频模型自动发现（同一 API Key 的 /models 列表） ----------

export type AudioModels = { asr: string | null; tts: string | null; /** v1.20.1：voice-design 家族模型（如 mimo-v2.5-tts-voicedesign）—— 有则如实上报 */ voiceDesign: string | null }

const ASR_NAME = /(whisper|asr|transcri|speech[-_]?to[-_]?text)/i
const TTS_NAME = /(^|[^a-z])(tts|text[-_]?to[-_]?speech)([^a-z]|$)|gpt-.*-tts/i

/** 从模型列表识别 ASR / TTS 模型：先按名称（whisper / tts 等），再按音频模态回退 */
export const detectAudioModels = (provider: Provider | null): AudioModels => {
  if (!provider) {
    return { asr: null, tts: null, voiceDesign: null }
  }
  let asr: string | null = null
  let tts: string | null = null
  let voiceDesign: string | null = null
  for (const model of provider.models) {
    if (!asr && ASR_NAME.test(model.id)) {
      asr = model.id
    }
    if (!tts && TTS_NAME.test(model.id)) {
      tts = model.id
    }
  }
  // v1.20.1（用户规格 3 · 语音选择器）：结构化模态分类接管识别 ——
  // MiMo 官方家族表（mimo-v2.5-tts-voicedesign → voice_design，voiceclone →
  // voice_cloning，mimo-v2.5-asr → speech-recognition）与通用命名规则统一判定。
  // 语音合成选择器如实支持 voice-design / voice-cloning 能力标注；
  // 绝不把图像/文本模型推进语音选择器（跨模态禁令同一铁律）。
  for (const model of provider.models) {
    const profile = classifyModelModality(model)
    if (!tts && profile.outputs.includes('speech-synthesis')) {
      tts = model.id
    }
    if (!asr && profile.outputs.includes('speech-recognition')) {
      asr = model.id
    }
    if (!voiceDesign && profile.outputs.includes('voice-design')) {
      voiceDesign = model.id
    }
    // 防御式读取：本地存的旧模型记录可能缺 modalities 字段
    if (!asr && model.inputModalities?.includes('audio')) {
      asr = model.id
    }
    if (!tts && model.outputModalities?.includes('audio')) {
      tts = model.id
    }
    if (asr && tts && voiceDesign) {
      break
    }
  }
  return { asr, tts, voiceDesign }
}

/** 当前服务商的语音能力快照（设置页展示：模型名 + 是否同一 Key 直连） */
export const getSpeechStatus = () => {
  const provider = getActiveProvider()
  const context = getProviderContext(provider)
  const models = detectAudioModels(provider)
  return {
    providerName: context.name,
    kind: context.kind,
    asrModel: models.asr,
    ttsModel: models.tts,
    /** v1.20.1：voice-design 能力如实上报（有该家族模型时 UI 展示） */
    voiceDesignModel: models.voiceDesign,
    hasKey: context.apiKey.length > 0,
  }
}

/** 按服务商类型把已保存的音色换成该接口可用的音色 */
export const resolveVoice = (voice: TtsVoice): TtsVoice =>
  OPENAI_VOICES.includes(voice) ? voice : 'alloy'

// ---------- 语音识别（ASR） ----------

/** 语音识别：audio 为 WAV（单声道 16-bit PCM），时长不超过 120 秒、大小不超过 8 MiB。
 *  v1.48.0：可选 language 提示（'ar' / 'en' / 'zh'）—— 录音面板的语言徽章随行，
 *  阿拉伯语等非英语语音的转写精度根修；auto（undefined）= 服务端自检。 */
export const transcribe = async (audio: Blob, signal?: AbortSignal, language?: string): Promise<string> => {
  const context = getProviderContext()
  // OpenAI 兼容：/audio/transcriptions，模型自动发现
  const models = detectAudioModels(getActiveProvider())
  const form = new FormData()
  form.append('file', audio, 'recording.wav')
  form.append('model', models.asr ?? FALLBACK_ASR_MODEL)
  if (language) {
    form.append('language', language)
  }
  const response = await request(`${context.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${context.apiKey}` },
    body: form,
    signal,
  })
  return readTextResponse(await response.text())
}

const readTextResponse = (raw: string): string => {
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('text' in body) ||
    typeof body.text !== 'string'
  ) {
    throw new ApiError('protocol', raw)
  }
  return body.text
}

// ---------- 语音合成（TTS，裸 PCM 流） ----------

/** 语音合成：返回裸 PCM 字节流（24kHz s16le 单声道）；服务端默认过滤代码块等标记 */
export const synthesize = async (
  text: string,
  voice: TtsVoice,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const context = getProviderContext()
  // OpenAI 兼容：/audio/speech（response_format: pcm 与播放器约定一致）
  const models = detectAudioModels(getActiveProvider())
  const response = await request(`${context.baseUrl}/audio/speech`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${context.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: models.tts ?? FALLBACK_TTS_MODEL,
      input: text,
      voice: resolveVoice(voice),
      response_format: 'pcm',
    }),
    signal,
  })
  if (!response.body) {
    throw new ApiError('protocol', await response.text())
  }
  return response.body
}
