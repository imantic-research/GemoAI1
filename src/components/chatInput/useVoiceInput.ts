import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslationMessage } from '../../i18n/index.js'
import { transcribe, detectAudioModels } from '../../services/api/speech.js'
import { getActiveProvider } from '../../services/providers/store.js'
import { useSettings } from '../../services/settings.js'
import { startRecording, type Recording } from '../../services/speech/recorder.js'
import {
  isBrowserDictationAvailable,
  startBrowserDictation,
  type BrowserDictation,
} from '../../services/speech/browserSpeech.js'
import { showToast } from '../base/toastState.js'

export type VoiceInputStatus = 'idle' | 'recording' | 'transcribing'

/**
 * v1.49.0（用户命令 «زيله تبع أختار لغه — Auto خليه من نضام يتعرف»）：
 * 语言选择徽章整行移除 —— 识别语言恒走系统自动：浏览器 SpeechRecognition
 * 跟随系统/界面语言（系统是阿拉伯语就跟随系统），Whisper /audio/transcriptions
 * 不传 language 提示由服务端自动检测。用户唯一要做的就是说话。
 */

const AVAILABLE = typeof window === 'undefined' || window.isSecureContext

const describeRecordingError = (error: unknown): TranslationMessage => {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return { key: 'voiceInputPermissionDenied' }
    }
    if (error.name === 'NotFoundError') {
      return { key: 'voiceInputNoDevice' }
    }
  }
  return { key: 'voiceInputFailed' }
}

/**
 * 语音输入（oneshot）：点击开始录音，再次点击结束并转写，结果交给 onText 填入输入框。
 * 转写中再次点击取消。录满 600 秒兜底结束（用户命令 «خلي المستخدم هو اللي يسكره» —
 * 120 秒的自作主张自动结束已移除，正常使用中只有用户能关）。
 *
 * v1.0.4 双引擎策略（高精度 + 专业兜底）：
 * 1. 服务商有 ASR（/audio/transcriptions 或 DeepSeek 专有端点）→ 录 WAV（16kHz 单声道
 *    + 静音裁剪/归一化 DSP）→ 服务端转写 —— 精度优先；
 * 2. 服务商没有 ASR 端点（官方发现服务即如此）→ 浏览器原生 SpeechRecognition
 *    （Chrome/Edge/Safari 内置在线识别，支持阿拉伯语，实时中间结果，v1.49 起持续收音
 *    + 断线自动重启 —— 面板绝不自关）；
 * 3. 两者都不可用 → 如实提示，绝不假装。
 */
export const useVoiceInput = (onText: (text: string) => void) => {
  const [status, setStatus] = useState<VoiceInputStatus>('idle')
  /** 本次录音已录秒数，只在录音中递增 */
  const [seconds, setSeconds] = useState(0)
  /** v1.49.0：浏览器听写的实时中间文本（录音面板即时预览；WAV 模式恒为空） */
  const [interim, setInterim] = useState('')
  const recordingRef = useRef<Recording | null>(null)
  const browserRef = useRef<BrowserDictation | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const operationRef = useRef(0)
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  /** 服务商是否具备真实 ASR 能力（DeepSeek 专有端点恒有；OpenAI 兼容按模型发现） */
  const providerHasAsr = useCallback((): boolean => {
    return detectAudioModels(getActiveProvider()).asr !== null
  }, [])

  /** 识别语言：恒定系统自动 —— 系统是阿拉伯语就跟随系统语言，
   *  否则用界面语言（阿拉伯语用户群的根修语义，无需手动选择） */
  const recognitionLang = useCallback((): string => {
    const system = typeof navigator !== 'undefined' ? navigator.language : ''
    if (system.toLowerCase().startsWith('ar')) {
      return system
    }
    const locale = useSettings.getState().locale
    return locale === 'zh-CN' ? 'zh-CN' : 'en-US'
  }, [])

  const cancelOperation = useCallback(() => {
    operationRef.current++
    recordingRef.current?.cancel()
    recordingRef.current = null
    browserRef.current?.cancel()
    browserRef.current = null
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])

  const cancel = useCallback(() => {
    cancelOperation()
    setInterim('')
    setStatus('idle')
  }, [cancelOperation])

  const finish = useCallback(async () => {
    const recording = recordingRef.current
    if (!recording) {
      // 仍在等待麦克风授权时也允许取消；迟到的录音对象会立即释放。
      cancel()
      return
    }
    const operation = operationRef.current
    recordingRef.current = null
    let controller: AbortController | null = null
    try {
      let audio: Blob | null
      try {
        audio = await recording.stop()
      } finally {
        recording.cancel()
      }
      if (operationRef.current !== operation || !audio) {
        return
      }
      controller = new AbortController()
      controllerRef.current = controller
      setStatus('transcribing')
      // v1.49.0：不传 language 提示 —— Whisper 服务端自动检测语言（Auto 语义）。
      const text = await transcribe(audio, controller.signal)
      if (controller.signal.aborted || operationRef.current !== operation) {
        return
      }
      if (text.trim()) {
        onTextRef.current(text.trim())
      } else {
        showToast({ key: 'voiceInputEmpty' })
      }
    } catch {
      if (operationRef.current === operation && !controller?.signal.aborted) {
        showToast({ key: 'voiceInputFailed' })
      }
    } finally {
      if (operationRef.current === operation) {
        controllerRef.current = null
        setStatus('idle')
      }
    }
  }, [cancel])

  const toggle = useCallback(async () => {
    if (!AVAILABLE) {
      return
    }
    if (status === 'recording') {
      // 浏览器识别模式：stop 等最终结果（onEnd 收尾）；录音模式：走原 finish
      if (browserRef.current) {
        browserRef.current.stop()
        return
      }
      await finish()
      return
    }
    if (status === 'transcribing') {
      cancel()
      return
    }
    const operation = ++operationRef.current

    // ---------- v1.0.4 引擎选择：服务商 ASR 优先，浏览器识别兜底 ----------
    if (!providerHasAsr()) {
      if (!isBrowserDictationAvailable()) {
        showToast({ key: 'voiceInputNoEngine' })
        return
      }
      setStatus('recording')
      const dictation = startBrowserDictation({
        lang: recognitionLang(),
        onInterim: (text) => {
          if (operationRef.current === operation) {
            setInterim(text)
          }
        },
        onFinal: (text) => {
          if (operationRef.current === operation) {
            setInterim('')
            onTextRef.current(text)
          }
        },
        onEnd: () => {
          if (operationRef.current === operation) {
            browserRef.current = null
            setStatus('idle')
          }
        },
        onError: () => {
          if (operationRef.current === operation) {
            showToast({ key: 'voiceInputFailed' })
          }
        },
      })
      if (!dictation) {
        setStatus('idle')
        showToast({ key: 'voiceInputFailed' })
        return
      }
      browserRef.current = dictation
      return
    }

    setStatus('recording')
    try {
      const recording = await startRecording(() => {
        if (operationRef.current === operation) {
          showToast({ key: 'voiceInputLimitReached' })
          void finish()
        }
      })
      if (operationRef.current !== operation) {
        recording.cancel()
        return
      }
      recordingRef.current = recording
    } catch (error) {
      if (operationRef.current === operation) {
        setStatus('idle')
        showToast(describeRecordingError(error))
      }
    }
  }, [status, finish, cancel, providerHasAsr, recognitionLang])

  useEffect(() => {
    if (status !== 'recording') {
      return
    }
    const startedAt = Date.now()
    setSeconds(0)
    // 半秒刷新一次，让显示的秒数与实际录音时长保持一致
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 500)
    return () => clearInterval(timer)
  }, [status])

  useEffect(() => cancelOperation, [cancelOperation])

  /** 当前录音的频谱分析节点，未录音时为 null（浏览器识别模式恒为 null） */
  const getAnalyser = useCallback(() => recordingRef.current?.analyser ?? null, [])

  return { status, seconds, interim, getAnalyser, toggle, cancel, available: AVAILABLE }
}
