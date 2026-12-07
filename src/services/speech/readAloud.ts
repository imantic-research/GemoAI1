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
  // v1.1.0 修复：先摘句柄再 stop —— 旧顺序在 stop() 的同步回调（onDone → finish）
  // 里 current/browserSpeech 仍然在位，守卫拦不住重入；配合 browserSpeech.stop
  // 的幂等化，任何路径下 teardown 恰好执行一次（旧顺序还会 double close AudioContext）。
  const speech = browserSpeech
  browserSpeech = null
  const { context } = current
  current = null
  useReadAloud.setState({ messageId: null, status: 'idle' })
  speech?.stop()
  // v1.2.6：close() 对已关闭的上下文会 reject（InvalidStateError）—— 停止路径
  // 可能被重复触发，容纳该迟到拒绝，不再污染 unhandled rejection。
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
  // 400 表示这段正文服务端无法合成，与其余失败区分开
  if (error instanceof ApiError && error.status === 400) {
    return { key: 'ttsUnavailable' }
  }
  // 404 / 405：当前服务商没有提供音频接口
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
  // 自动朗读（非手势上下文）时唤醒音频会话；被策略阻止时静默失败
  void context.resume().catch(() => {})
  current = { controller, context }
  useReadAloud.setState({ messageId, status: 'loading' })
  // 音色在开始朗读时读取，设置中切换后下一次朗读生效
  const { ttsVoice } = useSettings.getState()

  void (async () => {
    let nextTime = 0
    // 持有者对象：闭包内赋值后外层仍能正确收窄（TS 对跨闭包 let 的窄化缺陷）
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
      // 网络慢于播放时从当前时间续上，不补播过去的时间
      nextTime = Math.max(nextTime, context.currentTime + (last.source ? 0 : START_DELAY))
      source.start(nextTime)
      nextTime += buffer.duration
      last.source = source
      if (useReadAloud.getState().status === 'loading') {
        useReadAloud.setState({ status: 'playing' })
      }
    }
    try {
      // v1.0.4 按句分块（≤1200 字符）：服务商输入长度限制不再吞掉长回复，
      // 段间无缝排队播放；每段独立请求，任一段失败按整体失败处理（进入回退）。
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
      // v1.0.4 服务商 TTS 不可用（端点 404/405/协议不符）→ 浏览器系统音色兜底：
      // 依然不可用才如实报错。朗读状态沿用同一 store（同一回复仍可一键停）。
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
