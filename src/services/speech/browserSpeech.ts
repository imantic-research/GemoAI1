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
  if (typeof window === 'undefined') {
    return null
  }
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor
    webkitSpeechRecognition?: RecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const isSafariOrIOS = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false
  }
  const ua = navigator.userAgent
  if (/iphone|ipad|ipod/i.test(ua)) {
    return true
  }
  return /safari/i.test(ua) && !/chrome|chromium|crios|edg|opr|fxios|firefox/i.test(ua)
}

export const isBrowserDictationAvailable = (): boolean => getRecognitionCtor() !== null

export type BrowserDictation = {
  stop: () => void
  cancel: () => void
}

const NETWORK_RETRY_MAX = 2
const EMPTY_RESTART_MAX = 4

const mergeTranscript = (base: string, addition: string): string => {
  const a = base.trim()
  const b = addition.trim()
  if (!a) return b
  if (!b) return a
  return `${a} ${b}`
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
  let committedFinal = ''
  let sessionFinal = ''
  let interimText = ''
  let ended = false
  let manualStop = false
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  let networkRetries = 0
  let emptyRestarts = 0
  let gotResultInRun = false

  const finish = (emitFinal = true) => {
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
    if (!emitFinal) {
      return
    }
    const mergedSession = mergeTranscript(sessionFinal, interimText)
    const text = mergeTranscript(committedFinal, mergedSession).replace(/\s+/g, ' ').trim()
    if (text) {
      handlers.onFinal(text)
    }
  }
  const scheduleRestart = () => {
    if (ended || manualStop || restartTimer) {
      return
    }
    if (!gotResultInRun) {
      emptyRestarts += 1
      if (emptyRestarts > EMPTY_RESTART_MAX) {
        finish()
        return
      }
    } else {
      emptyRestarts = 0
    }
    if (sessionFinal) {
      committedFinal = mergeTranscript(committedFinal, sessionFinal)
      sessionFinal = ''
    }
    interimText = ''
    gotResultInRun = false
    restartTimer = setTimeout(() => {
      restartTimer = null
      if (ended || manualStop) {
        return
      }
      try {
        recognition.start()
      } catch {
        finish()
      }
    }, 140)
  }
  recognition.onresult = (event) => {
    gotResultInRun = true
    let nextFinal = ''
    let nextInterim = ''
    for (let i = 0; i < event.results.length; i += 1) {
      const result = event.results[i]
      if (!result) {
        continue
      }
      const first = result[0]
      const transcript = first?.transcript ?? ''
      if (result.isFinal) {
        nextFinal += transcript
      } else {
        nextInterim += transcript
      }
    }
    sessionFinal = nextFinal
    interimText = nextInterim
    const livePreview = mergeTranscript(committedFinal, mergeTranscript(sessionFinal, interimText))
    handlers.onInterim?.(livePreview.replace(/^\s+/, ''))
  }
  recognition.onerror = (event) => {
    const detail = event?.error ?? 'unknown'
    /* v2.3 — أخطاء الإملاء الحي مصنّفة: الصمت وإيقاف المستخدم لا يقطعان
       الجلسة؛ «not-allowed» إذن مفقود (نتوقف بصراحة)، و«network»/«service-
       not-allowed» انقطاع مؤقت نُعيد المحاولة قبل الاستسلام. */
    if (detail === 'no-speech' || detail === 'aborted') {
      return
    }
    if (detail === 'network' || detail === 'service-not-allowed') {
      networkRetries += 1
      if (networkRetries <= NETWORK_RETRY_MAX) {
        scheduleRestart()
        return
      }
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
      finish(false)
    },
  }
}

export const isBrowserTtsAvailable = (): boolean =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

/**
 * الجولة 10 — ربط القراءة بلغة المحتوى الفعلي (أمر «اربط تبع reading بي تبع
 * Read-aloud voice و بي دقه»): بدل قراءة النص بلغة واجهة التطبيق، نكتشف لغة
 * النص نفسه من محارفه. وسوم BCP-47 كما توثّق MDN لواجهتي التعرّف والتخليق.
 *
 * v3.6.0 (أمر «تحسينات تكلم»): الكشف القديم كان يعرف العربية والصينية
 * فقط، فاليابانية كانت تُقرأ بصوت صيني (الكانجي مشترك بينهما) والكورية
 * والروسية والتركية وكل اللغات الأخرى تُقرأ بصوت إنجليزي. الآن كل نظام
 * كتابة له لغته، واللغات اللاتينية ذات العلامات المميزة (التركية،
 * البولندية، الفيتنامية) تُكتشف من علاماتها، والباقي إنجليزي كخيار آمن.
 */
export const detectSpeechLang = (text: string): string => {
  const samples = text.slice(0, 4000)
  const count = (re: RegExp) => (samples.match(re) ?? []).length
  const arabic = count(/[\u0600-\u06FF\u0750-\u077F]/g)
  const cjk = count(/[\u4E00-\u9FFF\u3400-\u4DBF]/g)
  const kana = count(/[\u3040-\u30FF\u31F0-\u31FF]/g)
  const hangul = count(/[\uAC00-\uD7AF\u1100-\u11FF]/g)
  const latin = count(/[A-Za-z]/g)
  // Kana decides Japanese even when kanji dominate (き/カ are Japanese-only).
  if (kana > 0 && kana * 4 >= cjk) {
    return 'ja-JP'
  }
  if (hangul > 0) {
    return 'ko-KR'
  }
  if (arabic > 0 && arabic * 2 >= latin) {
    return 'ar-SA'
  }
  if (cjk > 0 && cjk * 2 >= latin) {
    return 'zh-CN'
  }
  if (count(/[\u0400-\u04FF]/g) > 0) {
    return 'ru-RU'
  }
  if (count(/[\u0370-\u03FF]/g) > 0) {
    return 'el-GR'
  }
  if (count(/[\u0590-\u05FF]/g) > 0) {
    return 'he-IL'
  }
  if (count(/[\u0E00-\u0E7F]/g) > 0) {
    return 'th-TH'
  }
  if (count(/[\u0900-\u097F]/g) > 0) {
    return 'hi-IN'
  }
  if (count(/[\u1EA0-\u1EF9]/g) > 0) {
    return 'vi-VN'
  }
  if (count(/[ıİğĞşŞ]/g) > 0) {
    return 'tr-TR'
  }
  if (count(/[ñÑ]/g) > 0) {
    return 'es-ES'
  }
  if (count(/[ãõÃÕ]/g) > 0) {
    return 'pt-BR'
  }
  if (count(/[ß]/g) > 0) {
    return 'de-DE'
  }
  // Only Polish-exclusive letters (ó/ć/ń are shared with Spanish, Portuguese…).
  if (count(/[ąęłśźżĄĘŁŚŹŻ]/g) > 0) {
    return 'pl-PL'
  }
  return 'en-US'
}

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

/**
 * الجولة 14 — تنظيف التخليق للقراءة الصوتية — دالة واحدة يستخدمها المسارين
 * (TTS عبر الـ API والقراءة المتصفحية) حتى لا ينطق الصوت علامات الماركداون
 * إطلاقاً: كتل الكود تُسكت، الكود السطري يُقرأ بنصه، الصور تُحذف، الروابط
 * تُقرأ بنصها لا بمسارها، العناوين والاقتباسات والمهام تُنزع بادئاتها،
 * وعلامات التخليق السطري والجداول تتحول مسافات.
 */
export const cleanForSpeaking = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/gm, '')
    .replace(/[*_~#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export const speakWithBrowserVoice = (text: string, lang: string, onDone?: (completed: boolean) => void): BrowserSpeech | null => {
  if (!isBrowserTtsAvailable()) {
    return null
  }
  const clean = cleanForSpeaking(text)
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
  /* v3.6.0 — Chrome يعلق أحياناً في حالة «paused» بعد cancel() فلا يُسمع أي
   * كلام جديد (خلل معروف في speechSynthesis): resume() يُخرجه من الحالة
   * المعلّقة قبل أول مقطع. لا تأثير على المتصفحات السليمة. */
  try {
    synth.resume()
  } catch {
    // ignore — not supported
  }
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
    /* v2.24 (أمر «تزيد 100% تسرع خروج كلام»): سرعة القراءة 1 ← 2 (ضعف
       السرعة = +100%)؛ كل المتصفحات الحديثة (Chrome/Safari/Edge) تدعم حتى 2. */
    utterance.rate = 2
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
