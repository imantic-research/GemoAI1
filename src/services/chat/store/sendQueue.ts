import { create } from 'zustand'

type QueuedSendsState = {
  items: Record<string, number | undefined>
}

export const useQueuedSends = create<QueuedSendsState>(() => ({ items: {} }))

const queued = new Set<string>()

export const enqueueQueuedSend = (sessionId: string): void => {
  queued.add(sessionId)
  useQueuedSends.setState((state) => ({ items: { ...state.items, [sessionId]: Date.now() } }))
}

export const hasQueuedSend = (sessionId: string | null): boolean =>
  sessionId !== null && queued.has(sessionId)

let flushImpl: ((sessionId: string) => void) | null = null

export const setQueuedSendFlusher = (flush: (sessionId: string) => void): void => {
  flushImpl = flush
}

export const dequeueQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  queued.delete(sessionId)
  useQueuedSends.setState((state) => {
    const items = { ...state.items }
    delete items[sessionId]
    return { items }
  })
  window.setTimeout(() => {
    try {
      flushImpl?.(sessionId)
    } catch {
    }
  }, 120)
}

export const discardQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  queued.delete(sessionId)
  useQueuedSends.setState((state) => {
    const items = { ...state.items }
    delete items[sessionId]
    return { items }
  })
}
