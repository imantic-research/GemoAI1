import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  IconPanelLeftOutline16,
  IconBellOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { newChat } from '../../services/chat/store/index.js'
import { openPage, usePageNav } from '../../services/nav.js'
import { openNotifications, useNotifications } from '../../services/notifications/store.js'
import { useAuth } from '../../services/auth/store.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { AccountMenu } from '../auth/AccountMenu.js'
import { Tooltip } from '../base/Tooltip.js'
// v1.22.5：主导航图标原样复用展开侧栏的同一枚图形（用户命令：不造新图标、不动原有图形）
import { PluginsNavIcon } from './Sider.js'
import styles from './Sider.module.css'

/** 应用图标（与 PWA / AlphaWelcome 同源资产 —— 不新增图形） */
const RAIL_LOGO_SRC = new URL('../../assets/appicon-64.png', import.meta.url).href

/**
 * 收起态图标轨（v1.22.5 用户规格 «السايد بار لما يتسكر يصير مثل الصورة»）：
 * 窄轨图标导航 —— 参考图形状：顶部品牌 logo，中部圆形图标堆栈，底部头像/设置。
 *
 * 与旧版（两枚悬浮胶囊）的差异：
 *  - 一条真实的垂直图标轨，占据侧栏收起后的 66px 宽度，不再是浮在内容上的胶囊组；
 *  - 图标 100% 沿用项目既有图形（展开侧栏 / 底部导航同一族）——面板收起键、
 *    新对话、Plugins（Waypoints）、My Gemo（星芒化身）、通知（含未读徽标）、
 *    底部头像（点击开设置）——绝无自造图标；
 *  - 当前页面对应图标以实心圆底高亮（参考图首枚图标的圆形底样式）；
 *  - 每枚图标带 Tooltip；按压有轻微回弹；未读徽标与展开态同一视觉语言。
 */
export const CollapsedSider = () => {
  const t = useTranslate()
  const page = usePageNav((state) => state.page)
  const unread = useNotifications((state) => state.unread)
  const localAvatar = useSettings((state) => state.avatar)
  const authStatus = useAuth((state) => state.status)
  const authUser = useAuth((state) => state.user)
  const accountAnchor = useRef<HTMLButtonElement | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  // v1.42.0：AccountMenu 单实例（用户圈红的重复弹层根修）—— 图标轨只在收起态渲染
  // 菜单（展开态实例归 Sider）。收起位与 App 同源：useSettings.siderCollapsed；
  // 展开瞬间若菜单开着先关闭，避免切回收起态时残留悬空浮层。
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
      {/* 顶部品牌 logo（参考图首位的 Q 形标 —— 项目用自家应用图标，点击回会话页） */}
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
            <NewChatIcon />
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
            onClick={() => openNotifications()}
          >
            <span className={styles.railIconSlot}>
              <IconBellOutline16 />
              {unread > 0 ? (
                <span className={styles.railBadge}>{unread > 99 ? '99+' : unread}</span>
              ) : null}
            </span>
          </button>
        </Tooltip>
      </div>
      {/* v1.40.0 底部：登录态头像 → 账户菜单；未登录 → Sign in 打开登录卡 */}
      <div className={styles.railBottom}>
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
            {/* v1.42.0：只在收起态挂载 —— 恰好一个实例 */}
            {siderCollapsed ? (
              <AccountMenu open={accountOpen} onOpenChange={setAccountOpen} anchorRef={accountAnchor} />
            ) : null}
          </>
        ) : (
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
        )}
      </div>
    </nav>
  )
}
