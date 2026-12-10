import { useEffect, useRef, useState } from 'react'
import { useSettings } from '../../services/settings.js'

export const useSmoothStream = (text: string, active: boolean): { display: string; catching: boolean } => {
  // v0.7.5 — القفل من الجذور: تمهيد البث يتحرك فقط مع Beta mood UI
  const motionOff = useSettings((state) => state.iconMood !== 'beta')
  const enabled = active && !motionOff
  const [display, setDisplay] = useState(enabled ? '' : text)
  const stateRef = useRef({ shown: enabled ? 0 : text.length, raf: 0, last: 0, target: text })
  stateRef.current.target = text

  useEffect(() => {
    if (!enabled) {
      cancelAnimationFrame(stateRef.current.raf)
      stateRef.current.raf = 0
      if (display !== text) {
        setDisplay(text)
        stateRef.current.shown = text.length
      }
      return
    }
    const state = stateRef.current
    const step = (now: number) => {
      state.raf = 0
      const target = state.target
      if (state.shown > target.length) {
        state.shown = target.length
        setDisplay(target)
        return
      }
      if (state.shown < target.length) {
        if (now - state.last >= 33) {
          state.last = now
          const backlog = target.length - state.shown
          const advance = Math.max(3, Math.ceil(backlog / 45))
          state.shown = Math.min(target.length, state.shown + advance)
          setDisplay(target.slice(0, state.shown))
        }
        state.raf = requestAnimationFrame(step)
      }
    }
    if (state.shown !== text.length && !state.raf) {
      state.raf = requestAnimationFrame(step)
    }
    return () => {
      cancelAnimationFrame(state.raf)
      state.raf = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, enabled])

  return { display, catching: enabled && display.length < text.length }
}
