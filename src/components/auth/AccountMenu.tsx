import clsx from 'clsx'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  UserRound,
  Settings as SettingsIcon,
  MemoryChip,
  CircleHelp,
  LogOut,
} from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useAuth, signOutFromGemo, currentToken } from '../../services/auth/store.js'
import { openPage } from '../../services/nav.js'
import {
  applyServerUsageWindow,
  formatWindowDuration,
  useUsageWindow,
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
 * 1) الاستخدام اليومي صار نافذة 5 ساعات بأسلوب Claude: يُعرض «الوقت المتبقي»
 *    (مثل 4h 12m) مع شريط ينزل مع الاستخدام ويتجدد عند منتصف الليل UTC —
 *    لا نسبة % بعد الآن ولا أي حد يُفرض؛ العرض صادق من D1 عبر /v1/quota.
 * 2) قسم حصة الصور أُزيل كلياً مع ميزة توليد الصور.
 * 3) v3.0 (أمر «هذه ايقونه و اسمها brain»): أيقونة Memory صارت دماغ
 *    Lucide الرسمي (brain — نفس الـ SVG المرسل حرفياً) بعد أن كانت
 *    cpu-chip، موحدة مع عمود الإعدادات وقائمة الحساب.
 */

type QuotaBody = {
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

const AccountRowIcon = UserRound
const SettingsRowIcon = SettingsIcon
/** v3.0 — دماغ Lucide الرسمي: أيقونة الذاكرة في القائمة والحساب. */
const MemoryRowIcon = MemoryChip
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
  // نافذة الـ5 ساعات اليومية من الـWorker (GET /v1/quota بتوكن Firebase).
  const usageWindow = useUsageWindow()
  const [windowState, setWindowState] = useState<'loading' | 'ready' | 'hidden'>('loading')
  // العدّ التنازلي الحي حتى تجدد النافذة (من resetsInSeconds على السيرفر)
  const renewCountdown = useUsageRenewCountdown()
  useEffect(() => {
    if (!open) {
      setWindowState('loading')
      return
    }
    let cancelled = false
    const load = async () => {
      const token = currentToken()
      if (!token) {
        if (!cancelled) setWindowState('hidden')
        return
      }
      try {
        const response = await fetch('/v1/quota', {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!response.ok) throw new Error('quota unavailable')
        const body = (await response.json()) as QuotaBody
        if (cancelled) return
        applyServerUsageWindow(body.window, body.resetsInSeconds)
        setWindowState(body.window ? 'ready' : 'hidden')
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

  const remainingRatio =
    (usageWindow.remainingSeconds / Math.max(1, usageWindow.limitSeconds)) * 100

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
                  title={t('accountUsageWindowNote')}
                >
                  {t('accountUsageWindowLeft', {
                    time: formatWindowDuration(usageWindow.remainingSeconds),
                  })}
                </span>
              </div>
              <div
                className={styles.usageBar}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={usageWindow.limitSeconds}
                aria-valuenow={usageWindow.remainingSeconds}
              >
                <span
                  className={styles.usageFill}
                  style={{
                    width: `${Math.min(100, Math.max(0.5, remainingRatio))}%`,
                  }}
                />
              </div>
              {/* v2.9 — «Renews in 4h 12m»: حتى تتجدد نافذة اليوم من جديد */}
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
        <Row icon={<MemoryRowIcon size={16} strokeWidth={1.8} />} label={t('memoryTitle')} onClick={() => { openSettings('memory'); onOpenChange(false) }} />
        <Row icon={<HelpRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuHelp')} onClick={() => { onOpenChange(false); openPage('help') }} />
        <Row icon={<ExitRowIcon size={16} strokeWidth={1.8} />} label={t('accountMenuSignOut')} danger onClick={() => { onOpenChange(false); void signOutFromGemo() }} />
      </div>
    </div>,
    document.body,
  )
}
