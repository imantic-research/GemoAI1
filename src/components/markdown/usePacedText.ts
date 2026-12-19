import { useEffect, useRef, useState } from 'react'
import {
  createPacedTextState,
  keepsPaceTimer,
  transitionPacedText,
  TEXT_RENDER_PACE_MS,
  type PacedTextEvent,
  type PacedTextState,
} from '../../services/chat/pacedText.js'

/**
 * usePacedText — the streaming text reveal of GemoAI1, rebuilt from the roots
 * on OpenCode's latest paced-text-machine (see services/chat/pacedText.ts).
 *
 * `live` follows the real stream state. While live, small deltas (≤512 chars
 * of backlog) render in the same frame — no typewriter, no artificial delay.
 * A big backlog (tool continuation, refresh resume, network burst) reveals in
 * word-snapped paced slices every 12ms (v2.24: 2× faster than 24ms) so
 * parse/layout cost never lands in one spike. When `live` turns false the
 * current text shows immediately (settled).
 *
 * A pending 12ms tick belongs to the current attempt. New deltas during that
 * step keep the attempt, so the hook keeps the timer running instead of
 * resetting it on every token — the catch-up advances while the stream is
 * still active, never only after it stops.
 *
 * Returns `{ display, catching }` — `catching` is true only while a paced
 * catch-up is in flight, so callers can keep the "streaming" presentation
 * until the reveal has actually finished.
 */
export const usePacedText = (text: string, live: boolean): { display: string; catching: boolean } => {
  const [shown, setShown] = useState(text)
  const stateRef = useRef<PacedTextState>(createPacedTextState(text))
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
    const dispatch = (event: PacedTextEvent) => {
      const previous = stateRef.current
      const next = transitionPacedText(previous, event)
      if (next === previous) {
        return
      }
      stateRef.current = next
      if (next.status === 'disposed') {
        return
      }
      setShown(next.shown)
      if (next.status !== 'pacing') {
        if (event.type !== 'tick') {
          clearTimer()
        }
        return
      }
      // Same attempt with a tick already scheduled: keep it. This is what
      // makes catch-up advance during a fast stream.
      if (event.type !== 'tick' && timerRef.current && keepsPaceTimer(previous, next)) {
        return
      }
      clearTimer()
      const attempt = next.attempt
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        dispatch({ type: 'tick', attempt })
      }, TEXT_RENDER_PACE_MS)
    }

    dispatch({ type: 'sync', text, live })
    if (!live) {
      clearTimer()
    }
  }, [text, live])

  // Only unmount clears a pending tick; text changes above keep it alive.
  useEffect(
    () => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    },
    []
  )

  const state = stateRef.current
  if (!live) {
    return { display: text, catching: false }
  }
  return { display: shown, catching: state.status === 'pacing' }
}
