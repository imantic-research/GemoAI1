/**
 * 录音并编码为 ASR 接受的 WAV（单声道、16-bit PCM、16kHz）。
 *
 * AudioContext 以 16kHz 创建，浏览器负责重采样；ScriptProcessorNode 采集 PCM 样本。
 * 录音处理在页面内完成。
 */
export const SAMPLE_RATE = 16000
/** v1.49.0：兜底上限 600 秒 —— 120 秒的自作主张自动结束已移除
 *  （用户命令 «خلي المستخدم هو اللي يسكره»）：正常使用中只有用户能结束录音，
 *  这个上限只是防止无限内存增长的安全阀。 */
export const MAX_SECONDS = 600

const BUFFER_SIZE = 4096

export type Recording = {
  /** 停止录音并返回 WAV；没有采到声音时返回 null */
  stop: () => Promise<Blob | null>
  /** 放弃录音，释放麦克风 */
  cancel: () => void
  /** 频谱分析节点，只读；采样率与录音一致 */
  analyser: AnalyserNode
}

/** 开始录音；到达时长上限时调用 onLimit，由调用方决定何时 stop */
export const startRecording = async (onLimit: () => void): Promise<Recording> => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  })
  let context: AudioContext | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let processor: ScriptProcessorNode | undefined
  let analyser: AnalyserNode | undefined
  let released = false

  const release = () => {
    if (released) {
      return
    }
    released = true
    if (processor) {
      processor.onaudioprocess = null
    }
    // 初始化可能只完成了一部分；单个节点断开失败也不能阻止麦克风释放。
    for (const node of [processor, analyser, source]) {
      try {
        node?.disconnect()
      } catch {
        // 继续释放其余资源。
      }
    }
    for (const track of stream.getTracks()) {
      track.stop()
    }
    void context?.close().catch(() => {})
  }

  try {
    context = new AudioContext({ sampleRate: SAMPLE_RATE })
    source = context.createMediaStreamSource(stream)
    processor = context.createScriptProcessor(BUFFER_SIZE, 1, 1)
    // 频谱分析用：串在录音链路中间（原样透传），WebKit 不会处理未连到输出的分析节点
    analyser = context.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.2
    const chunks: Float32Array[] = []
    let length = 0
    let limited = false
    processor.onaudioprocess = (event) => {
      if (limited) {
        return
      }
      chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
      length += BUFFER_SIZE
      if (length >= MAX_SECONDS * SAMPLE_RATE) {
        limited = true
        onLimit()
      }
    }
    source.connect(analyser)
    analyser.connect(processor)
    // ScriptProcessorNode 只有连到输出才会持续回调；输出缓冲保持静音
    processor.connect(context.destination)
    // 在 await getUserMedia 之后创建，iOS 上可能处于 suspended
    if (context.state === 'suspended') {
      void context.resume().catch(() => {})
    }

    return {
      stop: async () => {
        release()
        if (length === 0) {
          return null
        }
        // v1.0.4 转写精度 DSP（发送 ASR 之前，纯本地处理）：
        // 1) 去 DC 偏置（个别麦克风静态偏移会污染特征）；
        // 2) 首尾静音裁剪（按短时能量窗口检测语音段，两端各留 150ms 缓冲 ——
        //    长静音是 Whisper 类模型幻觉的头号诱因）；
        // 3) 峰值归一到 0.85（小音量说话电平太低，识别置信度显著下降）。
        const speech = extractSpeech(chunks, length)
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

// ---------- v1.0.4 转写精度 DSP ----------

/** 静音检测窗口：30ms（480 样本 @16kHz） */
const FRAME = 480
/** 帧能量阈值（RMS）：低于此值视为静音帧 —— 保守取值，轻声说话仍是语音 */
const SILENCE_RMS = 0.004
/** 首尾缓冲：各 150ms */
const PAD = Math.round(SAMPLE_RATE * 0.15)

/**
 * 从已采集的 PCM 中提取语音段（去 DC → 首尾静音裁剪 → 峰值归一 0.85）。
 * 全程低于阈帧（几乎无声）返回空数组 —— 调用方按「没录到声音」如实处理。
 */
const extractSpeech = (chunks: Float32Array[], totalLength: number): { samples: Float32Array; length: number } => {
  const total = Math.min(totalLength, MAX_SECONDS * SAMPLE_RATE)
  // 拼成一段连续采样（只取 total 以内）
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
  // 1) 去 DC：减去全局均值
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
  // 2) 帧能量扫描：标记语音帧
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
  // 3) 峰值归一：目标 0.85，过小音量提升置信度；已经很响则原样（不放大噪声）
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
  view.setUint16(22, 1, true) // 单声道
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
