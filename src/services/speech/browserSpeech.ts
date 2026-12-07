/**
 * v1.0.4 浏览器原生语音（专业兜底层）：
 * - 听写（SpeechRecognition）：当前服务商没有 ASR 端点时（官方发现服务即如此，
 *   /audio/transcriptions 返回 404），回退到浏览器内置识别 —— Chrome/Edge/Safari
 *   均带高质量在线识别（支持阿拉伯语），实时出中间结果；
 * - 朗读（speechSynthesis）：服务商 TTS 端点不存在（404/405）时回退系统音色，
 *   长文按句切分逐段排队 —— 不会一口气吞掉整段长回复；
 * - 全部能力探测式启用：不支持就如实告诉上层「不可用」，绝不假装成功。
 */

type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string; confidence: number }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error?: string }) => void) | null
  onend: (() => void) | null
}

type RecognitionCtor = new () => SpeechRecognitionLike

const getRecognitionCtor = (): RecognitionCtor | null => {
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor
    webkitSpeechRecognition?: RecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const isBrowserDictationAvailable = (): boolean => getRecognitionCtor() !== null

/**
 * v1.49.0（用户命令 «ليش وحده يتسكر؟ صلح و خلي المستخدم هو اللي يسكره»）:
 * 听写改为 continuous + 断线自动重启 —— 识别引擎自己停（静音超时 / 服务轮换）
 * 时静默重开，面板绝不自关；只有用户按 ×（取消）或 ✓（确认转写）才收尾。
 * no-speech / aborted 静默重启；not-allowed / network 才算真错误。
 */
export type BrowserDictation = {
  /** 手动停止并等待最终结果（onFinal 触发后 onEnd 必到） */
  stop: () => void
  /** 立即放弃 */
  cancel: () => void
}

/** 开始浏览器听写：中间结果走 onInterim（实时预览），最终文本走 onFinal */
export const startBrowserDictation = (handlers: {
  lang: string
  onInterim?: (text: string) => void
  onFinal: (text: string) => void
  onEnd: () => void
  onError: (detail: string) => void
}): BrowserDictation | null => {
  const Ctor = getRecognitionCtor()
  if (!Ctor) {
    return null
  }
  const recognition = new Ctor()
  recognition.lang = handlers.lang
  recognition.continuous = true
  recognition.interimResults = true
  recognition.maxAlternatives = 1
  let finalText = ''
  let interimText = ''
  let ended = false
  let manualStop = false
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  const finish = () => {
    if (ended) {
      return
    }
    ended = true
    if (restartTimer) {
      clearTimeout(restartTimer)
      restartTimer = null
    }
    try {
      recognition.onresult = null
      recognition.onerror = null
      recognition.onend = null
    } catch {
    }
    handlers.onEnd()
    const text = `${finalText}${interimText}`.replace(/\s+/g, ' ').trim()
    if (text) {
      handlers.onFinal(text)
    }
  }
  /** 引擎自停（静音超时 / 内部轮换）→ 静默重开 —— 用户没有收手就不算结束 */
  const scheduleRestart = () => {
    if (ended || manualStop || restartTimer) {
      return
    }
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (ended || manualStop) {
        return
      }
      try {
        recognition.start()
      } catch {
      }
    }, 140)
  }
  recognition.onresult = (event) => {
    interimText = ''
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i]
      if (!result) {
        continue
      }
      const first = result[0]
      const transcript = first?.transcript ?? ''
      if (result.isFinal) {
        finalText += transcript
      } else {
        interimText += transcript
      }
    }
    handlers.onInterim?.(interimText.replace(/^\s+/, ''))
  }
  recognition.onerror = (event) => {
    const detail = event?.error ?? 'unknown'
    if (detail === 'no-speech' || detail === 'aborted') {
      return
    }
    manualStop = true
    handlers.onError(detail)
    finish()
  }
  recognition.onend = () => {
    if (manualStop) {
      finish()
      return
    }
    scheduleRestart()
  }
  try {
    recognition.start()
  } catch {
    return null
  }
  return {
    stop: () => {
      manualStop = true
      try {
        recognition.stop()
      } catch {
        finish()
      }
    },
    cancel: () => {
      manualStop = true
      try {
        recognition.abort()
      } catch {
        // ignore
      }
      finish()
    },
  }
}


export const isBrowserTtsAvailable = (): boolean =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

/** 挑一个贴近目标语言的系统音色（优先本地，其次任意匹配前缀） */
const pickVoice = (lang: string): SpeechSynthesisVoice | null => {
  const voices = window.speechSynthesis.getVoices()
  if (voices.length === 0) {
    return null
  }
  const base = lang.split('-')[0]?.toLowerCase() ?? lang.toLowerCase()
  const exact = voices.find((voice) => voice.lang.toLowerCase() === lang.toLowerCase())
  if (exact) {
    return exact
  }
  const prefix = voices.find((voice) => voice.lang.toLowerCase().startsWith(`${base}-`) || voice.lang.toLowerCase() === base)
  if (prefix) {
    return prefix
  }
  return voices.find((voice) => voice.lang.toLowerCase().startsWith(base)) ?? null
}

/** 把长文切成朗读友好的句子段（≤ 220 字符，句末标点优先断开） */
export const splitForSpeaking = (text: string, maxChars = 220): string[] => {
  const chunks: string[] = []
  let rest = text.trim()
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars)
    let cut = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('。'),
      window.lastIndexOf('؟ '),
      window.lastIndexOf('? '),
      window.lastIndexOf('! ')
    )
    if (cut < maxChars * 0.4) {
      cut = Math.max(window.lastIndexOf('، '), window.lastIndexOf(', '), window.lastIndexOf('; '))
    }
    if (cut < maxChars * 0.4) {
      cut = window.lastIndexOf(' ')
    }
    if (cut <= 0) {
      cut = maxChars
    }
    const piece = rest.slice(0, cut + 1).trim()
    if (piece) {
      chunks.push(piece)
    }
    rest = rest.slice(cut + 1).trim()
  }
  if (rest) {
    chunks.push(rest)
  }
  return chunks.filter(Boolean)
}

export type BrowserSpeech = {
  stop: () => void
}

/** 用系统音色朗读整段文本（内部按句排队）；stop 立即静音 */
export const speakWithBrowserVoice = (text: string, lang: string, onDone?: (completed: boolean) => void): BrowserSpeech | null => {
  if (!isBrowserTtsAvailable()) {
    return null
  }
  const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1').replace(/[*_#>|]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) {
    let emptyDone = false
    queueMicrotask(() => {
      if (!emptyDone) {
        emptyDone = true
        onDone?.(true)
      }
    })
    return {
      stop: () => {
        if (emptyDone) {
          return
        }
        emptyDone = true
        onDone?.(false)
      },
    }
  }
  const synth = window.speechSynthesis
  synth.cancel()
  const chunks = splitForSpeaking(clean)
  let stopped = false
  let index = 0
  const speakNext = () => {
    if (stopped) {
      return
    }
    if (index >= chunks.length) {
      onDone?.(true)
      return
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index])
    index += 1
    const voice = pickVoice(lang)
    if (voice) {
      utterance.voice = voice
      utterance.lang = voice.lang
    } else {
      utterance.lang = lang
    }
    utterance.rate = 1
    utterance.onend = () => speakNext()
    utterance.onerror = () => speakNext()
    synth.speak(utterance)
  }
  speakNext()
  return {
    stop: () => {
      if (stopped) {
        return
      }
      stopped = true
      try {
        synth.cancel()
      } catch {
        // ignore
      }
      onDone?.(false)
    },
  }
}
