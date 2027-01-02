import clsx from 'clsx'
import { useEffect, useState, type CSSProperties } from 'react'
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bell,
  CheckCheck,
  CheckCircle2,
  Server,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  clearNotifications,
  closeNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  removeNotification,
  useNotifications,
  type AppNotification,
  type NotificationType,
} from '../../services/notifications/store.js'
import { setNotifyTaskCompletion, useSettings } from '../../services/settings.js'
import { applyPwaUpdate, usePwaUpdate } from '../../services/pwa/updateState.js'
import { Modal } from '../base/Modal.js'
import { Switch } from '../base/Switch.js'
import styles from './NotificationCenter.module.css'

const typeIcon = (type: NotificationType) => {
  switch (type) {
    case 'task':
      return <CheckCircle2 size={16} strokeWidth={1.7} />
    case 'provider':
      return <Server size={16} strokeWidth={1.7} />
    case 'test':
      return <Activity size={16} strokeWidth={1.7} />
    default:
      return <Bell size={16} strokeWidth={1.7} />
  }
}

const typeLabelKey = (type: NotificationType): TranslationKey => {
  switch (type) {
    case 'task':
      return 'notificationTypeTask'
    case 'provider':
      return 'notificationTypeProvider'
    case 'test':
      return 'notificationTypeTest'
    default:
      return 'notificationTypeSystem'
  }
}

type NotificationTab = 'all' | 'unread'

const TABS: { value: NotificationTab; labelKey: TranslationKey }[] = [
  { value: 'all', labelKey: 'notifyTabAll' },
  { value: 'unread', labelKey: 'notifyTabUnread' },
]

type Translate = ReturnType<typeof useTranslate>

const formatRelativeTime = (at: number, now: number, t: Translate): string => {
  const target = new Date(at)
  const current = new Date(now)
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) {
    return t('notifyJustNow')
  }
  if (minutes < 60) {
    return t('notificationMinutesAgo', { count: minutes })
  }
  const yesterday = new Date(current)
  yesterday.setDate(current.getDate() - 1)
  if (target.toDateString() === current.toDateString()) {
    return t('notificationHoursAgo', { count: Math.floor(minutes / 60) })
  }
  if (target.toDateString() === yesterday.toDateString()) {
    return target.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  }
  return target.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

type NotificationGroup = { key: string; label: string; items: AppNotification[] }

const groupByDay = (items: AppNotification[], t: Translate): NotificationGroup[] => {
  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const groups: NotificationGroup[] = []
  for (const item of items) {
    const at = new Date(item.at)
    let key: string
    let label: string
    if (sameDay(at, now)) {
      key = 'today'
      label = t('notificationGroupToday')
    } else if (sameDay(at, yesterday)) {
      key = 'yesterday'
      label = t('notificationGroupYesterday')
    } else {
      key = at.toDateString()
      label = at.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
    }
    const last = groups.at(-1)
    if (last?.key === key) {
      last.items.push(item)
    } else {
      groups.push({ key, label, items: [item] })
    }
  }
  return groups
}

const useNowTicker = (active: boolean) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

const STAGGER_MAX = 12
const POPOVER_WIDTH = 320
const POPOVER_MAX_H = 360
const POPOVER_GAP = 10
const VIEWPORT_PAD = 12

const computePopoverStyle = (
  anchor: { top: number; bottom: number; left: number; right: number } | null
): CSSProperties | undefined => {
  if (typeof window === 'undefined' || window.innerWidth < 768 || !anchor) {
    return undefined
  }
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(POPOVER_WIDTH, vw - VIEWPORT_PAD * 2)
  const isRtl =
    document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl'
  let left = isRtl ? anchor.left - width - POPOVER_GAP : anchor.right + POPOVER_GAP
  if (left + width > vw - VIEWPORT_PAD) {
    left = Math.max(VIEWPORT_PAD, anchor.left - width - POPOVER_GAP)
  }
  if (left < VIEWPORT_PAD) {
    left = Math.min(Math.max(VIEWPORT_PAD, anchor.left), vw - width - VIEWPORT_PAD)
  }
  const maxHeight = Math.min(POPOVER_MAX_H, vh - VIEWPORT_PAD * 2)
  const bellMidY = (anchor.top + anchor.bottom) / 2
  if (bellMidY > vh * 0.55) {
    const bottom = Math.max(VIEWPORT_PAD, Math.min(vh - anchor.bottom, vh - maxHeight - VIEWPORT_PAD))
    return {
      position: 'fixed',
      left: Math.round(left),
      bottom: Math.round(bottom),
      width,
      maxHeight,
      transformOrigin: isRtl ? 'bottom right' : 'bottom left',
    }
  }
  const top = Math.max(VIEWPORT_PAD, Math.min(anchor.top - 8, vh - maxHeight - VIEWPORT_PAD))
  return {
    position: 'fixed',
    left: Math.round(left),
    top: Math.round(top),
    width,
    maxHeight,
    transformOrigin: isRtl ? 'top right' : 'top left',
  }
}

export type NotificationPreviewItem = {
  id: string
  type: NotificationType
  level?: 'info' | 'success' | 'error'
  titleText: string
  bodyText?: string
  at: number
  read: boolean
}

const NotificationBody = ({
  items,
  unread,
  updateAvailable,
  updateDeferred,
  updateUpdating,
  updateVersion,
  tab,
  setTab,
  now,
  onMarkAllRead,
  onClearAll,
  onMarkRead,
  onRemove,
  previewItems,
}: {
  items: AppNotification[]
  unread: number
  updateAvailable: boolean
  updateDeferred: boolean
  updateUpdating: boolean
  updateVersion: string | null
  tab: NotificationTab
  setTab: (next: NotificationTab) => void
  now: number
  onMarkAllRead: () => void
  onClearAll: () => void
  onMarkRead: (id: string) => void
  onRemove: (id: string) => void
  previewItems?: NotificationPreviewItem[]
}) => {
  const t = useTranslate()
  const isPreview = Boolean(previewItems)
  const visible = tab === 'unread' ? items.filter((item) => !item.read) : items
  const groups = groupByDay(visible, t)
  const staggerById = new Map<string, number>()
  visible.forEach((item, index) => staggerById.set(item.id, Math.min(index, STAGGER_MAX)))
  const totalUnread = unread + (updateAvailable ? 1 : 0)

  const visiblePreview = previewItems
    ? tab === 'unread'
      ? previewItems.filter((item) => !item.read)
      : previewItems
    : []

  return (
    <>
      <div className={styles.toolbar}>
        <div role="tablist" className={styles.segmented} aria-label={t('notificationCenterTitle')}>
          <span
            className={clsx(styles.segThumb, tab === 'unread' && styles.segThumbEnd)}
            aria-hidden
          />
          {TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={tab === item.value}
              className={clsx(styles.segTab, tab === item.value && styles.segTabActive)}
              onClick={() => setTab(item.value)}
            >
              <span>{t(item.labelKey)}</span>
              {item.value === 'unread' && totalUnread > 0 ? (
                <span className={styles.segCount}>{totalUnread}</span>
              ) : null}
            </button>
          ))}
        </div>
        <div className={styles.toolbarActions}>
          <button
            type="button"
            className={styles.toolIconBtn}
            title={t('notifyMarkAllRead')}
            aria-label={t('notifyMarkAllRead')}
            onClick={onMarkAllRead}
            disabled={unread === 0}
          >
            <CheckCheck size={15} strokeWidth={1.75} aria-hidden />
          </button>
          <button
            type="button"
            className={clsx(styles.toolIconBtn, styles.toolIconDanger)}
            title={t('notificationClearAll')}
            aria-label={t('notificationClearAll')}
            onClick={onClearAll}
            disabled={(isPreview ? previewItems?.length ?? 0 : items.length) === 0}
          >
            <Trash2 size={14} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      </div>

      <div key={tab} className={styles.list}>
        {updateAvailable ? (
          <div className={styles.updateCard}>
            <span className={clsx(styles.iconTile, styles.iconUpdate)} aria-hidden>
              <Sparkles size={15} strokeWidth={1.75} />
            </span>
            <div className={styles.itemBody}>
              <div className={styles.itemTitleRow}>
                <span className={styles.itemTitleText}>
                  {updateDeferred ? t('updateDeferredLabel') : t('updateAvailableLabel')}
                </span>
                {updateVersion ? (
                  <span className={styles.versionTag}>v{updateVersion.split('-')[0]}</span>
                ) : null}
              </div>
              <div className={styles.itemText}>{t('updateAvailableSub')}</div>
              {updateDeferred ? null : (
                <button
                  type="button"
                  className={styles.pillAction}
                  disabled={updateUpdating}
                  onClick={applyPwaUpdate}
                >
                  <span>{updateUpdating ? t('updateUpdatingAction') : t('updateNowAction')}</span>
                  <ArrowRight size={13} strokeWidth={1.9} className={styles.pillArrow} aria-hidden />
                </button>
              )}
            </div>
          </div>
        ) : null}

        {isPreview ? (
          visiblePreview.length === 0 && !updateAvailable ? (
            <EmptyNotifications t={t} />
          ) : (
            <section className={styles.group}>
              <div className={styles.groupHeader}>{t('notificationGroupToday')}</div>
              {visiblePreview.map((item, idx) => (
                <div
                  key={item.id}
                  className={clsx(styles.item, !item.read && styles.itemUnread)}
                  style={{ '--stagger': idx } as CSSProperties}
                  onClick={() => onMarkRead(item.id)}
                  role="button"
                  tabIndex={0}
                >
                  <span
                    className={clsx(
                      styles.iconTile,
                      item.level === 'error' && styles.iconError,
                      item.level === 'success' && styles.iconSuccess
                    )}
                    aria-hidden
                  >
                    {item.level === 'error' ? <AlertCircle size={16} strokeWidth={1.7} /> : typeIcon(item.type)}
                  </span>
                  <div className={styles.itemBody}>
                    <div className={styles.itemTitleRow}>
                      <span className={styles.itemTitleText} dir="auto">
                        {item.titleText}
                      </span>
                      {!item.read ? <span className={styles.unreadDot} aria-hidden /> : null}
                      <span className={styles.itemTime}>
                        {formatRelativeTime(item.at, now, t)}
                      </span>
                    </div>
                    {item.bodyText ? (
                      <div className={styles.itemText} dir="auto">
                        {item.bodyText}
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className={styles.remove}
                    aria-label={t('close')}
                    onClick={(event) => {
                      event.stopPropagation()
                      onRemove(item.id)
                    }}
                  >
                    <X size={13} strokeWidth={1.9} aria-hidden />
                  </button>
                </div>
              ))}
            </section>
          )
        ) : visible.length === 0 && !updateAvailable ? (
          <EmptyNotifications t={t} />
        ) : (
          groups.map((group) => (
            <section key={group.key} className={styles.group}>
              <div className={styles.groupHeader}>{group.label}</div>
              {group.items.map((item) => (
                <NotificationRow
                  key={item.id}
                  notification={item}
                  now={now}
                  stagger={staggerById.get(item.id) ?? 0}
                />
              ))}
            </section>
          ))
        )}
      </div>

      <div className={styles.footer}>
        <span className={styles.footerLabel}>{t('notificationTaskCompletionSetting')}</span>
        <TaskCompletionSwitch />
      </div>
    </>
  )
}

const EmptyNotifications = ({ t }: { t: Translate }) => (
  <div className={styles.empty}>
    <span className={styles.emptyIcon} aria-hidden>
      <Bell size={18} strokeWidth={1.6} />
    </span>
    <span className={styles.emptyTitle}>{t('notifyEmptyTitle')}</span>
    <span className={styles.emptyBody}>{t('notifyEmptyBody')}</span>
  </div>
)

export const NotificationCenter = () => {
  const t = useTranslate()
  const open = useNotifications((state) => state.open)
  const anchor = useNotifications((state) => state.anchor)
  const items = useNotifications((state) => state.items)
  const unread = useNotifications((state) => state.unread)
  const updateAvailable = usePwaUpdate((state) => state.available)
  const updateDeferred = usePwaUpdate((state) => state.deferred)
  const updateUpdating = usePwaUpdate((state) => state.updating)
  const updateVersion = usePwaUpdate((state) => state.remoteVersion)
  const [tab, setTab] = useState<NotificationTab>('all')
  const [, setResizeTick] = useState(0)
  const now = useNowTicker(open)

  useEffect(() => {
    if (!open) return
    const onResize = () => setResizeTick((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  if (!open) {
    return null
  }
  const popoverStyle = computePopoverStyle(anchor)

  return (
    <Modal
      title={t('notificationCenterTitle')}
      closable
      className={styles.dialog}
      overlayClassName={styles.overlay}
      headerClassName={styles.dialogHeader}
      mainClassName={styles.dialogMain}
      style={popoverStyle}
      onClose={closeNotifications}
    >
      <NotificationBody
        items={items}
        unread={unread}
        updateAvailable={updateAvailable}
        updateDeferred={updateDeferred}
        updateUpdating={updateUpdating}
        updateVersion={updateVersion}
        tab={tab}
        setTab={setTab}
        now={now}
        onMarkAllRead={markAllNotificationsRead}
        onClearAll={clearNotifications}
        onMarkRead={markNotificationRead}
        onRemove={removeNotification}
      />
    </Modal>
  )
}

/** Inline interactive preview for DesignHarness showcase (no modal portal). */
export const NotificationCenterPreview = ({
  initialItems,
  showUpdate = false,
}: {
  initialItems: NotificationPreviewItem[]
  showUpdate?: boolean
}) => {
  const t = useTranslate()
  const [items, setItems] = useState(initialItems)
  const [tab, setTab] = useState<NotificationTab>('all')
  const unread = items.filter((item) => !item.read).length

  return (
    <div className={clsx(styles.dialog, styles.previewCard)}>
      <div className={clsx(styles.dialogHeader, styles.previewHeader)}>
        <span className={styles.previewTitle}>{t('notificationCenterTitle')}</span>
        <button type="button" className={styles.toolIconBtn} aria-label={t('close')}>
          <X size={15} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      <div className={styles.dialogMain}>
        <NotificationBody
          items={[]}
          unread={unread}
          updateAvailable={showUpdate}
          updateDeferred={false}
          updateUpdating={false}
          updateVersion="3.9.2"
          tab={tab}
          setTab={setTab}
          now={Date.now()}
          previewItems={items}
          onMarkAllRead={() => setItems((prev) => prev.map((item) => ({ ...item, read: true })))}
          onClearAll={() => setItems([])}
          onMarkRead={(id) =>
            setItems((prev) => prev.map((item) => (item.id === id ? { ...item, read: true } : item)))
          }
          onRemove={(id) => setItems((prev) => prev.filter((item) => item.id !== id))}
        />
      </div>
    </div>
  )
}

const TaskCompletionSwitch = () => {
  const t = useTranslate()
  const enabled = useSettings((state) => state.notifyTaskCompletion)
  return (
    <Switch
      checked={enabled}
      onChange={setNotifyTaskCompletion}
      label={t('notificationTaskCompletionSetting')}
    />
  )
}

const NotificationRow = ({
  notification,
  now,
  stagger,
}: {
  notification: AppNotification
  now: number
  stagger: number
}) => {
  const t = useTranslate()
  const relative = formatRelativeTime(notification.at, now, t)
  const fullTime = new Date(notification.at).toLocaleString()
  const bodyText = notification.body
    ? t(notification.body.key as TranslationKey, notification.body.params)
    : null
  const handleClick = () => {
    markNotificationRead(notification.id)
  }

  return (
    <div
      className={clsx(styles.item, !notification.read && styles.itemUnread)}
      style={{ '--stagger': stagger } as CSSProperties}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          handleClick()
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`${t(typeLabelKey(notification.type))}: ${t(notification.title.key as TranslationKey, notification.title.params)}`}
    >
      <span
        className={clsx(
          styles.iconTile,
          notification.level === 'error' && styles.iconError,
          notification.level === 'success' && styles.iconSuccess
        )}
        aria-hidden
      >
        {notification.level === 'error' ? (
          <AlertCircle size={16} strokeWidth={1.7} />
        ) : (
          typeIcon(notification.type)
        )}
      </span>
      <div className={styles.itemBody}>
        <div className={styles.itemTitleRow}>
          <span className={styles.itemTitleText} dir="auto">
            {t(notification.title.key as TranslationKey, notification.title.params)}
          </span>
          {!notification.read ? <span className={styles.unreadDot} aria-hidden /> : null}
          <span className={styles.itemTime} title={fullTime}>
            {relative}
          </span>
        </div>
        {bodyText ? (
          <div className={styles.itemText} dir="auto">
            {bodyText}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className={styles.remove}
        aria-label={t('close')}
        onClick={(event) => {
          event.stopPropagation()
          removeNotification(notification.id)
        }}
      >
        <X size={13} strokeWidth={1.9} aria-hidden />
      </button>
    </div>
  )
}
