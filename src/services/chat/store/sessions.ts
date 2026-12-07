import * as db from '../db.js'
import { backToChat } from '../../nav.js'
import { normalizeSession, selectVersion } from '../branches.js'
import { settleReply } from '../reply.js'
import { clearAllDrafts, clearDraft } from '../drafts.js'
import { forgetInteractiveCardsForMessages } from '../interactive.js'
import { hasResumableCheckpoint } from '../../agent/checkpoints.js'
import { maybeAutoResume } from './autoResume.js'
import { clearAgentSession } from '../../agent/runtime.js'
import { clearToolDiscoverySession } from '../../agent/toolDiscovery.js'
import { discardQueuedSend } from './sendQueue.js'
import { clearSessionTrackedFiles } from '../../agent/fileTracker.js'
import { clearProjectContext } from '../../agent/projectContext.js'
import { deleteWorkspaceSession } from '../../agent/workspaceFsTools.js'
import { forgetZipImports } from '../../agent/workspaceImport.js'
import { recordFeedback } from '../../usage/store.js'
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
  sameSummary,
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
/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理；
 *  v1.9.0：打上 autoResume 标记 —— 该状态只可能在「标签页/页面死亡」时落盘
 *  （用户主动 Stop 会先同步落盘为 stopped，绝不命中这里），因此返回会话时
 *  引擎可以放心自动续跑（autoResume.ts 单一入口）。
 *  同时覆盖用户实测的另一半场景：离页前流断了、恢复层重试耗尽 → 回复已按
 *  error(network) 落盘 —— 回来只看到一张「Network Error / Retry」死牌。
 *  网络错误是瞬态故障，检查点又在（说明任务没完成）→ 返回该会话时同样自动续跑；
 *  用户不想要它，点一次 Stop 即落为 stopped（不再命中）。 */
const settleInterrupted = (session: Session): Session => {
  const hasCheckpoint = hasResumableCheckpoint(session.id)
  if (
    !session.messages.some((m, index) => {
      if (m.role !== 'assistant') {
        return false
      }
      if (m.status === 'pending' || m.status === 'streaming') {
        return true
      }
      return (
        index === session.messages.length - 1 &&
        m.status === 'error' &&
        m.error?.kind === 'network' &&
        hasCheckpoint
      )
    })
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m, index) => {
      if (m.role !== 'assistant') {
        return m
      }
      if (m.status === 'pending' || m.status === 'streaming') {
        return { ...settleReply(m, 'stopped', session.updatedAt), autoResume: true }
      }
      if (
        index === session.messages.length - 1 &&
        m.status === 'error' &&
        m.error?.kind === 'network' &&
        hasCheckpoint
      ) {
        return { ...m, autoResume: true }
      }
      return m
    }),
  }
}
/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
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
      const settled = settleInterrupted(normalizeSession(stored))
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
      maybeAutoResume(id)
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
/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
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
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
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
  backToChat()
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
    backToChat()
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

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  discardQueuedSend(id)
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

/**
 * 批量删除会话（侧栏多选）：逐个串行删除（IndexedDB 同源连接串行更稳），
 * 返回成功删除的数量；进行中导入会整体拒绝。
 */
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
    clearProjectContext(id)
    forgetZipImports(id)
    void deleteWorkspaceSession(id)
    const sessionRecord = getSession(id)
    if (sessionRecord) {
      forgetInteractiveCardsForMessages(sessionRecord.messages.map((message) => message.id))
    }
    clearAgentSession(id)
    clearToolDiscoverySession(id)
    clearSessionTrackedFiles(id)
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
      activeId: state.activeId === id ? null : state.activeId,
    }))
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
/** v1.0.2：会话引擎模式手动切换 —— Agent Mode 按钮开 / 关的落点。
 * 开 = 会话锁定 agent 引擎（完整智能体管线）；关 = 回到 chat（干净单轮聊天）。
 * 模式只随本按钮变，不做任何自动切换；写入即持久化，刷新后保持。 */
export const setSessionEngineMode = (sessionId: string, mode: 'chat' | 'agent' | 'auto') => {
  if (deletingSessions.has(sessionId) || !getSession(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => {
    if (session.mode === mode) {
      return session
    }
    if (mode === 'agent') {
      return { ...session, mode, agentId: 'gemo' }
    }
    if (mode === 'chat') {
      return { ...session, mode, agentId: undefined }
    }
    return { ...session, mode }
  })
  persist(sessionId)
}

/** v1.0.2：Plan 开关随会话持久化（刷新后按钮不再熄灭 —— 会话是按钮状态的真实源） */
export const setSessionPlanMode = (sessionId: string, plan: boolean) => {
  if (deletingSessions.has(sessionId) || !getSession(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => (session.plan === plan ? session : { ...session, plan }))
  persist(sessionId)
}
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

/** 回答评价：再次点击同一评价取消；设置时计入用量洞察的反馈统计 */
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
