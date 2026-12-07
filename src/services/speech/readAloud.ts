import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { ApiError } from '../api/client.js'
import { classifyApiError } from '../api/errors.js'
import { synthesize, TTS_SAMPLE_RATE } from '../api/speech.js'
import { useSettings } from '../settings.js'
import { isBrowserTtsAvailable, speakWithBrowserVoice, splitForSpeaking } from './browserSpeech.js'

/**
 * 朗读：同一时间只读一条回复。
 * v1.0.4 双引擎：服务商 TTS（PCM 流式，按句分块 ≤1200 字符逐段合成排队）；
 * 端点不存在（404/405/protocol）时回退浏览器系统音色（speechSynthesis，同样按句排队）。
 * 状态：loading（已请求、未出声）→ playing → 结束回到 idle。
 */
export type ReadAloudStatus = 'idle' | 'loading' | 'playing'

type ReadAloudState = {
  /** 正在朗读的回复 id */
  messageId: string | null
  status: ReadAloudStatus
}

export const useReadAloud = create<ReadAloudState>(() => ({ messageId: null, status: 'idle' }))

/** 首帧前多缓冲一点，减少网络抖动造成的断续 */
const START_DELAY = 0.1

let current: { controller: AbortController; context: AudioContext } | null = null
/** v1.0.4 浏览器音色兜底的句柄（与服务商 PCM 并存同一停入口） */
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

/** 停止当前朗读（发送、停止生成、切换会话等场景调用） */
export const stopReadAloud = () => {
  if (current) {
    const { controller } = current
    browserSpeech?.stop()
    browserSpeech = null
    controller.abort()
    finish(controller)
  }
}

/** 自动朗读（后台常读）：回复成功完成后在后台自动播放语音，失败静默不打断 */
export const maybeAutoReadAloud = (messageId: string, text: string) => {
  if (!useSettings.getState().autoReadAloud || !text.trim()) {
    return
  }
  toggleReadAloud(messageId, text, () => {})
}

/** 16-bit 小端 PCM 转成 Float32；奇数字节留到下一段 */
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

/**
 * 开始朗读一条回复的正文；同一条正在朗读时调用等于停止。
 * 点击朗读必须在点击事件中同步调用（AudioContext 需要用户手势）；
 * 自动朗读在回复完成后调用，会尝试 resume 满足自动播放策略。
 */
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
      const chunks = splitForSpeaking(text, 1200)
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
        const locale = useSettings.getState().locale
        const speech = speakWithBrowserVoice(text, locale, (completed) => {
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
