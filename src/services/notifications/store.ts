import { create } from 'zustand'
import { createId } from '../../utils/id.js'
// v1.48.1 Browser Notifications：系统级通知开关 + 非响应式翻译
import { browserNotificationsEnabled, notifyTaskCompletion } from '../settings.js'
import { translate, type TranslationKey } from '../../i18n/index.js'

/**
 * 通知中心：任务完成、服务商错误、工具审批、连通性测试与系统提醒。
 * 存 localStorage（最多保留 MAX 条），未读数供侧边栏铃铛展示。
 */

export type NotificationType = 'task' | 'provider' | 'approval' | 'test' | 'system'

export type NotificationLevel = 'info' | 'success' | 'error'

export type AppNotification = {
  id: string
  type: NotificationType
  level: NotificationLevel
  /** 文案 key + 参数，展示时按当前语言翻译 */
  title: TranslationPayload
  body: TranslationPayload | null
  at: number
  read: boolean
  /** 语义去重键：同一事件源在窗口内重复推送时被抑制（稳定标识，非随机 id） */
  dedupe?: string
  /** 审批类通知的待决动作；处理后置空 */
  approval?: { resolve: (approved: boolean) => void }
  /** v1.22.0 审批上下文：内联批准（时间线上的 Approve / Deny）按会话归属路由 */
  approvalContext?: { sessionId?: string; tool?: string; detail?: string }
}

/** 与 i18n 的 TranslationMessage 结构一致，这里单独声明避免循环依赖 */
export type TranslationPayload = { key: string; params?: Record<string, string | number> }

const STORAGE_KEY = 'chat-demo:notifications'
const MAX_NOTIFICATIONS = 200

const readStored = (): AppNotification[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const value = JSON.parse(raw) as AppNotification[]
    if (!Array.isArray(value)) {
      return []
    }
    return value.map((item) => ({
      ...item,
      // 存储里的审批动作不可恢复，重载后视为已处理
      approval: undefined,
      read: true,
    }))
  } catch {
    return []
  }
}

const writeStored = (items: AppNotification[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_NOTIFICATIONS)))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

type NotificationState = {
  items: AppNotification[]
  unread: number
  /** 通知中心面板开合状态 */
  open: boolean
}

const recount = (items: AppNotification[]) => items.filter((item) => !item.read).length

const stored = readStored()

export const useNotifications = create<NotificationState>(() => ({
  items: stored,
  unread: recount(stored),
  open: false,
}))

const { getState, setState } = useNotifications

/** v1.1.1 重复抑制窗口：同一语义事件（稳定 dedupe 键）在该窗口内只产生一条通知。
 *  “单个任务不得产生多条相同的完成通知” —— 任务完成 / 服务商错误等都携带
 *  稳定键；普通聊天活动根本不进通知系统（事件分类在调用方）。 */
const DEDUPE_WINDOW_MS = 5 * 60_000

const push = (
  notification: Omit<AppNotification, 'id' | 'at' | 'read'> & { at?: number }
): AppNotification => {
  const dedupe = notification.dedupe
  if (dedupe) {
    const now = notification.at ?? Date.now()
    const duplicate = getState().items.find(
      (item) => item.dedupe === dedupe && now - item.at < DEDUPE_WINDOW_MS
    )
    if (duplicate) {
      return duplicate
    }
  }
  const item: AppNotification = {
    id: createId(),
    at: notification.at ?? Date.now(),
    read: false,
    ...notification,
  }
  setState((state) => {
    const items = [item, ...state.items].slice(0, MAX_NOTIFICATIONS)
    writeStored(items)
    return { items, unread: recount(items) }
  })
  return item
}

/** 任务完成：回答结束（含标题）。事件资格（v1.1.1）：智能体任务（会话或本轮含智能体工作块）
 *  无论前后台都推送 —— 「任务完成」是有意义的系统事件；普通长对话仅在后台时提醒
 *  （前台聊天不打扰），几秒小问答永不提醒。需设置允许。
 *  v1.1.1 重复抑制：dedupe 参数携带稳定事件键（如 `task-done:{replyId}`）——
 *  同一回复重复落定不产生第二条完成通知；不同任务各自通知。
 *  v1.48.1 Browser Notifications：开启浏览器通知且标签页在后台时，同时发一条
 *  系统级 Notification（权限已在设置开启时申请；无权限则静默跳过）。 */
export const notifyTaskDone = (
  title: TranslationPayload,
  body: TranslationPayload | null,
  dedupe?: string,
  foregroundEligible = false
) => {
  if (!notifyTaskCompletion()) {
    return
  }
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  if (hidden || foregroundEligible) {
    push({ type: 'task', level: 'success', title, body, ...(dedupe ? { dedupe } : {}) })
    // v1.48.1：系统级通知（仅后台标签 —— 前台时应用内通知中心已可见）
    if (hidden && browserNotificationsEnabled()) {
      try {
        const text = (payload: TranslationPayload | null): string =>
          payload ? translate(payload.key as TranslationKey, payload.params) : ''
        const notification = new Notification(text(title), {
          body: text(body),
          ...(dedupe ? { tag: dedupe } : {}),
        })
        notification.onclick = () => {
          window.focus()
          notification.close()
        }
      } catch {
        // 通知通道故障不影响应用内通知中心
      }
    }
  }
}

/** 服务商错误：请求失败、Key 失效、限流等（同一错误类型窗口内去重） */
export const notifyProviderError = (
  title: TranslationPayload,
  body: TranslationPayload | null,
  dedupe?: string
) => push({ type: 'provider', level: 'error', title, body, ...(dedupe ? { dedupe } : {}) })

/** 连通性测试、模型发现等结果 */
export const notifyTestResult = (
  level: 'success' | 'error',
  title: TranslationPayload,
  body: TranslationPayload | null
) => push({ type: 'test', level, title, body })

/** 系统提醒：集成变更、模型列表更新等 */
export const notifySystem = (title: TranslationPayload, body: TranslationPayload | null) =>
  push({ type: 'system', level: 'info', title, body })

/**
 * 工具审批请求：发出通知并等待用户批准或拒绝。
 * 超时（默认 60s）视为拒绝。返回 Promise<boolean>。
 */
export const requestToolApproval = (
  title: TranslationPayload,
  body: TranslationPayload | null,
  timeoutMs = 60_000,
  // v1.6.0（根修 M2）：signal 关联 —— 会话停止 / 生成中止时立即以 false 结算，
  // 旧实现悬空等待最长 60s（回复一直转圈），且迟到的「批准」会把已停止的
  // 运行复活到执行门内。signal 先行中止时直接拒绝不发通知。
  signal?: AbortSignal,
  // v1.22.0：审批上下文（会话 + 工具 + 人类可读描述）—— 时间线内联批准的
  // 路由依据。旧行为只进铃铛通知：时间线行「Waiting for your approval」
  // 没有任何批准/拒绝按钮，普通用户无路可走（实测死锁 48 秒+）。
  context?: { sessionId?: string; tool?: string; detail?: string }
): Promise<boolean> => {
  if (signal?.aborted) {
    return Promise.resolve(false)
  }
  let timer = 0
  const promise = new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (approved: boolean) => {
      if (settled) {
        return
      }
      settled = true
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(approved)
    }
    const onAbort = () => settle(false)
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = window.setTimeout(() => settle(false), timeoutMs)
    const notification = push({
      type: 'approval',
      level: 'info',
      title,
      body,
      approval: { resolve: settle },
      ...(context ? { approvalContext: context } : {}),
    })
    // 页面关闭等极端情况下由 timer 兜底拒绝
    void notification
  })
  return promise
}

/**
 * v1.53.0 (توحيد Tool approval): الطابور الواحد لكل الموافقات المعلّقة.
 * قبل هذا الإصدار كان للموافقات سطحان منفصلان (جرس الإشعارات + منتقي
 * الصلاحيات في صندوق الإرسال) وكلاهما يقرأ حالته بنفسه. الآن هذا المُصدَّر
 * هو القراءة الوحيدة: الجرس وقائمة "قيد الموافقة" في صندوق الإرسال يعرضان
 * نفس العناصر من نفس المخزن، والقرار يمرّ عبر resolveApproval نفسها.
 */
export const pendingApprovals = (): AppNotification[] =>
  getState().items.filter((entry) => entry.type === 'approval' && entry.approval)

/** 处理审批：通知批准 / 拒绝，并触发原 Promise */
export const resolveApproval = (id: string, approved: boolean) => {
  const item = getState().items.find((entry) => entry.id === id)
  item?.approval?.resolve(approved)
  setState((state) => {
    const items = state.items.map((entry) =>
      entry.id === id ? { ...entry, approval: undefined, read: true } : entry
    )
    writeStored(items)
    return { items, unread: recount(items) }
  })
}

export const markNotificationRead = (id: string) => {
  setState((state) => {
    const items = state.items.map((entry) => (entry.id === id ? { ...entry, read: true } : entry))
    writeStored(items)
    return { items, unread: recount(items) }
  })
}

export const markAllNotificationsRead = () => {
  setState((state) => {
    const items = state.items.map((entry) => ({ ...entry, read: true }))
    writeStored(items)
    return { items, unread: 0 }
  })
}

export const clearNotifications = () => {
  // 未决的审批一并拒绝
  for (const item of getState().items) {
    item.approval?.resolve(false)
  }
  setState({ items: [], unread: 0 })
  writeStored([])
}

export const removeNotification = (id: string) => {
  const item = getState().items.find((entry) => entry.id === id)
  item?.approval?.resolve(false)
  setState((state) => {
    const items = state.items.filter((entry) => entry.id !== id)
    writeStored(items)
    return { items, unread: recount(items) }
  })
}

export const openNotifications = () => setState({ open: true })

export const closeNotifications = () => setState({ open: false })
