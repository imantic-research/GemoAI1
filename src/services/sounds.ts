import { useSettings } from './settings.js'

/**
 * Feedback Studio 的本地声音引擎：Web Audio 实时合成，无音频文件、无网络请求。
 * v1.50.0（用户命令 «sounds حسن و ضيف ادق اخرين مريحيحني»）音色整体重调：
 * - 信封从「25% 处峰值」改为 12ms 柔和起音 + 指数释放 —— 无「咔」感，圆润进入；
 * - 每个音符可选八度泛音层（低增益）—— 单正弦太「嘟」，加一点亮度而不刺耳；
 * - 四种事件各有独立音色设计，整体更柔、更连、更安静：
 *   sent：上行双音（G5→D6）轻快而不跳；reply：C 大调上行三连铃（琶音，余音柔）；
 *   error：低音圆滑下落（正弦为主，三角只添质感）；mode：中性短点（C6，极短）。
 * 总开关与音量来自设置（默认开启），浏览器自动播放限制在首次交互后解除。
 */

export type SoundEvent = 'sent' | 'reply' | 'error' | 'mode'

let ctx: AudioContext | null = null

const getCtx = (): AudioContext | null => {
  if (typeof window === 'undefined') {
    return null
  }
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) {
      return null
    }
    ctx = new Ctor()
  }
  if (ctx.state === 'suspended') {
    // v1.2.6：resume() 的拒绝（上下文被系统回收 / 已关闭）不再成为 unhandled
    // rejection —— 声音本就是尽力而为的轻反馈，失败静默。
    void ctx.resume().catch(() => {})
  }
  return ctx
}

/** 柔和音符：12ms 线性起音 + 指数释放；harmonic = 叠加的八度泛音（0~1 相对增益） */
const tone = (
  context: AudioContext,
  {
    freq,
    to,
    start,
    duration,
    type,
    gain,
    volume,
    harmonic = 0,
  }: {
    freq: number
    to?: number
    start: number
    duration: number
    type: OscillatorType
    gain: number
    volume: number
    harmonic?: number
  }
) => {
  const amp = context.createGain()
  const t0 = context.currentTime + start
  // v1.50.0 柔信封：线性快速起音（无咔哒）→ 指数释放（自然余音）
  amp.gain.setValueAtTime(0.0001, t0)
  amp.gain.linearRampToValueAtTime(Math.max(0.0001, gain * volume), t0 + 0.012)
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration)
  const connectOsc = (osc: OscillatorNode) => {
    osc.connect(amp)
    osc.start(t0)
    osc.stop(t0 + duration + 0.02)
  }
  const main = context.createOscillator()
  main.type = type
  main.frequency.setValueAtTime(freq, t0)
  if (to !== undefined) {
    main.frequency.exponentialRampToValueAtTime(to, t0 + duration)
  }
  connectOsc(main)
  if (harmonic > 0) {
    // 八度泛音层：同信封低增益 —— 亮度来源（正弦泛音本身无刺感）
    const over = context.createOscillator()
    over.type = 'sine'
    over.frequency.setValueAtTime(freq * 2, t0)
    if (to !== undefined) {
      over.frequency.exponentialRampToValueAtTime(to * 2, t0 + duration)
    }
    const overAmp = context.createGain()
    overAmp.gain.setValueAtTime(0.0001, t0)
    overAmp.gain.linearRampToValueAtTime(Math.max(0.0001, gain * volume * harmonic), t0 + 0.012)
    overAmp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration)
    over.connect(overAmp)
    overAmp.connect(context.destination)
    over.start(t0)
    over.stop(t0 + duration + 0.02)
  }
  amp.connect(context.destination)
}

/** 事件到音色的映射（v1.50.0 重调 —— 更柔更连更安静） */
const play = (context: AudioContext, event: SoundEvent, volume: number) => {
  if (event === 'sent') {
    // 上行双音：G5 → D6，轻快不跳；八度泛音 0.25 增加一点空气感
    tone(context, { freq: 783.99, to: 1174.66, start: 0, duration: 0.16, type: 'sine', gain: 0.085, volume, harmonic: 0.25 })
    return
  }
  if (event === 'reply') {
    // C 大调上行琶音铃（C5 → E5 → G5）：余音相接，柔而不腻
    tone(context, { freq: 523.25, start: 0, duration: 0.22, type: 'sine', gain: 0.075, volume, harmonic: 0.2 })
    tone(context, { freq: 659.25, start: 0.09, duration: 0.24, type: 'sine', gain: 0.07, volume, harmonic: 0.2 })
    tone(context, { freq: 783.99, start: 0.18, duration: 0.3, type: 'sine', gain: 0.065, volume, harmonic: 0.22 })
    return
  }
  if (event === 'mode') {
    // 模式切换：中性短点（C6，极短极轻）
    tone(context, { freq: 1046.5, start: 0, duration: 0.08, type: 'sine', gain: 0.07, volume, harmonic: 0.15 })
    return
  }
  // 错误：低音圆滑下落（A3 → E3）—— 正弦为主、三角 0.4 只添质感，不再干涩
  tone(context, { freq: 220, to: 164.81, start: 0, duration: 0.26, type: 'sine', gain: 0.09, volume, harmonic: 0.18 })
  tone(context, { freq: 220, to: 164.81, start: 0, duration: 0.26, type: 'triangle', gain: 0.03, volume })
}

/** 是否允许播放某事件的声音（设置读取，供调用方与设置面板共用） */
export const isSoundEventEnabled = (event: SoundEvent): boolean => {
  const state = useSettings.getState()
  if (!state.soundEnabled) {
    return false
  }
  if (event === 'sent') {
    return state.soundSent
  }
  if (event === 'reply') {
    return state.soundReply
  }
  if (event === 'mode') {
    return state.soundMode
  }
  return state.soundError
}

/** 播放事件音；设置关闭或上下文不可用时静默跳过 */
export const playSound = (event: SoundEvent) => {
  if (!isSoundEventEnabled(event)) {
    return
  }
  const context = getCtx()
  if (!context) {
    return
  }
  try {
    play(context, event, Math.max(0.05, useSettings.getState().soundVolume / 100))
  } catch {
    // 音频不可用时静默
  }
}

/** 设置面板试听：用户在声音控制里的显式点击 —— 与任何开关状态无关，
 *  按当前音量直接出声（关闭状态下也能先听效果再决定要不要开）。 */
export const previewSound = (event: SoundEvent) => {
  const context = getCtx()
  if (!context) {
    return
  }
  try {
    play(context, event, Math.max(0.05, useSettings.getState().soundVolume / 100))
  } catch {
    // 音频不可用时静默
  }
}
