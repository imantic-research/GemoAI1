import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  Bell,
  PanelLeftOpen,
  Settings,
  SquarePen,
  UserRound,
} from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { newChat } from '../../services/chat/store/index.js'
import { openPage, usePageNav } from '../../services/nav.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openNotifications, useNotifications } from '../../services/notifications/store.js'
import { usePwaUpdate } from '../../services/pwa/updateState.js'
import { useAuth } from '../../services/auth/store.js'
import { signInAvailable } from '../../services/auth/firebase.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { AccountMenu } from '../auth/AccountMenu.js'
import { Tooltip } from '../base/Tooltip.js'
import { PluginsNavIcon } from './Sider.js'
import styles from './Sider.module.css'

export const CollapsedSider = () => {
  const t = useTranslate()
  const page = usePageNav((state) => state.page)
  const unread = useNotifications((state) => state.unread)
  const updateAvailable = usePwaUpdate((state) => state.available)
  const bellBadge = unread + (updateAvailable ? 1 : 0)
  const localAvatar = useSettings((state) => state.avatar)
  const authStatus = useAuth((state) => state.status)
  const authUser = useAuth((state) => state.user)
  const accountAnchor = useRef<HTMLButtonElement | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const siderCollapsed = useSettings((state) => state.siderCollapsed)
  useEffect(() => {
    if (!siderCollapsed && accountOpen) {
      setAccountOpen(false)
    }
  }, [siderCollapsed, accountOpen])
  const accountName =
    authUser?.displayName?.trim() || authUser?.email?.split('@')[0] || 'Gemo'
  const accountPhoto = authUser?.photoURL || localAvatar
  return (
    <nav className={clsx(styles.rail, 'collapsed-enter')} aria-label={t('navMain')}>
      <div className={styles.railGroup}>
        <Tooltip content={t('expandSiderbarButton')}>
          <button
            type="button"
            className={styles.railBtn}
            aria-label={t('expandSiderbarButton')}
            onClick={() => setSiderCollapsed(false)}
          >
            <PanelLeftOpen size={17} strokeWidth={1.6} aria-hidden />
          </button>
        </Tooltip>
        <Tooltip content={t('newChat')}>
          <button
            type="button"
            className={clsx(styles.railBtn, page === 'chat' && styles.railBtnActive)}
            aria-label={t('newChat')}
            onClick={newChat}
          >
            <SquarePen size={17} strokeWidth={1.6} aria-hidden />
          </button>
        </Tooltip>
        <Tooltip content={t('navSkillsCenter')}>
          <button
            type="button"
            className={clsx(styles.railBtn, page === 'plugins' && styles.railBtnActive)}
            aria-label={t('navSkillsCenter')}
            onClick={() => openPage('plugins')}
          >
            <PluginsNavIcon />
          </button>
        </Tooltip>
        <Tooltip content={t('notificationCenterTitle')}>
          <button
            type="button"
            className={styles.railBtn}
            aria-label={t('notificationCenterTitle')}
            onClick={(event) => {
              const r = event.currentTarget.getBoundingClientRect()
              openNotifications({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
            }}
          >
            <span className={styles.railIconSlot}>
              <Bell size={17} strokeWidth={1.6} aria-hidden />
              {bellBadge > 0 ? (
                <span className={styles.railBadge}>{bellBadge > 99 ? '99+' : bellBadge}</span>
              ) : null}
            </span>
          </button>
        </Tooltip>
      </div>
      {}
      <div className={styles.railBottom}>
        {/* v3.8.1 — مدخل الإعدادات يعمل بلا حساب أيضاً (كان داخل قائمة الحساب فقط). */}
        <Tooltip content={t('settings')}>
          <button
            type="button"
            className={styles.railBtn}
            aria-label={t('settings')}
            onClick={() => openSettings('general')}
          >
            <Settings size={17} strokeWidth={1.6} aria-hidden />
          </button>
        </Tooltip>
        {authStatus === 'signedIn' ? (
          <>
            <Tooltip content={accountName}>
              <button
                type="button"
                ref={accountAnchor}
                className={styles.railBtn}
                aria-haspopup="menu"
                aria-expanded={accountOpen}
                aria-label={accountName}
                onClick={() => setAccountOpen((value) => !value)}
              >
                {accountPhoto ? (
                  <img className={styles.railAvatar} src={accountPhoto} alt={accountName} />
                ) : (
                  <span className={styles.railAvatarInitials}>{accountName.slice(0, 2).toUpperCase()}</span>
                )}
              </button>
            </Tooltip>
            {}
            {siderCollapsed ? (
              <AccountMenu open={accountOpen} onOpenChange={setAccountOpen} anchorRef={accountAnchor} />
            ) : null}
          </>
        ) : signInAvailable() ? (
          <Tooltip content={t('authSignInAction')}>
            <button
              type="button"
              className={styles.railBtn}
              aria-label={t('authSignInAction')}
              onClick={() => openSignIn('signin')}
            >
              <UserRound size={17} strokeWidth={1.6} aria-hidden />
            </button>
          </Tooltip>
        ) : null}
      </div>
    </nav>
  )
}
