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
// v1.40.0：账户区重建 —— 登录态来自 Firebase（services/auth），未登录时
// 底部槽位显示「Sign in」，登录后显示头像 + 名称并弹出 Manus 风格账户卡
import { useAuth } from '../../services/auth/store.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { AccountMenu } from '../auth/AccountMenu.js'
import { useRef, useState as useReactState } from 'react'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { newChat, removeSession, removeSessions, useChatStore } from '../../services/chat/store/index.js'
import { SkeletonSessionList } from '../base/Skeleton.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
// v1.2.0：shadcn/ui AlertDialog（base）—— 删除确认弹层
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
// v1.54.0（用户规格 · 参考图 ChatGPT 侧栏）：顶排搜索图标 → 命令面板
import { togglePalette } from '../palette/paletteState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

/** v1.40.0（用户命令）：My Gemo 页面与导航整体移除 —— 主导航只剩 Skills Center
 *  （Plugins = Lucide Waypoints）。侧栏顶排的模式胶囊保持不动。 */

/** Skills Center 图标（v9.7.0 用户指定）：Lucide Waypoints —— 24 网格描线按导航尺寸渲染，
 *  与设置齿轮 / 会话图标同一细线语言，路径与比例保持 Lucide 原样不变形。
 *  v1.22.5：export —— 收起态图标轨（CollapsedSider）复用同一枚图标，不造新图形 */
export const PluginsNavIcon = () => (
  <IconWaypoints className={styles.modeIcon} width={15} height={15} />
)

/** 批量选择图标：项目图标族（勾选框 + 行） */
const SelectModeIcon = () => <IconSelectListOutline16 />

/** 展开的侧边栏（v9.0 统一空间）：模式胶囊（ChatGPT 同款）+ 新建对话 +
 * 主导航（Skills Center）+ 全部会话列表、底部通知与账户槽位。
 * v1.22.3（用户规格「في سايد بار نفس تصميم شات جيبتي في صور」）：模式选择器
 * 迁居顶排（Chat / Work ▾），发送框里的旧胶囊拆除。
 * v1.22.4（用户命令）：主导航两枚按钮回到列表上方原位（见 PluginsNavIcon 注释）。
 * v1.15.0（用户命令「زيل Chat history — 只留 Today + 会话」）：分区头与折叠态整体移除，
 * 会话列表直接平铺；分组仍由 groupSessions 真实时间生成（Today / Yesterday / 7 天内 / 按月）。
 * v1.10.0（用户命令）：任务队列从系统整体移除，铃铛徽标只统计未读通知。 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  // v9.6 Skeleton：IndexedDB 初始化期间显示与真实列表同构的骨架，不再闪空白
  const storeReady = useChatStore((state) => state.ready)
  const unread = useNotifications((state) => state.unread)
  // v1.10.0：任务队列整体移除（用户命令）—— 铃铛徽标只统计真实未读通知
  const bellBadge = unread
  // v1.40.0：账户区 —— Firebase 登录态与本地显示偏好合并
  const authStatus = useAuth((state) => state.status)
  const authUser = useAuth((state) => state.user)
  const localAvatar = useSettings((state) => state.avatar)
  const localName = useSettings((state) => state.displayName)
  const accountAnchor = useRef<HTMLButtonElement | null>(null)
  const [accountOpen, setAccountOpen] = useReactState(false)
  // v1.42.0：AccountMenu 单实例（用户圈红的重复弹层根修）—— App 把展开/收起两套
  // 侧栏常挂（CSS 透明度切换），此前两边都挂菜单。展开侧栏只在展开态（或移动端
  // 抽屉）渲染；收起态实例归 CollapsedSider。折叠瞬间若菜单开着先关闭，
  // 避免重新展开时菜单凭空复现。折叠位与 App 同源：useSettings.siderCollapsed。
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
  // v1.22.4：主导航激活态跟随当前页面（Skills Center 高亮）
  const page = usePageNav((state) => state.page)
  // v1.15.0（用户命令「زيل Chat history — 只留 Today + 会话」）：分区头与折叠态整体移除，
  // 会话列表直接平铺在主导航之下 —— 打开侧栏即见 «Today» 与其下会话（回到旧版形状）；
  // 分组仍由 groupSessions 真实时间生成（Today / Yesterday / 7 天内 / 按月）。
  const [now, setNow] = useState(Date.now)
  // v9.0：统一会话列表 —— 不再按模式过滤，chat/agent/auto 混排
  const groups = useMemo(() => groupSessions(sessions, now, t), [sessions, now, t])
  // v1.54.0（用户规格）：参考图是「Recents」一段平铺 —— 分组顺序保留，分组标题
  // 合并为一个 Recents 头（ChatGPT 侧栏同款），不再逐组插日期标题。
  const recentSessions = useMemo(() => groups.flatMap((group) => group.sessions), [groups])
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  // 批量选择模式：勾选 → 全选 → 批量删除（2026 批量管理）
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
        {/* v1.53.0（أمر المستخدم «شات وأجنت في محادثة واحدة بلا اختيار مسبق» +
            «في السلايدر تزيل تبع اختيار بين Work and Chat»）：حُذف مبدّل الوضع
            نهائيًّا — المحرك واحد والقرار من نص الطلب (engineRouting). الشعار
            وحده بقي، بنفس لغة الـ wordmark. */}
        <div className={styles.brand}>
          <span className={styles.appName}>{t('appName')}</span>
        </div>
        <div className={styles.topActions}>
          {/* v1.54.0（用户规格）：搜索图标（参考图顶排第一枚）—— 打开命令面板 */}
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
          {/* 批量选择入口：点一次进入勾选模式，再点退出 */}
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
      {/* 新建对话：永远在导航区之上（2026 规范 —— 与切换器时代同位） */}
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
      {/* v1.40.0 主导航：Skills Center —— 同一图标语言与激活态；会话列表在导航之下平铺。 */}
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
        {/* v1.15.0（用户命令）：«Chat history» 分区头已删 —— 会话列表直接平铺，
            只剩分组标题（Today / Yesterday / …）与其下会话；列表在 .listScroll 内
            独立滚动，不与导航、输入框或底部按钮竞争空间。 */}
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
      {/* 批量操作条：选中计数 + 全选 + 批量删除 + 退出（多选模式的常驻底栏） */}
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
        {/* v1.40.0 账户槽位：loading → 骨架占位（无闪变）；未登录 → Sign in（打开登录卡）；
            已登录 → 头像 + 名称，点击弹出 Manus 风格账户菜单。Settings 的入口从此处
            移入账户菜单，视觉不拥挤、动效一致。 */}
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
      {/* v1.42.0：只在展开态挂载（移动端抽屉不受折叠位影响）—— 恰好一个实例 */}
      {mobile || !siderCollapsed ? (
        <AccountMenu open={accountOpen} onOpenChange={setAccountOpen} anchorRef={accountAnchor} />
      ) : null}
      {/* v1.2.0：删除确认重建在 shadcn/ui AlertDialog（base）上 */}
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
      {/* 批量删除确认（多选模式） */}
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

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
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
