import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  CheckIcon,
  BookOpenIcon,
  HandIcon,
} from 'lucide-react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Align,
  type Side,
} from '../base/anchored.js'
import {
  setPermissionMode,
  usePermissionMode,
  type PermissionMode,
} from '../../services/agent/permissions.js'
import { resolveApproval, useNotifications } from '../../services/notifications/store.js'
import styles from './ApprovalSelector.module.css'

/**
 * v1.48.0（用户命令 «Tool approvals جيبها جنب + داخل صندوق الإرسال … تصير أيقونة
 * بلون انت و صنف … و لما اضغط عليه تضهر نافذة منبثقة»）—— من الجذور إعادة بناء:
 *
 * - الزر أيقونة واحدة (32px، نفس لغة زر +) في مجموعة toggles بجوار +،
 *   لونها يتبع الوضع الحالي: readonly رمادي-أزرق محايد / standard كهرماني /
 *   full أحمر (v1.48.1: اللون = مستوى الخطورة — الأخضر للأمان فقط، وليس للأذونات).
 * - النافذة المنبثقة تفتح فوق الزر (نفس نظام PlusToolsPopover المرسوّ):
 *   عنوان + ثلاثة أوضاع بصف كامل (اسم + وصف + نقطة اختيار)، المحدد يتوهج بلونه،
 *   الاختيار فوري وفعّال ومحفوظ (gemocode:agent-engine) —— محرك الأدوات يقرأه
 *   قبل كل تنفيذ (permissions.ts نفسه لم يتغير — نظام واحد متكامل).
 * - لوحة القديمة (الصف أسفل صندوق الإرسال) أزيلت من ChatInput مع حاومتها.
 */

/**
 * v1.53.0（«توحد system و كمان توحد tool approval»）—— سطح موافقات واحد:
 * الطابور المعلّق كان يُعرض في جرس الإشعارات فقط؛ صندوق الإرسال كان يعرض
 * «سياسة» الموافقة بلا أن يرى المستخدم ما ينتظر فعلًا. الآن أعلى نفس النافذة
 * قائمة «قيد الموافقة» تقرأ نفس مخزن الإشعارات (pendingApprovals) وتقرّر عبر
 * resolveApproval نفسها — قائمة واحدة، قرار واحد، مهما كان المكان الذي فُتح منه.
 * شارة صغيرة على الزر تُظهر العدد المعلّق كي لا يمرّ طلب دون أن يُرى.
 */

/**
 * v1.48.1（用户命令 «Visual Mismatch：Full access 绿色 = 危险选项看着像安全选项；
 * 图标不表意 — 从根源重排 Visual Hierarchy»）：每档一枚「语义即职能」的图标 +
 * 语义即风险的颜色 —— 绿色从此只属于安全/成功，绝不属于最高权限：
 * - readonly = BookOpen（打开的书：只读）中性灰蓝 —— 中性、无害、可放心；
 * - standard = Hand（举手：请求人工批准）琥珀 —— 注意/等待；
 * - full = ShieldHalf（用户逐字提供的盾牌组件 —— 半盾：权限放行一半，风险自担）
 *   红色 —— 危险色，用户明确 «Full access 必须是红/蓝，绝不能绿»。
 * 触发按钮的图标与颜色跟随当前模式实时切换 —— 图标即状态，颜色即风险。
 */

/**
 * v1.48.2（用户命令 «غير تبع ايقونه full access بي هذه» + 逐字给出组件源码）：
 * Full access 图标换成用户提供的 ShieldHalfIcon —— 24 网格、currentColor 描线，
 * Lucide 风格接口（接受 SVGProps / className / strokeWidth），触发按钮与弹层
 * 行共用同一组件 —— 不再造第二枚锁形图标。
 */
const ShieldHalfIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    {...props}
  >
    <path
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zm-8 9V2"
    />
  </svg>
)

const MODES: {
  id: PermissionMode
  labelKey: TranslationKey
  descKey: TranslationKey
  /** لون الوضع — الزر والأيقونة والتوهج كلها تتبعه */
  color: string
  /** v1.48.2: أيقونة الوضع — نفسها في الزر وصفوف البوبّوفر */
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
}[] = [
  {
    id: 'readonly',
    labelKey: 'approvalModeReadonly',
    descKey: 'approvalModeReadonlyDesc',
    // 中性灰蓝（neutral）：无风险也不抢眼 —— 与琥珀/红拉开完整层级
    color: '#7e9cc0',
    icon: BookOpenIcon,
  },
  {
    id: 'standard',
    labelKey: 'approvalModeStandard',
    descKey: 'approvalModeStandardDesc',
    // 琥珀（caution）：等待人工批准 —— 用户指定 «برتقالي أو أصفر»
    color: '#f5a623',
    icon: HandIcon,
  },
  {
    id: 'full',
    labelKey: 'approvalModeFull',
    descKey: 'approvalModeFullDesc',
    // 红（danger）：无门禁全权限 —— 用户指定 ShieldHalf + «لا يجب أن يظهر بالأخضر»
    color: '#ef4444',
    icon: ShieldHalfIcon,
  },
]

export const ApprovalSelector = () => {
  const t = useTranslate()
  const mode = usePermissionMode((state) => state.permissionMode)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'top' as Side,
    align: 'start' as Align,
    offset: 8,
    maxHeight: 420,
    minSpace: 260,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))
  const items = useNotifications((state) => state.items)
  // v1.53.0: نفس طابور الجرس — لا مصدر ثانٍ للموافقات
  const pending = useMemo(
    () => items.filter((entry) => entry.type === 'approval' && entry.approval),
    [items]
  )
  useEffect(() => {
    if (open) {
      setHighlight(MODES.findIndex((item) => item.id === mode))
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const current = MODES.find((item) => item.id === mode) ?? MODES[1]
  const activate = (index: number) => {
    const item = MODES[index]
    if (!item) {
      return
    }
    setPermissionMode(item.id)
    setOpen(false)
    anchorRef.current?.focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + MODES.length) % MODES.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      activate(highlight)
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      setOpen(false)
      anchorRef.current?.focus()
    }
  }

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        style={{ '--mode-c': current.color } as React.CSSProperties}
        aria-label={`${t('approvalSelectorLabel')} — ${t(current.labelKey)}${
          pending.length > 0 ? ` — ${t('approvalsPendingCount', { count: pending.length })}` : ''
        }`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${t('approvalSelectorLabel')} — ${t(current.labelKey)}`}
        onClick={() => setOpen((value) => !value)}
      >
        {/* v1.48.1：图标随模式切换（Book / Hand / LockOpen）—— 图标即职能，颜色即风险 */}
        <current.icon className={styles.icon} aria-hidden />
        {pending.length > 0 ? (
          <span className={styles.pendingBadge} aria-hidden>
            {pending.length > 9 ? '9+' : pending.length}
          </span>
        ) : null}
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={styles.popover}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('approvalSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onKeyDown}
            >
              {/* v1.53.0: قيد الموافقة — أول ما تراه العين، لأنه الفعل الذي ينتظر */}
              <div className={styles.pendingSection}>
                <div className={styles.pendingHead}>
                  <span>{t('approvalsPendingTitle')}</span>
                  {pending.length > 0 ? (
                    <span className={styles.pendingCount}>{pending.length}</span>
                  ) : null}
                </div>
                {pending.length === 0 ? (
                  <p className={styles.pendingEmpty}>{t('approvalsPendingEmpty')}</p>
                ) : (
                  <ul className={styles.pendingList}>
                    {pending.map((entry) => (
                      <li key={entry.id} className={styles.pendingRow}>
                        <span className={styles.pendingText}>
                          <span className={styles.pendingTool}>
                            {entry.approvalContext?.tool || t('approvalsPendingToolFallback')}
                          </span>
                          {entry.approvalContext?.detail ? (
                            <span className={styles.pendingDetail}>{entry.approvalContext.detail}</span>
                          ) : null}
                        </span>
                        <span className={styles.pendingActions}>
                          <button
                            type="button"
                            className={clsx(styles.pendingBtn, styles.pendingApprove)}
                            onClick={() => resolveApproval(entry.id, true)}
                          >
                            {t('approvalsApprove')}
                          </button>
                          <button
                            type="button"
                            className={clsx(styles.pendingBtn, styles.pendingDeny)}
                            onClick={() => resolveApproval(entry.id, false)}
                          >
                            {t('approvalsDeny')}
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className={styles.header} aria-hidden>{t('approvalPolicyTitle')}</div>
              <div className={styles.list}>
                {MODES.map((item, index) => {
                  const selected = item.id === mode
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={clsx(
                        styles.option,
                        selected && styles.optionSelected,
                        index === highlight && !selected && styles.optionHighlight
                      )}
                      style={{ '--mode-c': item.color } as React.CSSProperties}
                      onMouseEnter={() => setHighlight(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => activate(index)}
                    >
                      {/* v1.48.1：每档一枚语义图标（Book / Hand / LockOpen，彩色软底方块）*/}
                      <span className={styles.optionIcon} aria-hidden>
                        <item.icon strokeWidth={2} />
                      </span>
                      <span className={styles.optionText}>
                        <span className={styles.optionName}>{t(item.labelKey)}</span>
                        <span className={styles.optionDesc}>{t(item.descKey)}</span>
                      </span>
                      <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                        <CheckIcon size={14} aria-hidden />
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
