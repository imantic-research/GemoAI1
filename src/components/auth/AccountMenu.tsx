import clsx from 'clsx'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
// v1.48.2（用户命令 «صلح ايقوناتها جيب مكتبه حديثه»）：账户弹层行图标全部换成
// lucide-react 现代图标库 —— 手绘 SVG 全部退役（与设置弹窗 / 欢迎页同一家族）。
import {
  UserRound,
  Settings as SettingsIcon,
  Brain,
  CircleHelp,
  LogOut,
} from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useAuth, signOutFromGemo } from '../../services/auth/store.js'
// v1.47.0：每日图像额度行（5 张/天）—— 与 Usage / 管线同一真源
import { imageQuotaView, useImageQuota } from '../../services/chat/imageQuota.js'
import { openSettings } from '../settings/settingsDialogState.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
} from '../base/anchored.js'
import styles from './AccountMenu.module.css'

/**
 * Account menu (v1.42.0 rebuild) — Claude/Manus-style popup for the bottom-left
 * account slot: identity header (avatar + name + muted email), one compact
 * daily-usage line with a thin progress bar (hidden entirely when the quota
 * fetch fails), then a divider and action rows with DISTINCT 16px icons.
 * Opens above the anchor with an 8px gap, flips below when there is no headroom,
 * closes on Escape / outside click. Each action keeps its original behavior.
 */

type Quota = {
  used: number
  limit: number
}

const initialsOf = (name: string | null, email: string | null): string => {
  const source = (name ?? '').trim() || (email ?? '').split('@')[0] || 'G'
  const parts = source.split(/[\s._-]+/).filter(Boolean)
  const letters = parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}` : source.slice(0, 2)
  return letters.toUpperCase()
}

const formatTokens = (value: number): string => {
  if (value >= 1000) {
    return `${(value / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })}K`
  }
  return value.toLocaleString('en-US')
}

const Row = ({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  danger?: boolean
  onClick: () => void
}) => (
  <button
    type="button"
    role="menuitem"
    className={clsx(styles.row, danger && styles.rowDanger)}
    onClick={onClick}
  >
    <span className={styles.rowIcon} aria-hidden>{icon}</span>
    <span className={styles.rowLabel}>{label}</span>
  </button>
)

/**
 * v1.48.2：行图标 = lucide-react（16px / 1.8 描线，与设置弹窗导航同一视觉语言）。
 * 旧版手绘 UserCircle/Gear/Brain/Help/Exit SVG 从根删除 —— 一处真源，不造第二套图形。
 */
const AccountRowIcon = UserRound
const SettingsRowIcon = SettingsIcon
const MemoryRowIcon = Brain
const HelpRowIcon = CircleHelp
const ExitRowIcon = LogOut

export const AccountMenu = ({
  open,
  onOpenChange,
  anchorRef,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: React.RefObject<HTMLButtonElement | null>
}) => {
  const t = useTranslate()
  const user = useAuth((state) => state.user)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'top' as Side,
    align: 'start',
    offset: 8,
    maxHeight: 420,
  })
  useDismiss(open, [anchorRef, floatingRef], () => onOpenChange(false))
  // Today's real usage from the Worker (GET /v1/quota with the Firebase token).
  // v1.48.3（用户命令 «في سلايدر لما انقر علي تبع حسابي كيف تخرب لما تفتح شوفها
  // و صلح بي دقه»）：打开即破的根因修复 —— quota 是异步取回的，旧版菜单先按
  // 「无 quota」渲染，数据 300ms 后到达时整块 usage 突然插入，菜单高度跳变、
  // ResizeObserver 重测导致整个浮层再定位 —— 视觉上「一打开就散架」。
  // 修复：打开即渲染同高度的骨架占位（ shimmer 标题 + 底条），数据到达后原位
  // 原高度替换 —— 菜单高度从第一帧起就是最终高度，零跳移；仅当 fetch 失败时
  // 占位块才平滑塌缩（grid-rows 过渡），不再无声跳变。
  const [quota, setQuota] = useState<Quota | null>(null)
  const [quotaState, setQuotaState] = useState<'loading' | 'ready' | 'hidden'>('loading')
  // v1.47.0：每日图像额度 —— 本地真源（生成成功后自动刷新）
  const imageQuota = useImageQuota(imageQuotaView)
  useEffect(() => {
    if (!open) {
      setQuota(null)
      setQuotaState('loading')
      return
    }
    let cancelled = false
    const load = async () => {
      const token = (await import('../../services/auth/store.js')).currentToken()
      if (!token) {
        if (!cancelled) setQuotaState('hidden')
        return
      }
      try {
        const response = await fetch('/v1/quota', {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!response.ok) throw new Error('quota unavailable')
        const body = (await response.json()) as { quota?: Quota }
        if (cancelled) return
        if (body.quota) {
          setQuota(body.quota)
          setQuotaState('ready')
        } else {
          setQuotaState('hidden')
        }
      } catch {
        if (!cancelled) setQuotaState('hidden')
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [open])
  // The hook flips the card below the anchor when there is no headroom above;
  // the entry animation origin follows (scale up from the anchor-facing corner).
  const [aboveAnchor, setAboveAnchor] = useState(true)
  useLayoutEffect(() => {
    if (!open || !position) return
    const anchor = anchorRef.current
    const floating = floatingRef.current
    if (!anchor || !floating) return
    setAboveAnchor(floating.getBoundingClientRect().top + 1 <= anchor.getBoundingClientRect().top)
  }, [open, position, anchorRef, floatingRef])

  if (!open || !user) return null

  return createPortal(
    <div
      ref={(node) => {
        floatingRef.current = node
      }}
      className={clsx(styles.menu, !aboveAnchor && styles.menuBelow)}
      style={anchoredFloatingStyle(position)}
      role="menu"
      aria-label={t('accountMenuLabel')}
    >
      <div className={styles.identity}>
        {user.photoURL ? (
          <img className={styles.avatar} src={user.photoURL} alt="" />
        ) : (
          <span className={clsx(styles.avatar, styles.avatarInitials)}>
            {initialsOf(user.displayName, user.email)}
          </span>
        )}
        <div className={styles.identityText}>
          <div className={styles.name}>{user.displayName?.trim() || user.email?.split('@')[0] || 'Gemo'}</div>
          {user.email ? <div className={styles.email}>{user.email}</div> : null}
        </div>
      </div>

      {/* v1.48.3：quota 块恒挂载（同高骨架占位）—— 打开第一帧即最终高度，
          数据到达原位替换；失败时平滑塌缩，不再打开后突然插入/抽走。 */}
      <div
        className={clsx(styles.usageShell, quotaState === 'hidden' && styles.usageShellCollapsed)}
        aria-hidden={quotaState !== 'ready'}
      >
        <div className={styles.usageShellInner}>
          {quotaState === 'ready' && quota ? (
            <div className={styles.usage}>
              {/* v1.46.0（用户命令 «نعرض فقط كم استهلاك من 100% بي انمشين»）：
                  头部只显示百分比；原始 used/limit 退到 hover 提示（不占视觉焦点）。 */}
              <div className={styles.usageHead}>
                <span className={styles.usageTitle}>{t('accountDailyUsage')}</span>
                <span
                  className={styles.usageValue}
                  title={`${formatTokens(quota.used)} / ${formatTokens(quota.limit)}`}
                >
                  {Math.min(100, Math.max(0, (quota.used / Math.max(1, quota.limit)) * 100)).toFixed(0)}%
                </span>
              </div>
              <div
                className={styles.usageBar}
                role="progressbar"
                aria-valuenow={quota.used}
                aria-valuemin={0}
                aria-valuemax={quota.limit}
              >
                <span
                  className={styles.usageFill}
                  style={{
                    width: `${Math.min(100, Math.max(0.5, (quota.used / Math.max(1, quota.limit)) * 100))}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <div className={styles.usage}>
              <div className={styles.usageHead}>
                <span className={clsx(styles.usageTitle, styles.usageSkeletonText)} />
                <span className={clsx(styles.usageValue, styles.usageSkeletonText, styles.usageSkeletonValue)} />
              </div>
              <div className={styles.usageBar}>
                <span className={clsx(styles.usageFill, styles.usageSkeletonBar)} style={{ width: '100%' }} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* v1.47.0：每日图像额度（5 张/天）—— 细进度条 + x/5 文案（quota 用尽变警示色） */}
      <div className={styles.usage}>
        <div className={styles.usageHead}>
          <span className={styles.usageTitle}>{t('accountImageUsage')}</span>
          <span
            className={clsx(styles.usageValue, imageQuota.used >= imageQuota.limit && styles.usageValueFull)}
          >
            {t('accountImageUsageMeter', { used: imageQuota.used, limit: imageQuota.limit })}
          </span>
        </div>
        <div
          className={styles.usageBar}
          role="meter"
          aria-valuemin={0}
          aria-valuemax={imageQuota.limit}
          aria-valuenow={imageQuota.used}
          aria-label={t('accountImageUsageMeter', { used: imageQuota.used, limit: imageQuota.limit })}
          title={t('accountImageUsageNote')}
        >
          <span
            className={clsx(styles.usageFill, imageQuota.used >= imageQuota.limit && styles.usageFillFull)}
            style={{
              width: `${Math.max(0.5, (imageQuota.used / Math.max(1, imageQuota.limit)) * 100)}%`,
            }}
          />
        </div>
      </div>

      <div className={styles.divider} role="separator" />

      <div className={styles.rows}>
        <Row icon={<AccountRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuAccount')} onClick={() => { openSettings('profile'); onOpenChange(false) }} />
        <Row icon={<SettingsRowIcon size={16} strokeWidth={1.8} />} label={t('settings')} onClick={() => { openSettings('general'); onOpenChange(false) }} />
        <Row icon={<MemoryRowIcon size={16} strokeWidth={1.8} />} label={t('memoryTitle')} onClick={() => { openSettings('memory'); onOpenChange(false) }} />
        <Row icon={<HelpRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuHelp')} onClick={() => { window.open('https://discord.gg/W8QMXE7jf', '_blank', 'noopener'); onOpenChange(false) }} />
        <Row icon={<ExitRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuSignOut')} danger onClick={() => { onOpenChange(false); void signOutFromGemo() }} />
      </div>
    </div>,
    document.body,
  )
}
