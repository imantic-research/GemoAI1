import clsx from 'clsx'
import { useEffect, useState } from 'react'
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
import { closeEffortMenu, useEffortMenu } from '../chatInput/effortMenuState.js'
import styles from './EffortControl.module.css'

/**
 * v3.5 — لوحة الجهد (مرجع كلود، الصورة الثانية):
 * لا رقاقة مستقلة في صندوق الإرسال. تُفتح اللوحة من صف «Effort ›» داخل نافذة
 * النموذج، وتُعرض فوق الصندوق بنفس مكان نافذة النموذج:
 * عنوان «Effort»، صفوف نصّية (Auto + المستويات التي يدعمها النموذج فعلاً)،
 * الصف المختار أزرق فاتح مع صح أزرق، «Recommended» على Medium، نص توضيحي،
 * فاصل، ثم صف Thinking بمفتاح تبديل حقيقي.
 *
 * البوابة المنطقية باقية: بلا تفكير مفعّل لا جهد أصلاً.
 */

const levelLabel = (level: EffortLevel, t: ReturnType<typeof useTranslate>): string =>
  t(EFFORT_LEVEL_KEYS[level] as TranslationKey)

export const EffortControl = ({
  positionAnchor,
}: {
  positionAnchor?: React.RefObject<HTMLDivElement | null>
}) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const open = useEffortMenu((state) => state.open)
  const [closing, setClosing] = useState(false)
  const [highlight, setHighlight] = useState(0)

  const active = providers.find((item) => item.id === activeId)
  const modelId = getActiveModelId()
  const modelMeta = modelId ? getActiveModelInfo(modelId) : undefined
  const supported = active && modelMeta ? getSupportedEfforts(active.id, modelMeta) : []
  const current = active && modelId ? effortMap[`${active.id}::${modelId}`] : undefined
  const activeLevel =
    current !== undefined && supported.includes(current) ? current : undefined

  /* البوابة المنطقية: بلا تفكير مفعّل لا متحكم جهد أصلاً. */
  const gated = !active || !modelId || supported.length === 0 || !thinking

  const rows: ({ kind: 'auto' } | { kind: 'level'; level: EffortLevel; index: number })[] = [
    { kind: 'auto' },
    ...(gated
      ? []
      : supported.map((level, index) => ({ kind: 'level' as const, level, index }))),
  ]

  const measureKey = `${activeLevel ?? 'auto'}:${open}:${supported.length}:${active?.id ?? ''}:${modelId ?? ''}`
  const { floatingRef, position } = useAnchoredPosition<HTMLDivElement, HTMLDivElement>(open && !gated, {
    anchor: positionAnchor,
    side: 'top' as Side,
    align: 'end' as Align,
    offset: 10,
    maxHeight: 460,
    minSpace: 220,
    measureKey,
  })
  useDismiss(open && !gated, [floatingRef], () => setPendingClose())

  const setPendingClose = () => {
    if (!open || closing) {
      return
    }
    setClosing(true)
    window.setTimeout(() => {
      closeEffortMenu()
      setClosing(false)
    }, 110)
  }

  const closeMenu = () => {
    setPendingClose()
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
    if (open && !gated) {
      setHighlight(activeLevel ? supported.indexOf(activeLevel) + 1 : 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, gated])

  /* إن أُغلقت البوابة (التفكير أُطفئ من مكان آخر) واللوحة مفتوحة تُغلق فوراً. */
  useEffect(() => {
    if (gated && open) {
      closeEffortMenu()
    }
  }, [gated, open])

  if (gated) {
    return null
  }

  return open
    ? createPortal(
        <div
          ref={(node) => {
            floatingRef.current = node
          }}
          className={clsx(styles.menu, closing && styles.menuClosing)}
          style={anchoredFloatingStyle(position)}
          role="listbox"
          aria-label={t('modelEffortLabel')}
          dir="auto"
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
        >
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
        document.body
      )
    : null
}
