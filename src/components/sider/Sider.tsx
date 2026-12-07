import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconBellOutline16,
  IconPanelLeftOutline16,
  IconSearchOutline16,
  IconSelectListOutline16,
  IconUserOutline16,
  IconWaypoints,
  NewChatIcon,
} from '../base/icons.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { openPage, usePageNav } from '../../services/nav.js'
import { useAuth } from '../../services/auth/store.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { AccountMenu } from '../auth/AccountMenu.js'
import { useRef, useState as useReactState } from 'react'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, removeSessions, useChatStore } from '../../services/chat/store/index.js'
import { SkeletonSessionList } from '../base/Skeleton.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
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
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { togglePalette } from '../palette/paletteState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

export const PluginsNavIcon = () => (
  <IconWaypoints className={styles.modeIcon} width={15} height={15} />
)

const SelectModeIcon = () => <IconSelectListOutline16 />

export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const storeReady = useChatStore((state) => state.ready)
  const unread = useNotifications((state) => state.unread)
  const bellBadge = unread
  const authStatus = useAuth((state) => state.status)
  const authUser = useAuth((state) => state.user)
  const localAvatar = useSettings((state) => state.avatar)
  const localName = useSettings((state) => state.displayName)
  const accountAnchor = useRef<HTMLButtonElement | null>(null)
  const [accountOpen, setAccountOpen] = useReactState(false)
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
  const exitSelect = () => {
    setSelecting(false)
    setSelected(new Set())
    setBulkConfirm(false)
  }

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
        {}
        <div className={styles.brand}>
          <span className={styles.appName}>{t('appName')}</span>
        </div>
        <div className={styles.topActions}>
          {}
          <IconButton
            size="m"
            icon={<IconSearchOutline16 />}
            tooltip={t('siderSearch')}
            tooltipPlacement="bottom"
            onClick={() => {
              togglePalette()
              closeMobileSider()
            }}
          />
          {}
          <IconButton
            size="m"
            icon={<SelectModeIcon />}
            tooltip={selecting ? t('selectExit') : t('selectChats')}
            tooltipPlacement="bottom"
            aria-pressed={selecting}
            onClick={() => (selecting ? exitSelect() : setSelecting(true))}
          />
          <IconButton
            size="m"
            icon={<IconPanelLeftOutline16 />}
            tooltip={t('collapseSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
          />
        </div>
      </div>
      {}
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      {}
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
        {}
        <div className={clsx(styles.historyMenu, styles.historyMenuOpen)}>
          <div>
            <div className={styles.listScroll}>
              <div className={styles.list}>
                {storeReady ? (
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>{t('siderRecents')}</div>
                    {recentSessions.map((session) => (
                      <SessionItem
                        key={session.id}
                        session={session}
                        active={session.id === activeId}
                        selecting={selecting}
                        selected={selected.has(session.id)}
                        onToggleSelect={toggleSelect}
                        onDelete={() => setDeleting(session)}
                      />
                    ))}
                  </div>
                ) : (
                  <SkeletonSessionList rows={4} />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      {}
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
          className={clsx(styles.settings, styles.notifyButton)}
          onClick={() => {
            openNotifications()
            closeMobileSider()
          }}
        >
          <span className={styles.settingsIcon}>
            <IconBellOutline16 />
            {bellBadge > 0 ? (
              <span className={styles.notifyBadge}>{bellBadge > 99 ? '99+' : bellBadge}</span>
            ) : null}
          </span>
          <span className={styles.settingsLabel}>{t('notificationCenterTitle')}</span>
        </button>
        {}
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
        ) : (
          <button
            type="button"
            className={clsx(styles.settings, styles.signInButton)}
            onClick={() => {
              openSignIn('signin')
              closeMobileSider()
            }}
          >
            <span className={styles.settingsIcon}>
              <IconUserOutline16 />
            </span>
            <span className={styles.settingsLabel}>{t('authSignInAction')}</span>
          </button>
        )}
      </div>
      {}
      {mobile || !siderCollapsed ? (
        <AccountMenu open={accountOpen} onOpenChange={setAccountOpen} anchorRef={accountAnchor} />
      ) : null}
      {}
      {deleting ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !deletePending) {
              setDeleting(null)
            }
          }}
        >
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{t('deleteSessionModalContentTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('deleteSessionWithFilesDescription')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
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
      {}
      {bulkConfirm ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !bulkPending) {
              setBulkConfirm(false)
            }
          }}
        >
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t('deleteSessionsBulkTitle', { count: String(selected.size) })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t('deleteSessionsBulkDescription', { count: String(selected.size) })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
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

export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
