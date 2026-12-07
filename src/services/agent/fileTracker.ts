import { create } from 'zustand'

export type FileTrackOp = 'created' | 'modified' | 'deleted' | 'renamed'

export type TrackedFile = {
  name: string
  at: number
  op: FileTrackOp
  size?: number
  language?: string
  revisions?: { at: number; size?: number }[]
}

/** سقف سجل التعديلات لكل ملف — ذاكرة صغيرة وثابتة مهما طال العمل */
const MAX_REVISIONS = 20

type FileTrackerState = {
  bySession: Record<string, TrackedFile[]>
  liveTick: Record<string, number>
}

export const useFileTracker = create<FileTrackerState>(() => ({
  bySession: {},
  liveTick: {},
}))

const upsert = (sessionId: string, file: TrackedFile, revision?: { at: number; size?: number }) => {
  useFileTracker.setState((state) => {
    const list = [...(state.bySession[sessionId] ?? [])]
    const index = list.findIndex((item) => item.name === file.name)
    if (index >= 0) {
      const revisions = revision
        ? [...(list[index].revisions ?? []), revision].slice(-MAX_REVISIONS)
        : list[index].revisions
      list[index] = {
        ...list[index],
        ...file,
        name: file.name,
        ...(revisions ? { revisions } : {}),
      }
    } else {
      list.push(file)
    }
    list.sort((a, b) => b.at - a.at)
    return {
      bySession: { ...state.bySession, [sessionId]: list },
      liveTick: { ...state.liveTick, [sessionId]: (state.liveTick[sessionId] ?? 0) + 1 },
    }
  })
}

export const recordFileWrite = (
  sessionId: string,
  name: string,
  meta?: { size?: number; language?: string; at?: number }
): 'created' | 'modified' => {
  const existing = (useFileTracker.getState().bySession[sessionId] ?? []).some(
    (item) => item.name === name && item.op !== 'deleted'
  )
  const op: FileTrackOp = existing ? 'modified' : 'created'
  const at = meta?.at ?? Date.now()
  upsert(
    sessionId,
    {
      name,
      at,
      op,
      ...(meta?.size !== undefined ? { size: meta.size } : {}),
      ...(meta?.language ? { language: meta.language } : {}),
    },
    { at, ...(meta?.size !== undefined && meta.size !== null ? { size: meta.size } : {}) }
  )
  return op
}

export const revisionCount = (file: TrackedFile): number => file.revisions?.length ?? 0

export const recordFileDelete = (sessionId: string, name: string) => {
  upsert(sessionId, { name, at: Date.now(), op: 'deleted' })
}

export const recordFileMove = (sessionId: string, from: string, to: string, size?: number) => {
  upsert(sessionId, { name: from, at: Date.now(), op: 'deleted' })
  upsert(sessionId, { name: to, at: Date.now(), op: 'renamed', ...(size !== undefined ? { size } : {}) })
}

export const mergeWorkspaceListing = (
  sessionId: string,
  files: { name: string; size: number; modifiedAt: number }[]
) => {
  useFileTracker.setState((state) => {
    const list = [...(state.bySession[sessionId] ?? [])]
    const byName = new Map(list.map((item) => [item.name, item]))
    for (const file of files) {
      const existing = byName.get(file.name)
      if (!existing) {
        const tracked: TrackedFile = {
          name: file.name,
          at: file.modifiedAt,
          op: 'created',
          size: file.size,
        }
        list.push(tracked)
        byName.set(file.name, tracked)
      } else if (existing.op !== 'deleted') {
        const index = list.indexOf(existing)
        list[index] = {
          ...existing,
          size: file.size,
          at: file.modifiedAt,
        }
      }
    }
    const diskNames = new Set(files.map((file) => file.name))
    for (let index = 0; index < list.length; index += 1) {
      const item = list[index]!
      if (item.op !== 'deleted' && !diskNames.has(item.name)) {
        list[index] = { ...item, op: 'deleted' }
      }
    }
    list.sort((a, b) => b.at - a.at)
    return { bySession: { ...state.bySession, [sessionId]: list } }
  })
}

export const clearSessionTrackedFiles = (sessionId: string) => {
  useFileTracker.setState((state) => {
    if (!Object.hasOwn(state.bySession, sessionId) && !Object.hasOwn(state.liveTick, sessionId)) {
      return state
    }
    const bySession = { ...state.bySession }
    const liveTick = { ...state.liveTick }
    delete bySession[sessionId]
    delete liveTick[sessionId]
    return { bySession, liveTick }
  })
}

export const trackedFileCount = (sessionId: string): number =>
  (useFileTracker.getState().bySession[sessionId] ?? []).filter((item) => item.op !== 'deleted').length
