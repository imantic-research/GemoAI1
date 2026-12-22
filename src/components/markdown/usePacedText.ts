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
 * usePacedText — zero-lag real-time streaming text reveal.
 *
 * `live` follows the real stream state:
 * - Any ordinary delta (≤512 chars) or non-prefix rewrite displays
 *   SYNCHRONOUSLY in the very same React commit — zero effect lag, zero
 *   waiting for the stream to finish, zero typewriter delay.
 * - Giant backlogs (tool continuation, refresh resume, network burst >512
 *   chars) reveal smoothly in word-snapped slices every 6ms, keeping the
 *   pending tick alive across consecutive deltas via `keepsPaceTimer`.
 * - When `live` turns false the full text shows immediately.
 */
export const usePacedText = (text: string, live: boolean): { display: string; catching: boolean } => {
  const [, bump] = useState(0)
  const stateRef = useRef<PacedTextState>(createPacedTextState(text))
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Immediate synchronous projection for the current render: ordinary deltas
  // (≤ TEXT_RENDER_IMMEDIATE) never lag one commit behind inside useEffect.
  const projected = live
    ? transitionPacedText(stateRef.current, { type: 'sync', text, live: true })
    : createPacedTextState(text)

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
      bump((n) => n + 1)
      if (next.status !== 'pacing') {
        if (event.type !== 'tick') {
          clearTimer()
        }
        return
      }
      // Same attempt with a tick already scheduled: keep it so catch-up
      // advances continuously during a fast stream.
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

  if (!live) {
    return { display: text, catching: false }
  }
  return {
    display: projected.status === 'disposed' ? text : projected.shown,
    catching: projected.status === 'pacing',
  }
}
