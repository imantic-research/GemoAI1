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

export const useVoiceInput = (onText: (text: string) => void) => {
  const [status, setStatus] = useState<VoiceInputStatus>('idle')
  const [seconds, setSeconds] = useState(0)
  const [interim, setInterim] = useState('')
  const recordingRef = useRef<Recording | null>(null)
  const browserRef = useRef<BrowserDictation | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const operationRef = useRef(0)
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  const providerHasAsr = useCallback((): boolean => {
    return detectAudioModels(getActiveProvider()).asr !== null
  }, [])

  const recognitionLang = useCallback((): string => {
    // الجولة 10 — الإعداد الصريح يسبق كل شيء («ضيف ميزه تبع voice input يكون
    // عربي او انجليزي»): تثبيت المستخدم للغة يغلب الاكتشاف التلقائي.
    const fixed = useSettings.getState().voiceInputLang
    if (fixed === 'ar') {
      return 'ar-SA'
    }
    if (fixed === 'en') {
      return 'en-US'
    }
    const system = typeof navigator !== 'undefined' ? navigator.language : ''
    const systemLower = system.toLowerCase()
    // v0.6.1 second pass（«تبع صوت ادعم عربيه في إدخال و حسن نضامها»）:
    // 系统本身是阿拉伯语 / 库尔德语 → 保留用户真实方言（ar-SA / ar-EG / ckb…）。
    if (systemLower.startsWith('ar') || systemLower.startsWith('ku') || systemLower.startsWith('ckb')) {
      return system
    }
    // 应用语言是阿拉伯语 → 明确请求阿拉伯语识别（默认海湾标准音，浏览器可解析）。
    const locale = useSettings.getState().locale
    if (locale === ('ar' as string)) {
      return 'ar-SA'
    }
    // 库尔德语：识别引擎无原生支持，退到最接近的伊拉克阿拉伯语。
    if (locale === ('ku' as string)) {
      return 'ar-IQ'
    }
    return locale === ('zh-CN' as string) ? 'zh-CN' : 'en-US'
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
      // v0.6.1 second pass：转写也带上识别语言（Whisper 同源 ISO-639-1 码），
      // 阿拉伯语/库尔德语在 API 转写链路上同样被明确提示 —— 不再只对浏览器听写生效。
      const langBase = recognitionLang().split('-')[0]
      const text = await transcribe(audio, controller.signal, langBase)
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
  }, [cancel, recognitionLang])

  const toggle = useCallback(async () => {
    if (!AVAILABLE) {
      return
    }
    if (status === 'recording') {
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
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 500)
    return () => clearInterval(timer)
  }, [status])

  useEffect(() => cancelOperation, [cancelOperation])

  const getAnalyser = useCallback(() => recordingRef.current?.analyser ?? null, [])

  return { status, seconds, interim, getAnalyser, toggle, cancel, available: AVAILABLE }
}
