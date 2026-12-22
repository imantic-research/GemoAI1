import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { browserNotificationsEnabled, notifyTaskCompletion } from '../settings.js'
import { translate, type TranslationKey } from '../../i18n/index.js'

export type NotificationType = 'task' | 'provider' | 'test' | 'system'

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
    const value = JSON.parse(raw) as Array<AppNotification | { type: 'approval' }>
    if (!Array.isArray(value)) {
      return []
    }
    return value
      .filter((item): item is AppNotification => item.type !== 'approval')
      .map((item) => ({ ...item, read: true }))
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

export type NotificationAnchor = {
  top: number
  bottom: number
  left: number
  right: number
}

type NotificationState = {
  items: AppNotification[]
  unread: number
  open: boolean
  anchor: NotificationAnchor | null
}

const recount = (items: AppNotification[]) => items.filter((item) => !item.read).length

const stored = readStored()

export const useNotifications = create<NotificationState>(() => ({
  items: stored,
  unread: recount(stored),
  open: false,
  anchor: null,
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
          dir: 'auto',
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
  setState({ items: [], unread: 0 })
  writeStored([])
}

export const removeNotification = (id: string) => {
  setState((state) => {
    const items = state.items.filter((entry) => entry.id !== id)
    writeStored(items)
    return { items, unread: recount(items) }
  })
}

export const openNotifications = (anchor?: NotificationAnchor | null) =>
  setState({ open: true, anchor: anchor ?? null })

export const closeNotifications = () => setState({ open: false, anchor: null })
