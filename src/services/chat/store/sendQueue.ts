import { create } from 'zustand'
import { releaseDraftSnapshot, restoreDraftSnapshot, type Draft } from '../drafts.js'

type QueuedSendsState = {
  items: Record<string, number | undefined>
  snapshots: Record<string, Draft | undefined>
}

export const useQueuedSends = create<QueuedSendsState>(() => ({ items: {}, snapshots: {} }))

const queued = new Set<string>()
const snapshots = new Map<string, Draft>()

const mergeDraftSnapshots = (prev: Draft | undefined, next: Draft): Draft => {
  if (!prev) {
    return next
  }
  const seen = new Set(prev.attachments.map((item) => item.id))
  return {
    text: prev.text && next.text ? `${prev.text}\n${next.text}` : prev.text || next.text,
    attachments: [...prev.attachments, ...next.attachments.filter((item) => !seen.has(item.id))],
    skill: next.skill ?? prev.skill,
  }
}

export const enqueueQueuedSend = (sessionId: string, snapshot?: Draft): void => {
  queued.add(sessionId)
  const nextSnapshot = snapshot ? mergeDraftSnapshots(snapshots.get(sessionId), snapshot) : snapshots.get(sessionId)
  if (nextSnapshot) {
    snapshots.set(sessionId, nextSnapshot)
  }
  useQueuedSends.setState((state) => ({
    items: { ...state.items, [sessionId]: Date.now() },
    snapshots: nextSnapshot
      ? { ...state.snapshots, [sessionId]: nextSnapshot }
      : state.snapshots,
  }))
}

export const hasQueuedSend = (sessionId: string | null): boolean =>
  sessionId !== null && queued.has(sessionId)

export const getQueuedDraft = (sessionId: string | null): Draft | undefined =>
  sessionId !== null ? snapshots.get(sessionId) : undefined

let flushImpl: ((sessionId: string, snapshot?: Draft) => void) | null = null

export const setQueuedSendFlusher = (flush: (sessionId: string, snapshot?: Draft) => void): void => {
  flushImpl = flush
}

const clearQueueEntry = (sessionId: string): Draft | undefined => {
  queued.delete(sessionId)
  const snapshot = snapshots.get(sessionId)
  snapshots.delete(sessionId)
  useQueuedSends.setState((state) => {
    const items = { ...state.items }
    const nextSnapshots = { ...state.snapshots }
    delete items[sessionId]
    delete nextSnapshots[sessionId]
    return { items, snapshots: nextSnapshots }
  })
  return snapshot
}

export const dequeueQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  const snapshot = clearQueueEntry(sessionId)
  window.setTimeout(() => {
    try {
      flushImpl?.(sessionId, snapshot)
    } catch {
    }
  }, 120)
}

/** Move a queued message back into the live composer so the user can edit it cleanly. */
export const editQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  const snapshot = clearQueueEntry(sessionId)
  if (snapshot) {
    restoreDraftSnapshot(sessionId, snapshot)
  }
}

/** v3.8.1 — «إلغاء» رسالة في الطابور كان يعيد نصها إلى الصندوق تماماً كزر
 *  «تعديل» (الدالتان كانتا متطابقتين) فيضطر المستخدم لحذفها يدوياً. الآن
 *  الإلغاء يترك الرسالة ملغاة فعلاً ويحرر مرفقاتها، والتعديل وحده يعيدها. */
export const discardQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  const snapshot = clearQueueEntry(sessionId)
  if (snapshot) {
    releaseDraftSnapshot(snapshot, true)
  }
}
