import { ApiError, request } from './client.js'
import { getActiveProvider, getProviderContext } from '../providers/store.js'
import { classifyModelModality } from '../providers/modelModality.js'
import { OPENAI_VOICES, type TtsVoice } from './voices.js'
import type { Provider } from '../providers/types.js'

export { DEEPSEEK_VOICES, OPENAI_VOICES } from './voices.js'
export type { TtsVoice } from './voices.js'

export const TTS_SAMPLE_RATE = 24000

export const FALLBACK_ASR_MODEL = 'whisper-1'
export const FALLBACK_TTS_MODEL = 'tts-1'

export type AudioModels = { asr: string | null; tts: string | null; voiceDesign: string | null }

const ASR_NAME = /(whisper|asr|transcri|speech[-_]?to[-_]?text)/i
const TTS_NAME = /(^|[^a-z])(tts|text[-_]?to[-_]?speech)([^a-z]|$)|gpt-.*-tts/i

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

export const getSpeechStatus = () => {
  const provider = getActiveProvider()
  const context = getProviderContext(provider)
  const models = detectAudioModels(provider)
  return {
    providerName: context.name,
    kind: context.kind,
    asrModel: models.asr,
    ttsModel: models.tts,
    voiceDesignModel: models.voiceDesign,
    hasKey: context.apiKey.length > 0,
  }
}

export const resolveVoice = (voice: TtsVoice): TtsVoice =>
  OPENAI_VOICES.includes(voice) ? voice : 'alloy'

export const transcribe = async (audio: Blob, signal?: AbortSignal, language?: string): Promise<string> => {
  const context = getProviderContext()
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

export const synthesize = async (
  text: string,
  voice: TtsVoice,
  signal: AbortSignal
): Promise<ReadableStream<Uint8Array>> => {
  const context = getProviderContext()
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
