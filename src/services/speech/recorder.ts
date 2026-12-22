export const SAMPLE_RATE = 16000
export const MAX_SECONDS = 600

export type Recording = {
  stop: () => Promise<Blob | null>
  cancel: () => void
  analyser: AnalyserNode
}

/* v2.3 (أمر «عيد لي افضل جوده نضام إلتقاط و إملاء») — إعادة بناء الالتقاط:
 * ① AudioWorklet بدل ScriptProcessorNode المتقادم: نسخ عينات بلا فواصل
 *   على الخيط الصوتي (كان onaudioprocess يجوع تحت ضغط واجهة الرسم)؛
 * ② قيود ميكروفون صريحة: قناة واحدة + إلغاء صدى + كبت ضوضاء + تحكم تلقائي
 *   بالمكسب (AGC) — خط التحدث يبقى واضحاً عند الهمس والصوت العالي معاً؛
 * ③ تعويض صامت مزدوج: إن لم يتوفر AudioWorklet (متصفح قديم) يُستخدم
 *   ScriptProcessor كخطة بديلة بدل الفشل؛
 * ④ قصّ الصمت (VAD) كما كان: الحواف الصامتة تُقصّ قبل الترميز، فالنموذج
 *   يستمع للكلام لا للفراغ. */

const WORKLET_SRC = `
class GemoCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this._frames = []
    this._limit = 0
  }
  process(inputs) {
    const input = inputs[0]
    if (input && input[0]) {
      this._frames.push(new Float32Array(input[0]))
      this._limit += input[0].length
    }
    return true
  }
}
registerProcessor('gemo-capture', GemoCaptureProcessor)
`

let workletUrl: string | null = null
const workletUrlOnce = (): string => {
  if (!workletUrl) {
    workletUrl = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }))
  }
  return workletUrl
}

const getAudioContextCtor = (): typeof AudioContext | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const w = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

/** Resamples mono PCM frames from native hardware sample rate to 16 kHz. */
export const resamplePcm = (input: Float32Array, fromRate: number, toRate: number): Float32Array => {
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0 || fromRate === toRate || input.length === 0) {
    return input
  }
  const ratio = fromRate / toRate
  const outLength = Math.max(1, Math.round(input.length / ratio))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = input[Math.min(idx, input.length - 1)]
    const s1 = input[Math.min(idx + 1, input.length - 1)]
    out[i] = s0 + (s1 - s0) * frac
  }
  return out
}

const startUserMedia = async () => {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('Microphone unavailable', 'NotSupportedError')
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: { ideal: 1 },
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
  } catch (error) {
    if (error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'TypeError')) {
      return navigator.mediaDevices.getUserMedia({ audio: true })
    }
    throw error
  }
}

export const startRecording = async (onLimit: () => void): Promise<Recording> => {
  const Ctor = getAudioContextCtor()
  if (!Ctor) {
    throw new DOMException('AudioContext unsupported', 'NotSupportedError')
  }
  const stream = await startUserMedia()
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let analyser: AnalyserNode | undefined
  let worklet: AudioWorkletNode | undefined
  let processor: ScriptProcessorNode | undefined
  let released = false

  const release = () => {
    if (released) {
      return
    }
    released = true
    if (worklet) {
      worklet.port.onmessage = null
      try {
        worklet.disconnect()
      } catch {
      }
    }
    if (processor) {
      processor.onaudioprocess = null
    }
    for (const node of [worklet, processor, analyser, source]) {
      try {
        node?.disconnect()
      } catch {
      }
    }
    for (const track of stream.getTracks()) {
      track.stop()
    }
    void context?.close().catch(() => {})
  }

  try {
    // Use native hardware sample rate so Firefox/Safari never throw mismatched-rate errors,
    // then resample cleanly to 16 kHz PCM before VAD and WAV encoding.
    context = new Ctor()
    const inputRate = context.sampleRate || SAMPLE_RATE
    const maxNativeSamples = MAX_SECONDS * inputRate
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.55
    const chunks: Float32Array[] = []
    let length = 0
    let limited = false
    const onSamples = (samples: Float32Array) => {
      if (limited || released) {
        return
      }
      chunks.push(samples)
      length += samples.length
      if (length >= maxNativeSamples) {
        limited = true
        onLimit()
      }
    }

    let workletReady = false
    if (context.audioWorklet) {
      try {
        await context.audioWorklet.addModule(workletUrlOnce())
        worklet = new AudioWorkletNode(context, 'gemo-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        })
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          onSamples(event.data)
        }
        source.connect(analyser)
        source.connect(worklet)
        workletReady = true
      } catch {
        workletReady = false
      }
    }
    if (!workletReady) {
      processor = context.createScriptProcessor(4096, 1, 1)
      processor.onaudioprocess = (event) => {
        onSamples(new Float32Array(event.inputBuffer.getChannelData(0)))
      }
      source.connect(analyser)
      analyser.connect(processor)
      processor.connect(context.destination)
    }
    if (context.state === 'suspended') {
      void context.resume().catch(() => {})
    }

    return {
      stop: async () => {
        release()
        if (length === 0) {
          return null
        }
        const total = Math.min(length, maxNativeSamples)
        const flat = new Float32Array(total)
        let written = 0
        for (const chunk of chunks) {
          if (written >= total) break
          const take = Math.min(chunk.length, total - written)
          flat.set(chunk.subarray(0, take), written)
          written += take
        }
        const resampled = resamplePcm(flat, inputRate, SAMPLE_RATE)
        const speech = extractSpeech([resampled], resampled.length)
        if (speech.length === 0) {
          return null
        }
        return encodeWav([speech.samples], speech.length)
      },
      cancel: release,
      analyser,
    }
  } catch (error) {
    release()
    throw error
  }
}

/* التقاط خفيف بلا ترميز — للإملاء الحي فقط: يفتح الميكروفون ويعيد محلل
 * المستوى كي تعيش أنيميشن الصوت (Gradient/Soft glow) على الكلام الفعلي،
 * ثم تُهمل العينات (لا تخزين ولا رفع). */
export const startLevelProbe = async (): Promise<{ analyser: AnalyserNode; stop: () => void }> => {
  const Ctor = getAudioContextCtor()
  if (!Ctor) {
    throw new DOMException('AudioContext unsupported', 'NotSupportedError')
  }
  const stream = await startUserMedia()
  let context: AudioContext | undefined
  try {
    context = new Ctor()
    const source = context.createMediaStreamSource(stream)
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.55
    source.connect(analyser)
    if (context.state === 'suspended') {
      void context.resume().catch(() => {})
    }
    let stopped = false
    return {
      analyser,
      stop: () => {
        if (stopped) {
          return
        }
        stopped = true
        try {
          source.disconnect()
        } catch {
        }
        for (const track of stream.getTracks()) {
          track.stop()
        }
        if (context) {
          void context.close().catch(() => {})
        }
      },
    }
  } catch (error) {
    for (const track of stream.getTracks()) {
      track.stop()
    }
    void context?.close().catch(() => {})
    throw error
  }
}

const FRAME = 480
const SILENCE_RMS = 0.004
const PAD = Math.round(SAMPLE_RATE * 0.15)

/* قصّ الصمت + إزالة الانحياز المستمر (DC) + تطبيع الذروة — نفس خط
 * المعالجة المجرّب سابقاً: يسمع النموذج الكلام كاملاً بصوت واضح. */
const extractSpeech = (chunks: Float32Array[], totalLength: number): { samples: Float32Array; length: number } => {
  const total = Math.min(totalLength, MAX_SECONDS * SAMPLE_RATE)
  const flat = new Float32Array(total)
  let written = 0
  for (const chunk of chunks) {
    if (written >= total) {
      break
    }
    const take = Math.min(chunk.length, total - written)
    flat.set(chunk.subarray(0, take), written)
    written += take
  }
  let mean = 0
  for (let i = 0; i < flat.length; i += 1) {
    mean += flat[i]
  }
  mean = flat.length > 0 ? mean / flat.length : 0
  if (mean !== 0) {
    for (let i = 0; i < flat.length; i += 1) {
      flat[i] -= mean
    }
  }
  const frames = Math.floor(flat.length / FRAME)
  const voiced = new Uint8Array(frames)
  for (let f = 0; f < frames; f += 1) {
    let sum = 0
    const base = f * FRAME
    for (let i = 0; i < FRAME; i += 1) {
      sum += flat[base + i] * flat[base + i]
    }
    voiced[f] = Math.sqrt(sum / FRAME) >= SILENCE_RMS ? 1 : 0
  }
  let firstVoiced = -1
  let lastVoiced = -1
  for (let f = 0; f < frames; f += 1) {
    if (voiced[f]) {
      if (firstVoiced < 0) {
        firstVoiced = f
      }
      lastVoiced = f
    }
  }
  if (firstVoiced < 0) {
    return { samples: new Float32Array(0), length: 0 }
  }
  const start = Math.max(0, firstVoiced * FRAME - PAD)
  const end = Math.min(flat.length, (lastVoiced + 1) * FRAME + PAD)
  const speechLength = end - start
  const samples = flat.subarray(start, end)
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i])
    if (abs > peak) {
      peak = abs
    }
  }
  const TARGET = 0.85
  let gain = 1
  if (peak > 0 && peak < TARGET) {
    gain = Math.min(TARGET / peak, 8)
  }
  let out = samples
  if (gain !== 1) {
    out = new Float32Array(speechLength)
    for (let i = 0; i < speechLength; i += 1) {
      out[i] = Math.max(-1, Math.min(1, samples[i] * gain))
    }
  }
  return { samples: out instanceof Float32Array ? out : new Float32Array(out), length: speechLength }
}

const encodeWav = (chunks: Float32Array[], length: number) => {
  const samples = Math.min(length, MAX_SECONDS * SAMPLE_RATE)
  const buffer = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, samples * 2, true)
  let offset = 44
  let written = 0
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length && written < samples; i++, written++) {
      const sample = Math.max(-1, Math.min(1, chunk[i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}
