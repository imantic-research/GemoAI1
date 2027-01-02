import clsx from 'clsx'
import { deviceHeaders } from '../../services/auth/deviceCredential.js'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  UserRound,
  Settings as SettingsIcon,
  CircleHelp,
  LogOut,
} from '../base/lucideMood.js'
import { Bell } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useAuth, signOutFromGemo, currentToken } from '../../services/auth/store.js'
import { openPage } from '../../services/nav.js'
import { openNotifications, useNotifications } from '../../services/notifications/store.js'
import { usePwaUpdate } from '../../services/pwa/updateState.js'
import {
  applyServerDailyLimit,
  formatTokenCount,
  useDailyLimit,
  useUsageRenewCountdown,
} from '../../services/usage/store.js'
import { openSettings } from '../settings/settingsDialogState.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
} from '../base/anchored.js'
import styles from './AccountMenu.module.css'

/**
 * v2.9 (أوامر المستخدم: «غيره تضهر بي ساعات 5 و تمشي و تنزل» و «صلح ايقونه
 * memory غالطه فيه») — نافذة الحساب من الجذور:
 *
 * 1) v3.0 — الاستخدام اليومي صار الحد اليومي الكلاودي (10M توكن/يوم، بأسلوب
 *    Google AI Studio): يُعرض المتبقي (مثل 9.4M) مع شريط ونسبة تقدم وعدّاد
 *    تجدد حي حتى منتصف الليل UTC — من D1 عبر /v1/quota، ويعمل لوضع الضيف
 *    أيضاً (بلا تسجيل دخول) لأن الووركر يعرّف الضيف من الـIP.
 * 2) قسم حصة الصور أُزيل كلياً مع ميزة توليد الصور.
 * 3) v3.0 (أمر «هذه ايقونه و اسمها brain»): أيقونة Memory صارت دماغ
 *    Lucide الرسمي (brain — نفس الـ SVG المرسل حرفياً) بعد أن كانت
 *    cpu-chip، موحدة مع عمود الإعدادات وقائمة الحساب.
 */

type QuotaBody = {
  daily?: {
    planLabel?: unknown
    usedTokens?: unknown
    limitTokens?: unknown
    remainingTokens?: unknown
    percentRemaining?: unknown
    resetsInSeconds?: unknown
    resetAt?: unknown
  }
  window?: {
    usedSeconds?: unknown
    limitSeconds?: unknown
    remainingSeconds?: unknown
  }
  resetsInSeconds?: unknown
}

const initialsOf = (name: string | null, email: string | null): string => {
  const source = (name ?? '').trim() || (email ?? '').split('@')[0] || 'G'
  const parts = source.split(/[\s._-]+/).filter(Boolean)
  const letters = parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}` : source.slice(0, 2)
  return letters.toUpperCase()
}

const Row = ({
  icon,
  label,
  badge,
  danger,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  badge?: number
  danger?: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}) => (
  <button
    type="button"
    role="menuitem"
    className={clsx(styles.row, danger && styles.rowDanger)}
    onClick={onClick}
  >
    <span className={styles.rowIcon} aria-hidden>{icon}</span>
    <span className={styles.rowLabel}>{label}</span>
    {badge && badge > 0 ? (
      <span className={styles.rowBadge}>{badge > 99 ? '99+' : badge}</span>
    ) : null}
  </button>
)

const AccountRowIcon = UserRound
const SettingsRowIcon = SettingsIcon
const NotificationsRowIcon = Bell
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
  const unread = useNotifications((state) => state.unread)
  const updateAvailable = usePwaUpdate((state) => state.available)
  const bellBadge = unread + (updateAvailable ? 1 : 0)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'top' as Side,
    align: 'start',
    offset: 8,
    maxHeight: 380,
  })
  useDismiss(open, [anchorRef, floatingRef], () => onOpenChange(false))
  // v3.0 — الحد اليومي الكلاودي من الـWorker (GET /v1/quota؛ وضع الضيف مقبول).
  const dailyLimit = useDailyLimit()
  const [windowState, setWindowState] = useState<'loading' | 'ready' | 'hidden'>('loading')
  // العدّ التنازلي الحي حتى تجدد الحد (من resetsInSeconds على السيرفر)
  const renewCountdown = useUsageRenewCountdown()
  useEffect(() => {
    if (!open) {
      setWindowState('loading')
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const token = currentToken()
        const response = await fetch('/v1/quota', {
          headers: { ...deviceHeaders(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        })
        if (!response.ok) throw new Error('quota unavailable')
        const body = (await response.json()) as QuotaBody
        if (cancelled) return
        applyServerDailyLimit(body.daily)
        setWindowState(body.daily ? 'ready' : 'hidden')
      } catch {
        if (!cancelled) setWindowState('hidden')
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

  const remainingRatio = Math.max(0, Math.min(100, dailyLimit.percentRemaining))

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

      {}
      <div
        className={clsx(styles.usageShell, windowState === 'hidden' && styles.usageShellCollapsed)}
        aria-hidden={windowState !== 'ready'}
      >
        <div className={styles.usageShellInner}>
          {windowState === 'ready' ? (
            <div className={styles.usage}>
              {}
              <div className={styles.usageHead}>
                <span className={styles.usageTitle}>{t('accountDailyUsage')}</span>
                <span
                  className={styles.usageValue}
                  title={t('accountDailyLimitNote', {
                    tokens: formatTokenCount(dailyLimit.limitTokens),
                  })}
                >
                  {t('accountDailyLimitLeft', {
                    tokens: formatTokenCount(dailyLimit.remainingTokens),
                  })}
                </span>
              </div>
              <div
                className={styles.usageBar}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={dailyLimit.limitTokens}
                aria-valuenow={dailyLimit.remainingTokens}
              >
                <span
                  className={styles.usageFill}
                  style={{
                    width: `${Math.min(100, Math.max(0.5, remainingRatio))}%`,
                  }}
                />
              </div>
              {/* v3.0 — «Renews in 7h 12m»: حتى يتجدد الحد اليومي من جديد */}
              <div className={styles.usageRenew}>
                {t('accountUsageRenew', { time: renewCountdown })}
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

      <div className={styles.divider} role="separator" />

      <div className={styles.rows}>
        <Row icon={<AccountRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuAccount')} onClick={() => { openSettings('profile'); onOpenChange(false) }} />
        <Row icon={<SettingsRowIcon size={16} strokeWidth={1.8} />} label={t('settings')} onClick={() => { openSettings('general'); onOpenChange(false) }} />
        <Row
          icon={<NotificationsRowIcon size={16} strokeWidth={1.8} />}
          label={t('notificationCenterTitle')}
          badge={bellBadge}
          onClick={(event) => {
            const r = (anchorRef.current ?? event.currentTarget).getBoundingClientRect()
            onOpenChange(false)
            openNotifications({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
          }}
        />
        <Row icon={<HelpRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuHelp')} onClick={() => { onOpenChange(false); openPage('help') }} />
        <Row icon={<ExitRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuSignOut')} danger onClick={() => { onOpenChange(false); void signOutFromGemo() }} />
      </div>
    </div>,
    document.body,
  )
}
