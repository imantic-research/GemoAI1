import { create } from 'zustand'

/**
 * v2.14 — Citations disclosure state (beUI 2026 «Citations» pattern).
 *
 * The old side-panel search store (searchPanelState.ts) is retired from the
 * roots: sources now live inline under their own response as a collapsible
 * collection. This store is the single coordination point for that collection:
 *
 *  - `open[entry]`     → which disclosure is expanded (entry = message id).
 *  - `focus`           → the citation a marker (or a timeline row) just led to;
 *                        the owning Citations component scrolls to the row,
 *                        lights it up, then clears the focus.
 *
 * Timeline rows and inline markers share the same entry id as the Citations
 * component rendered by the same message, so any interaction resolves inside
 * that message — no global panels, no cross-message state.
 */
export type CitationsFocus = {
  entry: string
  /** The citation row to flash — null flashes the whole collection header. */
  citationId: string | null
  at: number
}

type CitationsState = {
  open: Record<string, boolean>
  focus: CitationsFocus | null
}

export const useCitationsStore = create<CitationsState>(() => ({ open: {}, focus: null }))

export const openCitations = (entry: string) =>
  useCitationsStore.setState((state) => ({
    open: { ...state.open, [entry]: true },
  }))

export const toggleCitations = (entry: string) =>
  useCitationsStore.setState((state) => ({
    open: { ...state.open, [entry]: state.open[entry] !== true },
  }))

export const closeCitations = (entry: string) =>
  useCitationsStore.setState((state) => ({
    open: { ...state.open, [entry]: false },
  }))

export const useCitationsOpen = (entry: string): boolean =>
  useCitationsStore((state) => state.open[entry] === true)

export const useCitationsFocus = (entry: string): CitationsFocus | null =>
  useCitationsStore((state) => (state.focus !== null && state.focus.entry === entry ? state.focus : null))

/**
 * A marker click (or timeline row click): opens the disclosure and lights up
 * the row it leads to. `citationId = null` lights the collection header — used
 * by the research timeline rows that carry no single source.
 */
export const focusCitation = (entry: string, citationId: string | null = null) =>
  useCitationsStore.setState((state) => ({
    open: { ...state.open, [entry]: true },
    focus: { entry, citationId, at: Date.now() },
  }))

export const clearCitationsFocus = () => useCitationsStore.setState({ focus: null })
