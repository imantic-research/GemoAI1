/**
 * Paced text reveal — faithful port of OpenCode's latest paced-text-machine
 * (anomalyco/opencode · packages/session-ui/src/message/paced-text-machine.ts,
 * fetched 2026-12). This is the single source of truth for how streamed text
 * is revealed in GemoAI1.
 *
 * How it works (upstream semantics preserved):
 * - `synced` shows the latest text — a delta whose backlog is ≤
 *   TEXT_RENDER_IMMEDIATE characters shows in the same frame (no artificial
 *   delay for ordinary token streaming).
 * - A larger backlog (tool-result continuation, resume after refresh, network
 *   burst) reveals in paced slices: up to SLICE chars per TEXT_RENDER_PACE_MS
 *   step, snapped forward to the next word/punctuation boundary so words are
 *   never cut in half. A delta during a step keeps its attempt, so a steady
 *   stream can never postpone the next slice.
 * - It runs on every streamed delta; an event that changes nothing returns the
 *   same state object.
 *
 * Local adaptation (documented divergence): when the already-shown document is
 * very large (> LARGE_DOC_CHARS), the per-step slice cap is raised so that a
 * huge dump onto a long document does not stretch into dozens of full
 * re-parses — the machine stays smooth for normal replies and bounded for
 * giant ones.
 */

/* update-r6 (أمر «تزيد 100% تسرع خروج كلام» — الجولة الثانية): الإيقاع 12ms
   ← 6ms — ضعف سرعة كشف التراكم مرة أخرى (256 حرفاً كل 6ms) = +100%
   إضافية فوق 2.24، بحدود الكلمات نفسها ولا قطع للكلمات. 6ms أسرع من
   إطار شاشة 60Hz (16.7ms) فيلتقط المتصفح خطوتين في إطار واحد بسلاسة. */
export const TEXT_RENDER_PACE_MS = 6
/** A live backlog up to this many characters shows at once; a larger one reveals in paced slices. */
export const TEXT_RENDER_IMMEDIATE = 512
const SLICE_CHARS = 256
/** Above this shown length, slices grow so catch-up work stays time-bounded. */
const LARGE_DOC_CHARS = 8192
const LARGE_SLICE_CHARS = 1024
const TEXT_RENDER_SNAP = /[\s.,!?;:)\]]/

export type PacedTextState =
  | { readonly status: 'synced'; readonly shown: string; readonly attempts: number }
  | { readonly status: 'pacing'; readonly shown: string; readonly target: string; readonly attempt: number }
  | { readonly status: 'disposed' }

export type PacedTextEvent =
  | { readonly type: 'sync'; readonly text: string; readonly live: boolean }
  | { readonly type: 'tick'; readonly attempt: number }
  | { readonly type: 'disposed' }

export const DISPOSED_PACED_TEXT_STATE: PacedTextState = Object.freeze({ status: 'disposed' })
export const DISPOSED_PACED_TEXT_EVENT: PacedTextEvent = Object.freeze({ type: 'disposed' })

export function createPacedTextState(text: string): PacedTextState {
  return { status: 'synced', shown: text, attempts: 0 }
}

/**
 * A pace tick that is already scheduled stays valid while the attempt does
 * not change. A delta arriving during a step updates the target but keeps the
 * attempt, so its timer must continue instead of being restarted — otherwise
 * a steady stream faster than the pace interval would postpone every slice
 * until the stream stops.
 */
export function keepsPaceTimer(previous: PacedTextState, next: PacedTextState): boolean {
  return previous.status === 'pacing' && next.status === 'pacing' && previous.attempt === next.attempt
}

export function transitionPacedText(state: PacedTextState, event: PacedTextEvent): PacedTextState {
  if (state.status === 'disposed') {
    return state
  }
  if (event.type === 'disposed') {
    return DISPOSED_PACED_TEXT_STATE
  }
  if (event.type === 'tick') {
    if (state.status !== 'pacing' || event.attempt !== state.attempt) {
      return state
    }
    if (state.target.length - state.shown.length <= TEXT_RENDER_IMMEDIATE) {
      return { status: 'synced', shown: state.target, attempts: state.attempt }
    }
    const end = nextSliceEnd(state.target, state.shown.length)
    if (end >= state.target.length) {
      return { status: 'synced', shown: state.target, attempts: state.attempt }
    }
    return { status: 'pacing', shown: state.target.slice(0, end), target: state.target, attempt: state.attempt + 1 }
  }
  const text = event.text
  if (state.status === 'synced' && text === state.shown) {
    return state
  }
  if (state.status === 'pacing' && event.live && text === state.target) {
    return state
  }
  // The length check runs first, so an ordinary delta never scans the whole
  // response for its prefix.
  if (!event.live || text.length - state.shown.length <= TEXT_RENDER_IMMEDIATE || !text.startsWith(state.shown)) {
    return { status: 'synced', shown: text, attempts: state.status === 'pacing' ? state.attempt : state.attempts }
  }
  // A delta during a step keeps its attempt, so a steady stream cannot
  // postpone the next slice.
  if (state.status === 'pacing') {
    return { status: 'pacing', shown: state.shown, target: text, attempt: state.attempt }
  }
  return { status: 'pacing', shown: state.shown, target: text, attempt: state.attempts + 1 }
}

function nextSliceEnd(text: string, start: number) {
  const cap = start > LARGE_DOC_CHARS ? LARGE_SLICE_CHARS : SLICE_CHARS
  const end = Math.min(text.length, start + Math.min(cap, Math.ceil((text.length - start) / 4)))
  const max = Math.min(text.length, end + 8)
  for (let i = end; i < max; i += 1) {
    if (TEXT_RENDER_SNAP.test(text[i]!)) {
      return i + 1
    }
  }
  return end
}
