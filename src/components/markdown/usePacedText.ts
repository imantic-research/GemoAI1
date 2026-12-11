import { useEffect, useRef, useState } from 'react'
import {
  createPacedTextState,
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
 * A big backlog (tool continuation, refresh resume) reveals in word-snapped
 * paced slices every 24ms so parse/layout cost never lands in one spike.
 * When `live` turns false the current text shows immediately (settled).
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
        return
      }
      const attempt = next.attempt
      if (timerRef.current) {
        clearTimeout(timerRef.current)
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        dispatch({ type: 'tick', attempt })
      }, TEXT_RENDER_PACE_MS)
    }

    dispatch({ type: 'sync', text, live })
    if (!live && timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [text, live])

  const state = stateRef.current
  if (!live) {
    return { display: text, catching: false }
  }
  return { display: shown, catching: state.status === 'pacing' }
}
