import * as db from '../db.js'
import { backToChat, replacePath, setActiveSessionId } from '../../nav.js'
import { normalizeSession, selectVersion } from '../branches.js'
import { mergeStreamSnapshot } from '../streamSnapshot.js'
import { settleReply } from '../reply.js'
import { clearAllDrafts, clearDraft } from '../drafts.js'
import { forgetInteractiveCardsForMessages } from '../interactive.js'
import { maybeContinueInterruptedReply } from './interruptedReply.js'
import { clearToolSession } from '../../tools/toolRuntime.js'
import { discardQueuedSend } from './sendQueue.js'
import { clearSessionTrackedFiles } from '../../tools/fileTracker.js'
import { recordFeedback } from '../../usage/store.js'
import { clearSessionRecaps, deleteSessionRecap } from '../../memory/sessionMemory.js'
import type { SessionSummary } from '../types.js'
import type { Session } from '../types.js'
import {
  deletionTasks,
  deletingSessions,
  get,
  getSession,
  getStreamController,
  historyEpoch,
  bumpHistoryEpoch,
  initChat,
  persist,
  pendingFiles,
  resetInitTask,
  retrySaveSessions,
  sessionAccess,
  sessionLoads,
  set,
  sortSessions,
  titleRequests,
  touchSession,
  trimSessionCache,
  unsavedSessions,
  updateSession,
  waitForIdle,
} from './core.js'
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) => {
      if (m.role !== 'assistant') {
        return m
      }
      if (m.status === 'pending' || m.status === 'streaming') {
        return { ...settleReply(m, 'stopped', session.updatedAt), autoResume: true }
      }
      return m
    }),
  }
}
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      // A live streaming snapshot carries the newest partial reply (full
      // session writes only happen at settle). Merge it before settling the
      // interrupted reply so a reload restores the text the user saw.
      const snapshot = await db.loadStreamSnapshot(id).catch(() => undefined)
      const merged = mergeStreamSnapshot(stored, snapshot)
      const settled = settleInterrupted(normalizeSession(merged))
      if (snapshot && merged === stored) {
        // Stale snapshot (settled/missing/regenerated reply): drop it.
        void db.deleteStreamSnapshot(id).catch(() => undefined)
      }
      // الجولة 7: الملخص القديم لم يعد يعيد كتابة الجلسة المستعادة الأحدث (فقدان تحديث —
      // كان يرجّع عنواناً/وقتاً قديمين فوق الأحدث). المحتوى (رسائل/ملفات) يبقى من المخزن
      // دائماً؛ حقول الميتا فقط تأتي من المصدر الأحدث في الوقت.
      const fresherMeta =
        summary.updatedAt > settled.updatedAt
          ? { title: summary.title, updatedAt: summary.updatedAt }
          : { title: settled.title, updatedAt: settled.updatedAt }
      const session = { ...settled, ...fresherMeta }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
      maybeContinueInterruptedReply(id)
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    await Promise.all(deletionTasks)
    bumpHistoryEpoch()
    resetInitTask()
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    clearSessionRecaps()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    setActiveSessionId(null)
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}
export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
  // v0.7.0 (P1.11): الرابط يعود للمحادثة الرئيسية "/"
  setActiveSessionId(null)
  backToChat()
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
    // v0.7.0 (P1.11): كل جلسة لها رابطها /chat/:id (يستبدل الحالي — بلا إغراق التاريخ)
    setActiveSessionId(id)
    replacePath(`/chat/${id}`)
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

export const removeSession = (id: string): Promise<boolean> => {
  discardQueuedSend(id)
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

export const removeSessions = async (ids: string[]): Promise<number> => {
  if (get().importingHistory) {
    return 0
  }
  let deleted = 0
  for (const id of ids) {
    if (await removeSession(id)) {
      deleted += 1
    }
  }
  if (deleted > 0 && get().sessions.length === 0) {
    setActiveSessionId(null)
    replacePath('/')
  }
  return deleted
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    const sessionRecord = getSession(id)
    if (sessionRecord) {
      forgetInteractiveCardsForMessages(sessionRecord.messages.map((message) => message.id))
    }
    clearToolSession(id)
    deleteSessionRecap(id)
    // (v2) لا حالة اكتشاف لكل جلسة بعد الآن
    clearSessionTrackedFiles(id)
    const activeRemoved = get().activeId === id
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: activeRemoved ? null : state.activeId,
    }))
    if (activeRemoved) {
      setActiveSessionId(null)
      const pathname = typeof location === 'undefined' ? '/' : location.pathname
      if (pathname === '/' || pathname.startsWith('/chat/') || pathname.startsWith('/projects/')) {
        replacePath('/')
      }
    }
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()
export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

export const restoreCheckpoint = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (original) => {
    const idx = original.messages.findIndex((item) => item.id === messageId)
    if (idx < 0) {
      return original
    }
    if (original.rootMessageId === undefined) {
      // Legacy flat list without branch pointers: trim after the checkpoint message.
      if (idx === original.messages.length - 1) {
        return original
      }
      return {
        ...original,
        updatedAt: Date.now(),
        messages: original.messages.slice(0, idx + 1),
      }
    }
    const target = original.messages[idx]
    if (!target.selectedChildId) {
      return original
    }
    return {
      ...original,
      updatedAt: Date.now(),
      messages: original.messages.map((item) =>
        item.id === messageId ? { ...item, selectedChildId: undefined } : item
      ),
    }
  })
  persist(sessionId)
}

export const setMessageFeedback = (
  sessionId: string,
  messageId: string,
  feedback: 'up' | 'down' | undefined
) => {
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const target = session.messages.find((message) => message.id === messageId)
  if (!target || target.role !== 'assistant' || target.feedback === feedback) {
    return
  }
  updateSession(sessionId, (current) => ({
    ...current,
    messages: current.messages.map((message) =>
      message.id === messageId ? { ...message, feedback } : message
    ),
  }))
  persist(sessionId)
  if (feedback) {
    recordFeedback(feedback)
  }
}
