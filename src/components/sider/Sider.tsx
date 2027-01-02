import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bell,
  LayoutGrid,
  Settings,
  SquarePen,
  UserRound,
} from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { openPage, usePageNav } from '../../services/nav.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { useAuth } from '../../services/auth/store.js'
import { signInAvailable } from '../../services/auth/firebase.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { AccountMenu } from '../auth/AccountMenu.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, removeSessions, useChatStore } from '../../services/chat/store/index.js'
import { SkeletonSessionList } from '../base/Skeleton.js'
import type { SessionSummary } from '../../services/chat/types.js'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.js'
import { showToast } from '../base/toastState.js'
import { openNotifications, useNotifications } from '../../services/notifications/store.js'
import { usePwaUpdate } from '../../services/pwa/updateState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

export const PluginsNavIcon = () => (
  <LayoutGrid className={styles.modeIcon} size={16} strokeWidth={1.6} aria-hidden />
)

/** Long histories render in pages: the list mounts only what is visible. */
const SESSION_PAGE_SIZE = 40

export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const storeReady = useChatStore((state) => state.ready)
  const unread = useNotifications((state) => state.unread)
  const updateAvailable = usePwaUpdate((state) => state.available)
  const bellBadge = unread + (updateAvailable ? 1 : 0)
  const authStatus = useAuth((state) => state.status)
  const authUser = useAuth((state) => state.user)
  const localAvatar = useSettings((state) => state.avatar)
  const localName = useSettings((state) => state.displayName)
  const accountAnchor = useRef<HTMLButtonElement | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const siderCollapsed = useSettings((state) => state.siderCollapsed)
  useEffect(() => {
    if (!mobile && siderCollapsed && accountOpen) {
      setAccountOpen(false)
    }
  }, [mobile, siderCollapsed, accountOpen])
  const accountName =
    authUser?.displayName?.trim() ||
    localName?.trim() ||
    authUser?.email?.split('@')[0] ||
    'Gemo'
  const accountPhoto = authUser?.photoURL || localAvatar
  const accountInitials = (accountName.slice(0, 2) || 'G').toUpperCase()
  const page = usePageNav((state) => state.page)
  const [now, setNow] = useState(Date.now)
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  const recentSessions = useMemo(() => groups.flatMap((group) => group.sessions), [groups])
  const [visibleCount, setVisibleCount] = useState(SESSION_PAGE_SIZE)
  const visibleSessions = useMemo(
    () => recentSessions.slice(0, visibleCount),
    [recentSessions, visibleCount]
  )
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkPending, setBulkPending] = useState(false)
  const [bulkConfirm, setBulkConfirm] = useState(false)
  const allSelected = sessions.length > 0 && sessions.every((session) => selected.has(session.id))
  const toggleSelect = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }
  const enterSelectWith = (id: string) => {
    setSelecting(true)
    setSelected(new Set([id]))
    setBulkConfirm(false)
  }
  const exitSelect = () => {
    setSelecting(false)
    setSelected(new Set())
    setBulkConfirm(false)
  }

  useEffect(() => {
    if (!selecting) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        exitSelect()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selecting])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.top}>
        <div className={styles.brand}>
          <span className={styles.appName}>{t('appName')}</span>
        </div>
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <SquarePen size={16} strokeWidth={1.6} aria-hidden />
        </span>
        {t('newChat')}
      </button>
      <div className={styles.navSection} role="navigation" aria-label={t('navMain')}>
        <button
          type="button"
          className={clsx(styles.navItem, page === 'plugins' && styles.navItemActive)}
          onClick={() => {
            openPage('plugins')
            closeMobileSider()
          }}
        >
          <span className={styles.navIcon}>
            <PluginsNavIcon />
          </span>
          <span className={styles.navLabel}>{t('navSkillsCenter')}</span>
        </button>
        <div className={clsx(styles.historyMenu, styles.historyMenuOpen)}>
          <div>
            <div className={styles.listScroll}>
              <div className={styles.list}>
                {storeReady ? (
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>{t('siderRecents')}</div>
                    {visibleSessions.map((session) => (
                      <SessionItem
                        key={session.id}
                        session={session}
                        active={session.id === activeId}
                        selecting={selecting}
                        selected={selected.has(session.id)}
                        onToggleSelect={toggleSelect}
                        onLongPress={enterSelectWith}
                        onDelete={() => setDeleting(session)}
                      />
                    ))}
                    {recentSessions.length > visibleSessions.length ? (
                      <button
                        type="button"
                        className={styles.showMore}
                        onClick={() => setVisibleCount((count) => count + SESSION_PAGE_SIZE)}
                      >
                        {t('siderShowMore', {
                          count: String(recentSessions.length - visibleSessions.length),
                        })}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <SkeletonSessionList rows={4} />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      {selecting ? (
        <div className={styles.selectBar} role="toolbar" aria-label={t('selectChats')}>
          <span className={styles.selectCount}>
            {t('selectCount', { count: String(selected.size) })}
          </span>
          <button
            type="button"
            className={styles.selectBtn}
            onClick={() =>
              setSelected(allSelected ? new Set() : new Set(sessions.map((session) => session.id)))
            }
          >
            {allSelected ? t('selectNone') : t('selectAll')}
          </button>
          <button
            type="button"
            className={clsx(styles.selectBtn, styles.selectBtnDanger)}
            disabled={selected.size === 0 || bulkPending}
            onClick={() => setBulkConfirm(true)}
          >
            {t('delete')}
          </button>
          <button type="button" className={styles.selectBtn} onClick={exitSelect}>
            {t('cancel')}
          </button>
        </div>
      ) : null}
      <div className={styles.bottom}>
        <button
          type="button"
          className={styles.settings}
          onClick={() => {
            openSettings('general')
            closeMobileSider()
          }}
        >
          <span className={styles.settingsIcon}>
            <Settings size={16} strokeWidth={1.6} aria-hidden />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
        <button
          type="button"
          className={clsx(styles.settings, styles.notifyButton)}
          onClick={(event) => {
            const r = event.currentTarget.getBoundingClientRect()
            openNotifications({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
            closeMobileSider()
          }}
        >
          <span className={styles.settingsIcon}>
            <Bell size={16} strokeWidth={1.6} aria-hidden />
            {bellBadge > 0 ? (
              <span className={styles.notifyBadge}>{bellBadge > 99 ? '99+' : bellBadge}</span>
            ) : null}
          </span>
          <span className={styles.settingsLabel}>{t('notificationCenterTitle')}</span>
        </button>
        {authStatus === 'signedIn' ? (
          <button
            type="button"
            ref={accountAnchor}
            className={clsx(styles.settings, styles.accountButton, accountOpen && styles.accountButtonOpen)}
            aria-haspopup="menu"
            aria-expanded={accountOpen}
            onClick={() => setAccountOpen((value) => !value)}
          >
            <span className={styles.settingsIcon}>
              {accountPhoto ? (
                <img className={styles.avatar} src={accountPhoto} alt={accountName} />
              ) : (
                <span className={styles.avatarInitials}>{accountInitials}</span>
              )}
            </span>
            <span className={styles.settingsLabel}>{accountName}</span>
          </button>
        ) : authStatus === 'loading' ? (
          <div className={clsx(styles.settings, styles.accountLoading)} aria-hidden>
            <span className={clsx(styles.settingsIcon, styles.accountLoadingDot)} />
            <span className={clsx(styles.settingsLabel, styles.accountLoadingLine)} />
          </div>
        ) : signInAvailable() ? (
          <button
            type="button"
            className={clsx(styles.settings, styles.signInButton)}
            onClick={() => {
              openSignIn('signin')
              closeMobileSider()
            }}
          >
            <span className={styles.settingsIcon}>
              <UserRound size={16} strokeWidth={1.6} aria-hidden />
            </span>
            <span className={styles.settingsLabel}>{t('authSignInAction')}</span>
          </button>
        ) : null}
      </div>
      {mobile || !siderCollapsed ? (
        <AccountMenu open={accountOpen} onOpenChange={setAccountOpen} anchorRef={accountAnchor} />
      ) : null}
      {deleting ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !deletePending) {
              setDeleting(null)
            }
          }}
        >
          <AlertDialogContent size="sm" className="max-w-[340px] gap-3 rounded-2xl p-5">
            <AlertDialogHeader className="gap-2 place-items-start text-left">
              <AlertDialogTitle>{t('deleteSessionModalContentTitle')}</AlertDialogTitle>
              <AlertDialogDescription className="text-[13px] leading-5">
                {t('deleteSessionWithFilesDescription')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="mx-0 mb-0 gap-2 rounded-none border-t-0 bg-transparent p-0">
              <AlertDialogCancel disabled={deletePending}>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {bulkConfirm ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !bulkPending) {
              setBulkConfirm(false)
            }
          }}
        >
          <AlertDialogContent size="sm" className="max-w-[340px] gap-3 rounded-2xl p-5">
            <AlertDialogHeader className="gap-2 place-items-start text-left">
              <AlertDialogTitle>
                {t('deleteSessionsBulkTitle', { count: String(selected.size) })}
              </AlertDialogTitle>
              <AlertDialogDescription className="text-[13px] leading-5">
                {t('deleteSessionsBulkDescription', { count: String(selected.size) })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="mx-0 mb-0 gap-2 rounded-none border-t-0 bg-transparent p-0">
              <AlertDialogCancel disabled={bulkPending}>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={bulkPending}
                onClick={async () => {
                  setBulkPending(true)
                  try {
                    const deleted = await removeSessions([...selected])
                    if (deleted > 0) {
                      showToast({
                        key: 'deleteSessionsBulkDone',
                        params: { count: String(deleted) },
                      })
                      exitSelect()
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setBulkPending(false)
                    setBulkConfirm(false)
                  }
                }}
              >
                {t('delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  )
}

const MOBILE_DRAWER_CLOSE_MS = 240
const SWIPE_CLOSE_THRESHOLD = 72
const SWIPE_VELOCITY_THRESHOLD = 0.45

/** Claude-style interactive mobile sidebar drawer: swipe toward the start edge to close. */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  const [rendered, setRendered] = useState(open)
  const [closing, setClosing] = useState(false)
  const [dragOffset, setDragOffset] = useState<number | null>(null)
  const gestureRef = useRef<{
    startX: number
    startY: number
    startTime: number
    lastOffset: number
    active: boolean
    locked: boolean
    isRtl: boolean
    width: number
  } | null>(null)

  useEffect(() => {
    if (open) {
      setRendered(true)
      setClosing(false)
      setDragOffset(null)
      return
    }
    if (!rendered) {
      return
    }
    const reduced =
      typeof document !== 'undefined' &&
      (document.body.classList.contains('motion-off') ||
        document.body.classList.contains('motion-reduced'))
    if (reduced) {
      setRendered(false)
      setClosing(false)
      setDragOffset(null)
      return
    }
    setClosing(true)
    const timer = window.setTimeout(() => {
      setRendered(false)
      setClosing(false)
      setDragOffset(null)
    }, MOBILE_DRAWER_CLOSE_MS)
    return () => window.clearTimeout(timer)
  }, [open, rendered])

  useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMobileSider()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const onTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0]
    if (!touch) return
    const isRtl =
      typeof document !== 'undefined' &&
      (document.documentElement.dir === 'rtl' ||
        getComputedStyle(document.body).direction === 'rtl')
    gestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: performance.now(),
      lastOffset: 0,
      active: false,
      locked: false,
      isRtl,
      width: event.currentTarget.offsetWidth || 280,
    }
  }

  const onTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const state = gestureRef.current
    const touch = event.touches[0]
    if (!state || !touch || state.locked) return
    const dx = touch.clientX - state.startX
    const dy = touch.clientY - state.startY
    if (!state.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        state.locked = true
        return
      }
      if (Math.abs(dx) < 8) {
        return
      }
      state.active = true
    }
    // Positive closeDelta means dragging toward the closing edge.
    const closeDelta = state.isRtl ? Math.max(0, dx) : Math.max(0, -dx)
    state.lastOffset = closeDelta
    setDragOffset(closeDelta)
  }

  const onTouchEnd = () => {
    const state = gestureRef.current
    gestureRef.current = null
    if (!state || !state.active) {
      setDragOffset(null)
      return
    }
    const elapsed = Math.max(1, performance.now() - state.startTime)
    const velocity = state.lastOffset / elapsed
    if (state.lastOffset > SWIPE_CLOSE_THRESHOLD || velocity > SWIPE_VELOCITY_THRESHOLD) {
      setDragOffset(null)
      closeMobileSider()
    } else {
      setDragOffset(null)
    }
  }

  if (!rendered) {
    return null
  }

  const isRtl =
    typeof document !== 'undefined' &&
    (document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl')
  const dragging = dragOffset !== null
  const drawerStyle = dragging
    ? {
        transform: `translate3d(${isRtl ? dragOffset : -dragOffset}px, 0, 0)`,
        transition: 'none',
        animation: 'none',
      }
    : undefined
  const progress = dragging
    ? Math.max(0, 1 - dragOffset / (gestureRef.current?.width || 280))
    : undefined
  const maskStyle =
    dragging && progress !== undefined
      ? { opacity: progress, transition: 'none', animation: 'none' }
      : undefined

  return (
    <>
      <div
        className={clsx(styles.drawerMask, closing && styles.drawerMaskClosing)}
        style={maskStyle}
        onClick={closeMobileSider}
        aria-hidden
      />
      <div
        className={clsx(styles.drawer, closing && styles.drawerClosing)}
        style={drawerStyle}
        role="dialog"
        aria-modal="true"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <Sider mobile />
      </div>
    </>
  )
}
