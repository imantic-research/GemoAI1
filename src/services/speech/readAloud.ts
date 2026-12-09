import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { synthesize, TTS_SAMPLE_RATE } from '../api/speech.js'
import { useSettings } from '../settings.js'
import {
  isBrowserTtsAvailable,
  detectSpeechLang,
  speakWithBrowserVoice,
  splitForSpeaking,
  cleanForSpeaking,
} from './browserSpeech.js'

export type ReadAloudStatus = 'idle' | 'loading' | 'playing'

type ReadAloudState = {
  messageId: string | null
  status: ReadAloudStatus
}

export const useReadAloud = create<ReadAloudState>(() => ({ messageId: null, status: 'idle' }))

const START_DELAY = 0.1

let current: { controller: AbortController; context: AudioContext } | null = null
let browserSpeech: { stop: () => void } | null = null

const finish = (controller: AbortController) => {
  if (current?.controller !== controller) {
    return
  }
  const speech = browserSpeech
  browserSpeech = null
  const { context } = current
  current = null
  useReadAloud.setState({ messageId: null, status: 'idle' })
  speech?.stop()
  void context.close().catch(() => {})
}

export const stopReadAloud = () => {
  if (current) {
    const { controller } = current
    browserSpeech?.stop()
    browserSpeech = null
    controller.abort()
    finish(controller)
  }
}

export const maybeAutoReadAloud = (messageId: string, text: string) => {
  if (!useSettings.getState().autoReadAloud || !text.trim()) {
    return
  }
  toggleReadAloud(messageId, text, () => {})
}

const toFloat32 = (bytes: Uint8Array) => {
  const samples = new Float32Array(bytes.length >> 1)
  const view = new DataView(bytes.buffer, bytes.byteOffset, samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000
  }
  return samples
}

export const describeReadAloudError = (error: unknown): TranslationMessage | string => {
  if (error instanceof ApiError && error.kind === 'protocol') {
    return error.message
  }
  if (error instanceof ApiError && error.status === 400) {
    return { key: 'ttsUnavailable' }
  }
  if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
    return { key: 'ttsNoEndpoint' }
  }
  switch (classifyApiError(error)) {
    case 'unauthorized':
      return { key: 'apiKeyInvalidRetry' }
    case 'insufficientBalance':
      return { key: 'insufficientBalance' }
    case 'rateLimited':
      return { key: 'rateLimited' }
    default:
      return { key: 'ttsFailed' }
  }
}

export const toggleReadAloud = (
  messageId: string,
  text: string,
  onError: (error: unknown) => void
) => {
  const reading = useReadAloud.getState().messageId
  stopReadAloud()
  if (reading === messageId) {
    return
  }
  const controller = new AbortController()
  const context = new AudioContext({ sampleRate: TTS_SAMPLE_RATE })
  void context.resume().catch(() => {})
  current = { controller, context }
  useReadAloud.setState({ messageId, status: 'loading' })
  const { ttsVoice } = useSettings.getState()

  void (async () => {
    let nextTime = 0
    const last = { source: null as AudioBufferSourceNode | null }
    let rest = new Uint8Array(0)
    const appendPcm = (value: Uint8Array) => {
      const bytes = new Uint8Array(rest.length + value.length)
      bytes.set(rest)
      bytes.set(value, rest.length)
      const samples = toFloat32(bytes)
      rest = bytes.slice(samples.length * 2)
      if (samples.length === 0) {
        return
      }
      const buffer = context.createBuffer(1, samples.length, TTS_SAMPLE_RATE)
      buffer.copyToChannel(samples, 0)
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      nextTime = Math.max(nextTime, context.currentTime + (last.source ? 0 : START_DELAY))
      source.start(nextTime)
      nextTime += buffer.duration
      last.source = source
      if (useReadAloud.getState().status === 'loading') {
        useReadAloud.setState({ status: 'playing' })
      }
    }
    try {
      /* الجولة 14 — «حسن نمط reading sound»: الصوت عبر الـ API كان يقرأ
         الماركداون خاماً (نجوم وهاشات وشرطات جداول). التنظيف الآن في المسارين
         عبر cleanForSpeaking المشتركة — الصوت يقرأ كلاماً لا تخليقاً. */
      const chunks = splitForSpeaking(cleanForSpeaking(text), 1200)
      for (const chunk of chunks) {
        if (controller.signal.aborted) {
          return
        }
        const stream = await synthesize(chunk, ttsVoice, controller.signal)
        const reader = stream.getReader()
        controller.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}))
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            break
          }
          if (controller.signal.aborted) {
            return
          }
          appendPcm(value)
        }
      }
      if (last.source) {
        last.source.onended = () => finish(controller)
      } else {
        finish(controller)
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return
      }
      const noEndpoint =
        (error instanceof ApiError && (error.status === 404 || error.status === 405)) ||
        (error instanceof ApiError && error.kind === 'protocol')
      if (noEndpoint && isBrowserTtsAvailable()) {
        // الجولة 10 — القراءة المتصفحية تتبع لغة النص نفسه لا لغة الواجهة:
        // رد عربي يُقرأ بصوت عربي حتى لو كانت واجهة التطبيق إنجليزية.
        const speech = speakWithBrowserVoice(text, detectSpeechLang(text), (completed) => {
          void completed
          finish(controller)
        })
        if (speech) {
          browserSpeech = speech
          useReadAloud.setState({ status: 'playing' })
          return
        }
      }
      finish(controller)
      onError(error)
    }
  })()
}
