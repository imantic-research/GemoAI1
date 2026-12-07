import clsx from 'clsx'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  IconBellOutline16,
  IconChartOutline16,
  IconCheckOutline16,
  IconCloseFill14,
  IconServerOutline16,
  IconSparkOutline16,
  IconToastError16,
} from '../base/icons.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  clearNotifications,
  closeNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  removeNotification,
  resolveApproval,
  useNotifications,
  type AppNotification,
  type NotificationType,
} from '../../services/notifications/store.js'
import { setNotifyTaskCompletion, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Switch } from '../base/Switch.js'
import styles from './NotificationCenter.module.css'

/**
 * 通知中心（v1.40.0 重建）：标题 + All / Unread 分段切换 + 全部已读。
 * 列表按天分组（今天 / 昨天 / 更早），行内时间为相对时间，未读带圆点标识；
 * 长正文单行省略，点击展开。审批类通知内联批准 / 拒绝。
 * 侧边栏铃铛打开（store 控制开合）；未读数仍由 store.unread 提供铃铛角标。
 */

const typeIcon = (type: NotificationType) => {
  switch (type) {
    case 'task':
      return <IconCheckOutline16 />
    case 'provider':
      return <IconServerOutline16 />
    case 'approval':
      return <IconSparkOutline16 />
    case 'test':
      return <IconChartOutline16 />
    default:
      return <IconBellOutline16 />
  }
}

const typeLabelKey = (type: NotificationType): TranslationKey => {
  switch (type) {
    case 'task':
      return 'notificationTypeTask'
    case 'provider':
      return 'notificationTypeProvider'
    case 'approval':
      return 'notificationTypeApproval'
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

/** 相对时间：刚刚 / N 分钟前 / N 小时前，昨天只显示时间，更早回落到具体日期 */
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
  // 昨天只显示时间，避免与分组标题「昨天」重复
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

/** 按自然日分组：今天 / 昨天 / 更早（具体日期） */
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

/** 打开期间每 30 秒刷新一次相对时间 */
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

/** 交错入场上限：条目再多，最后一行也在 ~180ms 内落定 */
const STAGGER_MAX = 12

export const NotificationCenter = () => {
  const t = useTranslate()
  const open = useNotifications((state) => state.open)
  const items = useNotifications((state) => state.items)
  const unread = useNotifications((state) => state.unread)
  const [tab, setTab] = useState<NotificationTab>('all')
  const now = useNowTicker(open)
  if (!open) {
    return null
  }
  const visible = tab === 'unread' ? items.filter((item) => !item.read) : items
  const groups = groupByDay(visible, t)
  // 每个条目的入场地板：15ms 步进（index 封顶），切页（key=tab）时重新播入
  const staggerById = new Map<string, number>()
  visible.forEach((item, index) => staggerById.set(item.id, Math.min(index, STAGGER_MAX)))

  return (
    <Modal
      title={t('notificationCenterTitle')}
      closable
      className={styles.dialog}
      headerClassName={styles.dialogHeader}
      mainClassName={styles.dialogMain}
      onClose={closeNotifications}
    >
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
              {t(item.labelKey)}
              {item.value === 'unread' && unread > 0 ? (
                <span className={styles.segCount}>{unread}</span>
              ) : null}
            </button>
          ))}
        </div>
        <div className={styles.toolbarActions}>
          <Button
            variant="text"
            size="s"
            onClick={markAllNotificationsRead}
            disabled={unread === 0}
          >
            {t('notifyMarkAllRead')}
          </Button>
          <span className={styles.toolbarDivider} aria-hidden />
          <Button
            variant="text"
            size="s"
            onClick={clearNotifications}
            disabled={items.length === 0}
          >
            {t('notificationClearAll')}
          </Button>
        </div>
      </div>
      <div key={tab} className={styles.list}>
        {visible.length === 0 ? (
          <div className={styles.empty}>
            <span className={styles.emptyIcon}>
              <IconBellOutline16 />
            </span>
            <span className={styles.emptyTitle}>{t('notifyEmptyTitle')}</span>
            <span className={styles.emptyBody}>{t('notifyEmptyBody')}</span>
          </div>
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
    </Modal>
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
  // 长正文单行省略：点击行展开 / 收起（短正文不提供展开，避免无意义的 aria-expanded）
  const bodyRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useEffect(() => {
    if (!notification.body || expanded) {
      return
    }
    const el = bodyRef.current
    setClipped(el ? el.scrollWidth > el.clientWidth : false)
  }, [notification.body, expanded])

  const handleClick = () => {
    markNotificationRead(notification.id)
    if (bodyText && clipped) {
      setExpanded((value) => !value)
    }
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
      aria-expanded={bodyText && clipped ? expanded : undefined}
    >
      <span
        className={clsx(styles.unreadDot, notification.read && styles.unreadDotOff)}
        aria-hidden
      />
      <span
        className={clsx(
          styles.icon,
          notification.level === 'error' && styles.iconError,
          notification.level === 'success' && styles.iconSuccess
        )}
      >
        {notification.level === 'error' ? <IconToastError16 /> : typeIcon(notification.type)}
      </span>
      <div className={styles.itemBody}>
        <div className={styles.itemTitle}>
          <span className={styles.itemTag}>{t(typeLabelKey(notification.type))}</span>
          <span className={styles.itemTitleText}>
            {t(notification.title.key as TranslationKey, notification.title.params)}
          </span>
          <span className={styles.itemTime} title={fullTime}>
            {relative}
          </span>
        </div>
        {bodyText ? (
          <div
            ref={bodyRef}
            className={clsx(styles.itemText, expanded && styles.itemTextOpen)}
            title={clipped && !expanded ? bodyText : undefined}
          >
            {bodyText}
          </div>
        ) : null}
        {notification.approval ? (
          <div className={styles.approvalActions}>
            <Button
              variant="primary"
              size="s"
              onClick={(event) => {
                event.stopPropagation()
                resolveApproval(notification.id, true)
              }}
            >
              {t('notificationApprove')}
            </Button>
            <Button
              variant="outlined"
              size="s"
              onClick={(event) => {
                event.stopPropagation()
                resolveApproval(notification.id, false)
              }}
            >
              {t('notificationDeny')}
            </Button>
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
        <IconCloseFill14 />
      </button>
    </div>
  )
}
