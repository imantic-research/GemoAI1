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

export type BrowserDictation = {
  stop: () => void
  cancel: () => void
}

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
