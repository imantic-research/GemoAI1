import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bell,
  LayoutGrid,
  MessageCircleDashed,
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
import { closeMobileSider, openMobileSider, useMobileSider } from './mobileSiderState.js'
import {
  DRAWER_CLOSE_MS,
  DRAWER_SWIPE_CLOSE_THRESHOLD,
  clampProgress,
  computeDrawerWidth,
  computeRecentVelocity,
  computeSettleDurationMs,
  isInDrawerEdgeZone,
  progressFromDrag,
  resolveDrawerEndState,
  shouldClaimGestureDirection,
  translatePxFromProgress,
  type DrawerGestureMode,
  type DrawerVelocitySample,
} from './drawerGesture.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

export const PluginsNavIcon = () => (
  <LayoutGrid className={styles.modeIcon} size={17} strokeWidth={1.65} aria-hidden />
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
          <SquarePen size={17} strokeWidth={1.65} aria-hidden />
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
              <div className={clsx(styles.list, storeReady && visibleSessions.length === 0 && styles.listEmpty)}>
                {storeReady ? (
                  visibleSessions.length > 0 ? (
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
                    <div className={styles.emptyHistory} role="status">
                      <MessageCircleDashed
                        className={styles.emptyHistoryIcon}
                        size={26}
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      <span className={styles.emptyHistoryLabel}>{t('siderEmptyHistory')}</span>
                    </div>
                  )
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
            <Settings size={17} strokeWidth={1.65} aria-hidden />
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
            <Bell size={17} strokeWidth={1.65} aria-hidden />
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
              <UserRound size={17} strokeWidth={1.65} aria-hidden />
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

const MOBILE_DRAWER_CLOSE_MS = DRAWER_CLOSE_MS
const SWIPE_CLOSE_THRESHOLD = DRAWER_SWIPE_CLOSE_THRESHOLD
const DRAWER_OPEN_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const DRAWER_CLOSE_EASE = 'cubic-bezier(0.32, 0, 0.2, 1)'

const isDocumentRtl = (): boolean =>
  typeof document !== 'undefined' &&
  (document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl')

const isMotionReduced = (): boolean =>
  typeof document !== 'undefined' &&
  (document.body.classList.contains('motion-off') ||
    document.body.classList.contains('motion-reduced'))

const hasBlockingOverlay = (drawerEl: HTMLElement | null): boolean => {
  if (typeof document === 'undefined') return false
  const candidates = document.querySelectorAll(
    '[role="dialog"][aria-modal="true"], [role="alertdialog"], [role="menu"]'
  )
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i]
    if (drawerEl && (el === drawerEl || drawerEl.contains(el))) {
      continue
    }
    return true
  }
  return false
}

const isSwipeBlockedTarget = (
  target: EventTarget | null,
  fromEdge: boolean,
  isMouse: boolean
): boolean => {
  if (!(target instanceof Element)) return false
  if (
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="slider"], [data-no-drawer-swipe]'
    )
  ) {
    return true
  }
  if (isMouse && !fromEdge && target.closest('button, a, [role="button"], pre, code, p, li')) {
    return true
  }
  if (!fromEdge) {
    for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
      const style = getComputedStyle(el)
      if (
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        el.scrollWidth > el.clientWidth + 1
      ) {
        return true
      }
    }
  }
  return false
}

const readLiveProgress = (drawerEl: HTMLElement, width: number, isRtl: boolean, fallback: number) => {
  const safeWidth = Math.max(1, width)
  const raw = getComputedStyle(drawerEl).transform
  if (!raw || raw === 'none') {
    return fallback
  }
  try {
    const tx = new DOMMatrixReadOnly(raw).m41
    const closedTx = isRtl ? safeWidth : -safeWidth
    return clampProgress(1 - tx / closedTx)
  } catch {
    return fallback
  }
}

interface ActiveDrawerGesture {
  source: 'touch' | 'pointer'
  pointerId: number
  mode: DrawerGestureMode
  startX: number
  startY: number
  startProgress: number
  currentProgress: number
  width: number
  isRtl: boolean
  active: boolean
  locked: boolean
  samples: DrawerVelocitySample[]
}

/**
 * Claude/iOS-style interactive mobile sidebar drawer:
 * keeps the drawer mounted off-screen so pull-out (open) and push-in (close)
 * respond on the very first pixel with zero animation snap or flicker.
 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  const [closing, setClosing] = useState(false)
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const maskRef = useRef<HTMLDivElement | null>(null)
  const openRef = useRef(open)
  const timerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)
  const skipNextEffectRef = useRef(false)
  const suppressClickUntilRef = useRef(0)
  const gestureRef = useRef<ActiveDrawerGesture | null>(null)

  openRef.current = open

  const clearTimers = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  const applyFrame = (progress: number, isRtl: boolean, width: number) => {
    const drawer = drawerRef.current
    const mask = maskRef.current
    if (!drawer || !mask) return
    const clamped = clampProgress(progress)
    const tx = translatePxFromProgress(clamped, width, isRtl)
    drawer.style.visibility = 'visible'
    drawer.style.pointerEvents = 'none'
    drawer.style.transition = 'none'
    drawer.style.transform = `translate3d(${tx}px, 0, 0)`
    mask.style.visibility = 'visible'
    mask.style.pointerEvents = 'none'
    mask.style.transition = 'none'
    mask.style.opacity = String(clamped)
  }

  const hideImmediately = () => {
    const drawer = drawerRef.current
    const mask = maskRef.current
    if (drawer) {
      drawer.style.transition = 'none'
      drawer.style.removeProperty('transform')
      drawer.style.visibility = 'hidden'
      drawer.style.pointerEvents = 'none'
    }
    if (mask) {
      mask.style.transition = 'none'
      mask.style.opacity = '0'
      mask.style.visibility = 'hidden'
      mask.style.pointerEvents = 'none'
    }
    setClosing(false)
  }

  const settleTo = (targetOpen: boolean, fromProgress: number, isRtl: boolean, syncStore: boolean) => {
    clearTimers()
    const drawer = drawerRef.current
    const mask = maskRef.current
    if (!drawer || !mask) {
      if (syncStore && openRef.current !== targetOpen) {
        skipNextEffectRef.current = true
        if (targetOpen) openMobileSider()
        else closeMobileSider()
      }
      return
    }

    const reduced = isMotionReduced()
    const durationMs = reduced ? 0 : Math.min(MOBILE_DRAWER_CLOSE_MS + 40, computeSettleDurationMs(fromProgress, targetOpen))
    const easing = targetOpen ? DRAWER_OPEN_EASE : DRAWER_CLOSE_EASE

    drawer.style.visibility = 'visible'
    mask.style.visibility = 'visible'
    drawer.style.pointerEvents = targetOpen ? 'auto' : 'none'
    mask.style.pointerEvents = targetOpen ? 'auto' : 'none'

    if (durationMs > 0) {
      drawer.style.transition = `transform ${durationMs}ms ${easing}`
      mask.style.transition = `opacity ${durationMs}ms ${easing}`
    } else {
      drawer.style.transition = 'none'
      mask.style.transition = 'none'
    }

    drawer.style.transform = targetOpen
      ? 'translate3d(0, 0, 0)'
      : `translate3d(${isRtl ? '100%' : '-100%'}, 0, 0)`
    mask.style.opacity = targetOpen ? '1' : '0'
    setClosing(!targetOpen && durationMs > 0)

    if (syncStore && openRef.current !== targetOpen) {
      skipNextEffectRef.current = true
      if (targetOpen) {
        openMobileSider()
      } else {
        closeMobileSider()
      }
    }

    if (durationMs === 0) {
      if (!targetOpen) {
        hideImmediately()
      }
      return
    }

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (!targetOpen) {
        hideImmediately()
      } else {
        if (drawerRef.current) {
          drawerRef.current.style.transition = 'none'
          drawerRef.current.style.pointerEvents = 'auto'
        }
        if (maskRef.current) {
          maskRef.current.style.transition = 'none'
          maskRef.current.style.pointerEvents = 'auto'
        }
        setClosing(false)
      }
    }, durationMs)
  }

  // Sync programmatic open/close (menu tap, backdrop tap, Escape, nav click).
  useEffect(() => {
    const isRtl = isDocumentRtl()
    if (skipNextEffectRef.current) {
      skipNextEffectRef.current = false
      return
    }
    const drawer = drawerRef.current
    const mask = maskRef.current
    if (!drawer || !mask) return

    clearTimers()
    if (open) {
      setClosing(false)
      const reduced = isMotionReduced()
      const current = readLiveProgress(
        drawer,
        drawer.offsetWidth || computeDrawerWidth(window.innerWidth),
        isRtl,
        0
      )
      if (reduced) {
        drawer.style.visibility = 'visible'
        drawer.style.pointerEvents = 'auto'
        drawer.style.transition = 'none'
        drawer.style.transform = 'translate3d(0, 0, 0)'
        mask.style.visibility = 'visible'
        mask.style.pointerEvents = 'auto'
        mask.style.transition = 'none'
        mask.style.opacity = '1'
        return
      }
      if (current <= 0.01) {
        drawer.style.visibility = 'visible'
        drawer.style.transition = 'none'
        drawer.style.transform = `translate3d(${isRtl ? '100%' : '-100%'}, 0, 0)`
        mask.style.visibility = 'visible'
        mask.style.transition = 'none'
        mask.style.opacity = '0'
        // Ensure starting transform paints before animating open.
        void drawer.offsetWidth
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        settleTo(true, current, isRtl, false)
      })
    } else {
      const width = drawer.offsetWidth || computeDrawerWidth(window.innerWidth)
      const current = readLiveProgress(drawer, width, isRtl, 0)
      if (current <= 0.01) {
        hideImmediately()
      } else {
        settleTo(false, current, isRtl, false)
      }
    }
  }, [open])

  // Escape closes the drawer.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMobileSider()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  // Unified global swipe-to-open AND swipe-to-close gesture engine.
  useEffect(() => {
    const startGesture = (
      source: 'touch' | 'pointer',
      pointerId: number,
      clientX: number,
      clientY: number,
      target: EventTarget | null
    ) => {
      const drawer = drawerRef.current
      if (!drawer) return
      if (hasBlockingOverlay(drawer)) return

      const isRtl = isDocumentRtl()
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 390
      const width = drawer.offsetWidth || computeDrawerWidth(viewportWidth)
      const isHidden = drawer.style.visibility === 'hidden' || getComputedStyle(drawer).visibility === 'hidden'
      const liveProgress = isHidden && !openRef.current
        ? 0
        : readLiveProgress(drawer, width, isRtl, openRef.current ? 1 : 0)
      const mode: DrawerGestureMode = openRef.current || liveProgress > 0.15 ? 'close' : 'open'
      const fromEdge = isInDrawerEdgeZone(clientX, viewportWidth, isRtl)

      if (mode === 'open' && isSwipeBlockedTarget(target, fromEdge, source === 'pointer')) {
        return
      }
      if (
        mode === 'close' &&
        target instanceof Element &&
        target.closest('input, textarea, select, [role="slider"], [data-no-drawer-swipe]')
      ) {
        return
      }

      gestureRef.current = {
        source,
        pointerId,
        mode,
        startX: clientX,
        startY: clientY,
        startProgress: liveProgress,
        currentProgress: liveProgress,
        width,
        isRtl,
        active: false,
        locked: false,
        samples: [{ x: 0, t: performance.now() }],
      }
    }

    const moveGesture = (
      source: 'touch' | 'pointer',
      pointerId: number,
      clientX: number,
      clientY: number,
      cancelable: boolean,
      preventDefault: () => void
    ) => {
      const state = gestureRef.current
      if (!state || state.source !== source || state.pointerId !== pointerId || state.locked) {
        return
      }
      const dx = clientX - state.startX
      const dy = clientY - state.startY

      if (!state.active) {
        const decision = shouldClaimGestureDirection({
          dx,
          dy,
          mode: state.mode,
          isRtl: state.isRtl,
        })
        if (decision === 'scroll') {
          state.locked = true
          return
        }
        if (decision === 'pending') {
          return
        }
        state.active = true
        clearTimers()
        if (source === 'pointer') {
          window.getSelection()?.removeAllRanges()
        }
      }

      if (cancelable) {
        preventDefault()
      }

      const now = performance.now()
      const openDelta = state.isRtl ? -dx : dx
      state.samples.push({ x: openDelta, t: now })
      if (state.samples.length > 8) {
        state.samples.shift()
      }
      const progress = progressFromDrag({
        startProgress: state.startProgress,
        dx,
        width: state.width,
        isRtl: state.isRtl,
      })
      state.currentProgress = progress
      applyFrame(progress, state.isRtl, state.width)
    }

    const endGesture = (source: 'touch' | 'pointer', pointerId: number) => {
      const state = gestureRef.current
      if (!state || state.source !== source || state.pointerId !== pointerId) {
        return
      }
      gestureRef.current = null
      if (!state.active) {
        return
      }

      suppressClickUntilRef.current = performance.now() + 320
      const now = performance.now()
      const velocityPxPerMs = computeRecentVelocity(state.samples, now)
      const shouldOpen = resolveDrawerEndState({
        mode: state.mode,
        progress: state.currentProgress,
        velocityPxPerMs,
      })
      settleTo(shouldOpen, state.currentProgress, state.isRtl, true)
    }

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        gestureRef.current = null
        return
      }
      const touch = event.touches[0]
      startGesture('touch', touch.identifier, touch.clientX, touch.clientY, event.target)
    }

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return
      const touch = event.touches[0]
      moveGesture('touch', touch.identifier, touch.clientX, touch.clientY, event.cancelable, () =>
        event.preventDefault()
      )
    }

    const onTouchEnd = (event: TouchEvent) => {
      const touch = event.changedTouches[0]
      if (!touch) {
        gestureRef.current = null
        return
      }
      endGesture('touch', touch.identifier)
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.button !== 0) return
      startGesture('pointer', event.pointerId, event.clientX, event.clientY, event.target)
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      moveGesture('pointer', event.pointerId, event.clientX, event.clientY, event.cancelable, () =>
        event.preventDefault()
      )
    }

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      endGesture('pointer', event.pointerId)
    }

    const onClickCapture = (event: MouseEvent) => {
      if (performance.now() < suppressClickUntilRef.current) {
        suppressClickUntilRef.current = 0
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchEnd, { passive: true })
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    window.addEventListener('click', onClickCapture, true)

    return () => {
      clearTimers()
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchEnd)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      window.removeEventListener('click', onClickCapture, true)
    }
  }, [])

  // Keep references to the gesture threshold constant clear for readers & audits.
  void SWIPE_CLOSE_THRESHOLD

  return (
    <>
      <div
        ref={maskRef}
        className={clsx(styles.drawerMask, closing && styles.drawerMaskClosing)}
        onClick={closeMobileSider}
        aria-hidden
      />
      <div
        ref={drawerRef}
        className={clsx(styles.drawer, closing && styles.drawerClosing)}
        role={open ? 'dialog' : undefined}
        aria-modal={open ? true : undefined}
        aria-hidden={!open}
        inert={!open}
      >
        <Sider mobile />
      </div>
    </>
  )
}
