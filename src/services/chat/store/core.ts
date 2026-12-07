import { create } from 'zustand'
import { createId } from '../../../utils/id.js'
import { toSessionSummary, type AssistantMessage, type Session, type SessionSummary } from '../types.js'
import * as db from '../db.js'
import type { ChatModel } from '../../api/types.js'
import { getActiveModelId } from '../../providers/store.js'
import { useSettings } from '../../settings.js'
import { flushCheckpoints } from '../../agent/checkpoints.js'
// v1.18.4 Request Integrity: اللقطة الموحّدة تُلتقط لحظة إنشاء الطلب
import { captureRequestSnapshot } from '../requestSnapshot.js'
/** 默认模型：跟随当前激活服务商的选择 */
export const getModel = (): ChatModel => getActiveModelId()

// 防抖检查点的兜底冲刷：页面隐藏 / 卸载前把 running 现场落盘（恢复语义零损失）
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushCheckpoints()
    }
  })
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => flushCheckpoints())
  }
}
/** v9.6 规范化参数哈希（循环检测用）：键排序的 canonical JSON → FNV-1a。
 * 全量参数参与（不再截断前 200 字符）；键序无关，值序敏感。 */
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

/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
export const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
  /** v1.56.0：最后一次「真实到达」的流事件时间戳（会话 → epoch ms）。
   *  只由真实字节/阶段事件写入 —— 界面据此显示真实的静默时长，绝不伪造进度。 */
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

/** v1.56.0：记录一次真实流事件（节流 400ms，避免逐字重渲染）。 */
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
  a.updatedAt === b.updatedAt &&
  a.mode === b.mode

export const sessionAccess = new Map<string, number>()
export const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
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

export const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))
/**
 * v9.7.2 AI 编辑代码块落库（CodeBlock AI Edit 的持久化路径）：
 * 在已缓存会话里精确定位包含旧代码的文本块并替换（首个命中）。
 * 流式中的会话不动（并发写入风险）；命中即持久化并返回 true。
 */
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

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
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
/** 创建回复：深度思考跟随设置；联网研究只随显式请求（v1.2.2：意图检测入口已整体移除）。 */
export const createReply = (): AssistantMessage => {
  // v1.2.1：全局 zombie 开关已删；v1.2.2（根因修复·用户拍板）：关键词意图检测入口
  // 也整体移除 —— Agent 会话里「search / news / أخبار / اليوم」这类词曾自动点燃
  // 整场 Deep Research（3 个并行研究员 + 多阶段时间线），用户没要求搜索也被跑
  // —— 模式「自己变」违背预期，与 Engine Routing 的按钮锁定原则同一精神。
  // 联网研究的唯一合法入口：显式选择 —— @ 面板的 Deep Research 芯片 /
  // 手打 @deepresearch / @research / @web（searchRequested）。普通聊天
  // （含 Agent 会话）绝无自动联网研究；需要联网时由模型显式调用 web_search
  // 工具（工具块，非整场研究），或用户显式给指令。
  const { thinking } = useSettings.getState()
  // v1.18.4 Request Snapshot: تُلتقط مرة واحدة هنا — مصدر الحقيقة الوحيد
  // لدورة حياة الطلب (New/Continue/Retry/Resume). الرسالة تحمل العقد الكامل:
  // مزوّدها/موديلها/حالة تفكيرها/جهد الموديل نفسه، فلا يُقرأ إعداد حي بعدها.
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

/** v1.2.3（store 拆分）：跨模块重置 initTask 的唯一入口 —— ESM 导入绑定不可从外部赋值。 */
export const resetInitTask = () => {
  initTask = undefined
}
/** v1.2.3（store 拆分）：历史纪元自增的唯一入口（导入绑定不可从外部赋值）。 */
export const bumpHistoryEpoch = () => {
  historyEpoch += 1
}
/** 等所有回复的收尾（落盘）完成 */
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

/** 计划执行等待器：streamReply 收尾时按回复 id 通知 */
export const replyWaiters = new Map<string, (status: AssistantMessage['status']) => void>()

/** 等待某个回复结束（Plan Mode 逐步执行用） */
export const waitForReply = (replyId: string): Promise<AssistantMessage['status']> =>
  new Promise((resolve) => {
    const existing = get().sessionCache
    // 已经结束的回复直接返回当前状态
    for (const session of Object.values(existing)) {
      const found = session.messages.find((message) => message.id === replyId)
      if (found?.role === 'assistant' && found.status !== 'pending' && found.status !== 'streaming') {
        resolve(found.status)
        return
      }
    }
    replyWaiters.set(replyId, resolve)
  })

/** 更新某个回复里的单个块（Plan / Research 进度更新用），立即落盘 */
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
          block.type === 'agent_step' || block.type === 'research_step' || block.type === 'plan_step'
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
