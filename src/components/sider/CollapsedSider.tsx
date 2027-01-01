import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  IconPanelLeftOutline16,
  IconBellOutline16,
  IconSettingsOutline16,
  MessageCircleIcon,
} from '../base/icons.js'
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

const RAIL_LOGO_SRC = new URL('../../assets/appicon-64.png', import.meta.url).href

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
      {}
      <button
        type="button"
        className={styles.railLogo}
        aria-label={t('navMain')}
        onClick={() => openPage('chat')}
      >
        <img src={RAIL_LOGO_SRC} alt="" draggable={false} />
      </button>
      <div className={styles.railGroup}>
        <Tooltip content={t('expandSiderbarButton')}>
          <button
            type="button"
            className={styles.railBtn}
            aria-label={t('expandSiderbarButton')}
            onClick={() => setSiderCollapsed(false)}
          >
            <IconPanelLeftOutline16 />
          </button>
        </Tooltip>
        <Tooltip content={t('newChat')}>
          <button
            type="button"
            className={clsx(styles.railBtn, page === 'chat' && styles.railBtnActive)}
            aria-label={t('newChat')}
            onClick={newChat}
          >
            <MessageCircleIcon />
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
              <IconBellOutline16 />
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
            <IconSettingsOutline16 />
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
              <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="8" cy="5.4" r="2.7" />
                <path d="M2.9 13.6c.8-2.4 2.7-3.8 5.1-3.8 2.4 0 4.3 1.4 5.1 3.8" />
              </svg>
            </button>
          </Tooltip>
        ) : null}
      </div>
    </nav>
  )
}
