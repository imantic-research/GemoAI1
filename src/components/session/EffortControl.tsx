import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  getActiveModelId,
  getActiveModelInfo,
  setModelEffort,
  useModelEfforts,
  useProviders,
} from '../../services/providers/store.js'
import {
  EFFORT_LEVEL_KEYS,
  getSupportedEfforts,
  type EffortLevel,
} from '../../services/providers/capabilities.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import styles from './EffortControl.module.css'

/**
 * R11 — متحكم الجهد من الجذور (أمر «غير تصميم من جذور و تستعمل احدث شي و
 * زيل تبع جديد بي دقه من جذور») وربط منطقي صادق (أمر «اتحكم في صندوق شات
 * اغير رغم انه تبع thinking مسكر عشان تشتغل»):
 *
 * 1) الجهد لا يظهر ولا يُتحكم فيه إلا والتفكير مفعّل — مجهود التفكير خاصية
 *    للتفكير، فإغلاق DeepThink يخفي المتحكم كلياً (نفس ما يرسله المحرك
 *    فعلاً: requestThinking=false ⇒ لا reasoning_effort).
 * 2) التصميم الجديد: رقاقة أعمدة هادئة بجوار زر الإرسال تفتح لوحة عائمة
 *    فوق الصندوق (نفس لغة منتقي النموذج ولوحة «+» — 288px / 14px 圆角 /
 *    ظل واحد / صعود 6px)، صفوف خيارات Auto + المستويات التي يدعمها
 *    النموذج فعلاً من capabilities، كل صف بأيقونة أعمدة تعبيرية + اسم +
 *    وصف + علامة اختيار — بلا سحب، بلا مسارات، بلا شبكات.
 */

const levelLabel = (level: EffortLevel, t: ReturnType<typeof useTranslate>): string =>
  t(EFFORT_LEVEL_KEYS[level] as TranslationKey)

/** v2.9 — عدّاد جهد بأربعة أعمدة دائمة: عدد الأعمدة المضيئة يعبّر عن
 *  المستوى نسبيًا (نصف = Low، كامل = High) — بلا أعمدة صغيرة يبدو أنها
 *  مكسورة عندما يدعم النموذج مستويين فقط (أمر المستخدم حول أيقونة جنب
 *  «High»).
 */
const EffortBars = ({ lit, total = 4 }: { lit: number; total?: number }) => (
  <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden>
    {Array.from({ length: total }, (_, bar) => {
      const height = 4.5 + bar * 2.4
      return (
        <rect
          key={bar}
          x={1.5 + bar * 3.5}
          y={12.5 - height}
          width="2.1"
          height={height}
          rx="1.05"
          fill="currentColor"
          opacity={bar < lit ? 1 : 0.3}
        />
      )
    })}
  </svg>
)

/** عدد الأعمدة المضيئة لمستوى داخل قائمة من `count` مستوى — نسبي دائماً. */
const litBarsFor = (index: number, count: number): number =>
  Math.max(1, Math.round(((index + 1) / Math.max(1, count)) * 4))

export const EffortControl = ({ positionAnchor }: { positionAnchor?: React.RefObject<HTMLDivElement | null> }) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  const active = providers.find((item) => item.id === activeId)
  const modelId = getActiveModelId()
  const modelMeta = modelId ? getActiveModelInfo(modelId) : undefined
  const supported = active && modelMeta ? getSupportedEfforts(active.id, modelMeta) : []
  const current = active && modelId ? effortMap[`${active.id}::${modelId}`] : undefined
  const activeLevel =
    current !== undefined && supported.includes(current) ? current : undefined

  /* البوابة المنطقية: بلا تفكير مفعّل لا متحكم جهد أصلاً — هذا هو إصلاح
     «التعارض العملاق» من جذوره. (الاستدعاءات كلها قبل أي return — قواعد
     hooks بلا شرط.) */
  const gated = !active || !modelId || supported.length === 0 || !thinking

  const label = activeLevel ? levelLabel(activeLevel, t) : t('modelEffortAuto')
  const levelIndex = activeLevel ? supported.indexOf(activeLevel) : -1

  const rows: ({ kind: 'auto' } | { kind: 'level'; level: EffortLevel; index: number })[] = [
    { kind: 'auto' },
    ...(gated
      ? []
      : supported.map((level, index) => ({ kind: 'level' as const, level, index }))),
  ]

  const measureKey = `${activeLevel ?? 'auto'}:${open}:${supported.length}:${active?.id ?? ''}:${modelId ?? ''}`
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: positionAnchor ?? anchorRef,
    side: 'top' as Side,
    align: 'end' as Align,
    offset: 10,
    maxHeight: 420,
    minSpace: 220,
    measureKey,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setPendingClose())

  const setPendingClose = () => {
    if (!open || closing) {
      return
    }
    setClosing(true)
    window.setTimeout(() => {
      setOpen(false)
      setClosing(false)
    }, 110)
  }

  const closeMenu = () => {
    setPendingClose()
    anchorRef.current?.focus()
  }

  const selectRow = (row: (typeof rows)[number]) => {
    if (row.kind === 'auto') {
      setModelEffort(active!.id, modelId!, undefined)
    } else {
      setModelEffort(active!.id, modelId!, row.level)
    }
    closeMenu()
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + rows.length) % rows.length)
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const row = rows[highlight]
      if (row) {
        selectRow(row)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
    }
  }

  useEffect(() => {
    if (open) {
      setHighlight(activeLevel ? supported.indexOf(activeLevel) + 1 : 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (gated) {
    return null
  }

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen, activeLevel && styles.triggerActive)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('modelEffortLabel')}: ${label}`}
        title={`${t('modelEffortLabel')}: ${label}`}
        onClick={() => {
          if (open) {
            setPendingClose()
          } else {
            setOpen(true)
          }
        }}
      >
        <EffortBars lit={activeLevel ? litBarsFor(levelIndex, supported.length) : 0} />
        <span className={styles.triggerLabel}>{label}</span>
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={clsx(styles.menu, closing && styles.menuClosing)}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modelEffortLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              {/* v3.4 — لوحة الجهد على هندسة مرجع كلود (الصورة الثانية):
                  عنوان كبير، صفوف نصّية بلا أيقونات ولا أوصاف، الصف المختار
                  حبّة زرقاء فاتحة باسم أزرق وعلامة صح زرقاء، ثم نص توضيحي،
                  ثم صف Thinking بمفتاح تبديل. */}
              <div className={styles.menuHead}>
                <span className={styles.menuTitle}>{t('effortMenuTitle')}</span>
              </div>
              <div className={styles.menuDivider} aria-hidden />
              <div className={styles.menuList}>
                {rows.map((row, index) => {
                  const selected =
                    row.kind === 'auto'
                      ? activeLevel === undefined
                      : activeLevel === row.level
                  return (
                    <button
                      key={row.kind === 'auto' ? 'auto' : row.level}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={clsx(
                        styles.option,
                        selected && styles.optionSelected,
                        index === highlight && !selected && styles.optionHighlight
                      )}
                      onMouseEnter={() => setHighlight(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectRow(row)}
                    >
                      <span className={styles.optionName}>
                        {row.kind === 'auto' ? t('modelEffortAuto') : levelLabel(row.level, t)}
                      </span>
                      {row.kind === 'level' && row.level === 'medium' ? (
                        <span className={styles.optionTag}>{t('interactiveRecommended')}</span>
                      ) : null}
                      <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                        <CheckIcon className={styles.checkDraw} aria-hidden />
                      </span>
                    </button>
                  )
                })}
              </div>
              <p className={styles.menuNote}>{t('effortMenuNote')}</p>
              <div className={styles.menuDivider} aria-hidden />
              <button
                type="button"
                role="switch"
                aria-checked={thinking}
                className={styles.thinkingRow}
                onClick={() => {
                  setThinking(!thinking)
                  if (thinking) {
                    setPendingClose()
                  }
                }}
              >
                <span className={styles.thinkingText}>
                  <span className={styles.thinkingTitle}>{t('modelThinkingItem')}</span>
                  <span className={styles.thinkingHint}>{t('thinkingMenuHint')}</span>
                </span>
                <span className={clsx(styles.switch, thinking && styles.switchOn)} aria-hidden>
                  <span className={styles.switchKnob} />
                </span>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
