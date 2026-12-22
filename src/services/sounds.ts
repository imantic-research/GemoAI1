import { useSettings } from './settings.js'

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
    void ctx.resume().catch(() => {})
  }
  return ctx
}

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

const play = (context: AudioContext, event: SoundEvent, volume: number) => {
  if (event === 'sent') {
    tone(context, { freq: 783.99, to: 1174.66, start: 0, duration: 0.16, type: 'sine', gain: 0.085, volume, harmonic: 0.25 })
    return
  }
  if (event === 'reply') {
    tone(context, { freq: 523.25, start: 0, duration: 0.22, type: 'sine', gain: 0.075, volume, harmonic: 0.2 })
    tone(context, { freq: 659.25, start: 0.09, duration: 0.24, type: 'sine', gain: 0.07, volume, harmonic: 0.2 })
    tone(context, { freq: 783.99, start: 0.18, duration: 0.3, type: 'sine', gain: 0.065, volume, harmonic: 0.22 })
    return
  }
  if (event === 'mode') {
    tone(context, { freq: 1046.5, start: 0, duration: 0.08, type: 'sine', gain: 0.07, volume, harmonic: 0.15 })
    return
  }
  tone(context, { freq: 220, to: 164.81, start: 0, duration: 0.26, type: 'sine', gain: 0.09, volume, harmonic: 0.18 })
  tone(context, { freq: 220, to: 164.81, start: 0, duration: 0.26, type: 'triangle', gain: 0.03, volume })
}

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
  }
}

export const previewSound = (event: SoundEvent) => {
  const context = getCtx()
  if (!context) {
    return
  }
  try {
    play(context, event, Math.max(0.05, useSettings.getState().soundVolume / 100))
  } catch {
  }
}
