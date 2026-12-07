import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { browserNotificationsEnabled, notifyTaskCompletion } from '../settings.js'
import { translate, type TranslationKey } from '../../i18n/index.js'

export type NotificationType = 'task' | 'provider' | 'approval' | 'test' | 'system'

export type NotificationLevel = 'info' | 'success' | 'error'

export type AppNotification = {
  id: string
  type: NotificationType
  level: NotificationLevel
  title: TranslationPayload
  body: TranslationPayload | null
  at: number
  read: boolean
  dedupe?: string
  approval?: { resolve: (approved: boolean) => void }
  approvalContext?: { sessionId?: string; tool?: string; detail?: string }
}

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
  }
}

type NotificationState = {
  items: AppNotification[]
  unread: number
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
      }
    }
  }
}

export const notifyProviderError = (
  title: TranslationPayload,
  body: TranslationPayload | null,
  dedupe?: string
) => push({ type: 'provider', level: 'error', title, body, ...(dedupe ? { dedupe } : {}) })

export const notifyTestResult = (
  level: 'success' | 'error',
  title: TranslationPayload,
  body: TranslationPayload | null
) => push({ type: 'test', level, title, body })

export const notifySystem = (title: TranslationPayload, body: TranslationPayload | null) =>
  push({ type: 'system', level: 'info', title, body })

export const requestToolApproval = (
  title: TranslationPayload,
  body: TranslationPayload | null,
  timeoutMs = 60_000,
  signal?: AbortSignal,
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
    void notification
  })
  return promise
}

export const pendingApprovals = (): AppNotification[] =>
  getState().items.filter((entry) => entry.type === 'approval' && entry.approval)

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
