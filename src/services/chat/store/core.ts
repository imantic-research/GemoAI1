import { create } from 'zustand'
import { createId } from '../../../utils/id.js'
import { toSessionSummary, type AssistantMessage, type Session, type SessionSummary } from '../types.js'
import * as db from '../db.js'
import type { ChatModel } from '../../api/types.js'
import { getActiveModelId } from '../../providers/store.js'
import { useSettings } from '../../settings.js'
import { captureRequestSnapshot } from '../requestSnapshot.js'
export const getModel = (): ChatModel => getActiveModelId()
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
export const toolCallHash = (name: string, args: string | undefined): string =>
  `${name}#${fnv1a(canonicalJson(parseArgsForHash(args)))}`
const parseArgsForHash = (raw: string | undefined): unknown => {
  if (!raw || !raw.trim()) {
    return {}
  }
  try {
    return JSON.parse(raw)
  } catch {
    return { _raw: raw }
  }
}

/* update-r6 (أمر «تحسن نضام كاش» — الجولة الثانية): 12 جلسة مقيمة في الذاكرة
   بدل 8 — التنقل بين المحادثات الحديثة يعود فوراً بلا إعادة قراءة من
   IndexedDB؛ الجلسة الواحدة كيلوبايتات معدودة فالحفظ رخيص والقراءة غالية. */
const SESSION_CACHE_LIMIT = 12
export const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  importingHistory: boolean
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  activeId: string | null
  streaming: Record<string, AbortController>
  streamPulses: Record<string, number>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
  streamPulses: {},
}))

export const { getState: get, setState: set } = useChatStore

export const noteStreamPulse = (sessionId: string) => {
  const now = Date.now()
  const previous = get().streamPulses[sessionId]
  if (previous !== undefined && now - previous < 400) {
    return
  }
  set((state) => ({ streamPulses: { ...state.streamPulses, [sessionId]: now } }))
}

export const clearStreamPulse = (sessionId: string) => {
  if (get().streamPulses[sessionId] === undefined) {
    return
  }
  set((state) => {
    const next = { ...state.streamPulses }
    delete next[sessionId]
    return { streamPulses: next }
  })
}
export const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

export const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

export const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

export const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt

export const sessionAccess = new Map<string, number>()
export const unsavedSessions = new Set<string>()
export const pendingFiles = new Map<string, db.StoredFile[]>()
export const deletingSessions = new Set<string>()
export const deletionTasks = new Set<Promise<boolean>>()
export const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
export let historyEpoch = 0
let initTask: Promise<void> | undefined
export const sessionLoads = new Map<string, { promise: Promise<void> }>()

export const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

export const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

export const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

/** إيقاع تحديث وقت الجلسة أثناء البث: القائمة الجانبية تبقى حية،
 *  لكن لا تُعاد ملخصات كل الجلسات وتُفرز≈60 مرة/ثانية لكل توكن. */
export const LIVE_UPDATED_AT_INTERVAL_MS = 1_000
const liveUpdatedAtBumps = new Map<string, number>()

export const updateReply = (sessionId: string, reply: AssistantMessage) => {
  const live = reply.status === 'pending' || reply.status === 'streaming'
  const now = Date.now()
  const bump =
    !live || now - (liveUpdatedAtBumps.get(sessionId) ?? 0) >= LIVE_UPDATED_AT_INTERVAL_MS
  if (bump) {
    liveUpdatedAtBumps.set(sessionId, now)
  }
  updateSession(sessionId, (session) => ({
    ...session,
    // الجولة 7: أول تحديث (ونهاية البث) يرفع updatedAt — والقائمة الجانبية
    // تبقى حية. أثناء البث نفسه يُقيَّد الرفع بالثانية الواحدة.
    updatedAt: bump ? now : session.updatedAt,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))
}
export const applyCodeBlockEdit = (oldCode: string, newCode: string): boolean => {
  if (!oldCode || oldCode === newCode) {
    return false
  }
  const state = get()
  for (const sessionId of Object.keys(state.sessionCache)) {
    if (state.streaming[sessionId]) {
      continue
    }
    const session = state.sessionCache[sessionId]
    if (!session) {
      continue
    }
    let touched = false
    const messages = session.messages.map((message) => {
      if (message.role !== 'assistant' || touched) {
        return message
      }
      const blocks = message.blocks.map((block) => {
        if (
          touched ||
          block.type !== 'text' ||
          typeof (block as { text?: string }).text !== 'string' ||
          !(block as { text: string }).text.includes(oldCode)
        ) {
          return block
        }
        touched = true
        return { ...block, text: (block as { text: string }).text.replace(oldCode, newCode) }
      })
      return touched ? { ...message, blocks: blocks as typeof message.blocks } : message
    })
    if (touched) {
      updateSession(sessionId, (current) => ({ ...current, messages }))
      persist(sessionId)
      return true
    }
  }
  return false
}
export const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}
export const createReply = (): AssistantMessage => {
  const { thinking } = useSettings.getState()
  const requestSnapshot = captureRequestSnapshot({ thinking })
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: getModel(),
    thinking,
    requestSnapshot,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}
export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

export const resetInitTask = () => {
  initTask = undefined
}
export const bumpHistoryEpoch = () => {
  historyEpoch += 1
}
export const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

export const replyWaiters = new Map<string, (status: AssistantMessage['status']) => void>()

export const waitForReply = (replyId: string): Promise<AssistantMessage['status']> =>
  new Promise((resolve) => {
    const existing = get().sessionCache
    for (const session of Object.values(existing)) {
      const found = session.messages.find((message) => message.id === replyId)
      if (found?.role === 'assistant' && found.status !== 'pending' && found.status !== 'streaming') {
        resolve(found.status)
        return
      }
    }
    replyWaiters.set(replyId, resolve)
  })

export const patchReplyBlock = (
  sessionId: string,
  messageId: string,
  blockId: string,
  patch: Record<string, unknown>
) => {
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) => {
      if (message.id !== messageId || message.role !== 'assistant') {
        return message
      }
      return {
        ...message,
        blocks: message.blocks.map((block) =>
          block.type === 'tool_step' || block.type === 'research_progress' || block.type === 'process_stage'
            ? block.id === blockId
              ? ({ ...block, ...patch } as typeof block)
              : block
            : block
        ),
      }
    }),
  }))
  persist(sessionId)
}
