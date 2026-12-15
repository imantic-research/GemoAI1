import clsx from 'clsx'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { RefreshCw } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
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
 * v3.6 — لوحة الجهد بنمط ChatGPT (مرجع الصورتين):
 * نافذة صغيرة (236px) تُفتح من صف «Effort ›» فوق زر النموذج وعلى نفس جهته:
 * العنوان = القيمة الحالية (Auto/Low/Medium/High) في الوسط، تحته «Thinking»،
 * وزر إعادة التعيين (سهم دائري) لإرجاع الجهد إلى Auto، ثم منزلق أفقي صغير
 * بنقاط على المستويات المدعومة فعلاً للنموذج (Auto + المستويات).
 * لا صف Thinking هنا — مفتاحه الوحيد في نافذة النموذج (لا تكرار).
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
  const anchorNode = useEffortMenu((state) => state.anchor)
  const [closing, setClosing] = useState(false)

  /* نتمسك بالصندوق نفسه (نفس مرساة نافذة النموذج) كي تجلس اللوحة فوق
     الصندوق تماماً وعلى نفس جهة نافذة النموذج، بلا تداخل مع الصندوق؛
     وإن لم يتوفر نرجع إلى زر النموذج الذي فُتحت منه. */
  const anchorRef = useRef<HTMLElement | null>(null)
  anchorRef.current = positionAnchor?.current ?? anchorNode ?? null

  const active = providers.find((item) => item.id === activeId)
  const modelId = getActiveModelId()
  const modelMeta = modelId ? getActiveModelInfo(modelId) : undefined
  const supported = active && modelMeta ? getSupportedEfforts(active.id, modelMeta) : []
  const current = active && modelId ? effortMap[`${active.id}::${modelId}`] : undefined
  const activeLevel =
    current !== undefined && supported.includes(current) ? current : undefined

  /* البوابة المنطقية: بلا تفكير مفعّل لا متحكم جهد أصلاً. */
  const gated = !active || !modelId || supported.length === 0 || !thinking

  /* محطات المنزلق: Auto (بلا قيمة) + كل مستوى يدعمه النموذج فعلاً. */
  const stops: (EffortLevel | null)[] = [null, ...supported]
  const selectedIndex = activeLevel ? supported.indexOf(activeLevel) + 1 : 0
  const fill = stops.length > 1 ? (selectedIndex / (stops.length - 1)) * 100 : 0
  const currentLabel = activeLevel ? levelLabel(activeLevel, t) : t('modelEffortAuto')

  const measureKey = `${currentLabel}:${open}:${supported.length}:${active?.id ?? ''}:${modelId ?? ''}`
  const { floatingRef, position } = useAnchoredPosition<HTMLDivElement, HTMLDivElement>(
    open && !gated,
    {
      anchor: anchorRef,
      side: 'top' as Side,
      align: 'start' as Align,
      offset: 10,
      maxHeight: 260,
      minSpace: 140,
      measureKey,
    }
  )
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

  const selectLevel = (level: EffortLevel | null) => {
    if (!active || !modelId) {
      return
    }
    setModelEffort(active.id, modelId, level ?? undefined)
  }

  const resetEffort = () => {
    selectLevel(null)
  }

  /* ---------- السحب المستمر للمقبض + النقر على المسار ---------- */
  const sliderRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ pointerId: number; fraction: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragFill, setDragFill] = useState<number | null>(null)
  const shownFill = dragging && dragFill !== null ? dragFill : fill

  const fractionFromClientX = (clientX: number): number => {
    const slider = sliderRef.current
    if (!slider) {
      return 0
    }
    const rect = slider.getBoundingClientRect()
    if (rect.width <= 0) {
      return 0
    }
    const raw = (clientX - rect.left) / rect.width
    const logical = getComputedStyle(slider).direction === 'rtl' ? 1 - raw : raw
    return Math.max(0, Math.min(1, logical))
  }

  const indexFromFraction = (fraction: number): number =>
    Math.max(0, Math.min(stops.length - 1, Math.round(fraction * (stops.length - 1))))

  const startDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const fraction = fractionFromClientX(event.clientX)
    dragRef.current = { pointerId: event.pointerId, fraction }
    setDragging(true)
    setDragFill(fraction * 100)
  }

  const moveDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    const fraction = fractionFromClientX(event.clientX)
    drag.fraction = fraction
    setDragFill(fraction * 100)
  }

  const finishDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const index = indexFromFraction(drag.fraction)
    setDragging(false)
    setDragFill(null)
    if (index !== selectedIndex) {
      selectLevel(stops[index])
    }
  }

  const cancelDrag = (event: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
    setDragFill(null)
  }

  const onTrackClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      return
    }
    const target = event.target as HTMLElement
    if (target.closest('button') || target.closest('[data-effort-knob]')) {
      return
    }
    const index = indexFromFraction(fractionFromClientX(event.clientX))
    if (index !== selectedIndex) {
      selectLevel(stops[index])
    }
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return
    }
    event.preventDefault()
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    let delta = 0
    if (event.key === 'ArrowLeft') {
      delta = rtl ? 1 : -1
    } else if (event.key === 'ArrowRight') {
      delta = rtl ? -1 : 1
    } else if (event.key === 'ArrowUp') {
      delta = 1
    } else {
      delta = -1
    }
    const nextIndex = Math.max(0, Math.min(stops.length - 1, selectedIndex + delta))
    if (nextIndex !== selectedIndex) {
      selectLevel(stops[nextIndex])
    }
  }

  /* إن أُغلقت البوابة (التفكير أُطفئ من مكان آخر) واللوحة مفتوحة تُغلق فوراً. */
  useEffect(() => {
    if (gated && open) {
      closeEffortMenu()
    }
  }, [gated, open])

  /* تركيز اللوحة عند فتحها كي تعمل الأسهم فوراً (فتح من لوحة المفاتيح أو الماوس). */
  useEffect(() => {
    if (!open || gated) {
      return
    }
    const frame = requestAnimationFrame(() => {
      floatingRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, gated, floatingRef])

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
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
        >
          <div className={styles.head}>
            <span className={styles.value}>{currentLabel}</span>
            <span className={styles.sub}>
              {t('modelThinkingItem')}
              {activeLevel === 'medium' ? (
                <span className={styles.tag}>{t('interactiveRecommended')}</span>
              ) : null}
            </span>
            <button
              type="button"
              className={styles.reset}
              aria-label={t('effortResetToAuto')}
              title={t('effortResetToAuto')}
              disabled={activeLevel === undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={resetEffort}
            >
              <RefreshCw aria-hidden />
            </button>
          </div>
          <div
            ref={sliderRef}
            className={clsx(styles.slider, dragging && styles.sliderDragging)}
            style={{ '--fill': `${shownFill}%` } as CSSProperties}
            onClick={onTrackClick}
          >
            <div className={styles.rail} aria-hidden>
              <span className={styles.railFill} />
              <span
                className={styles.knob}
                data-effort-knob=""
                onPointerDown={startDrag}
                onPointerMove={moveDrag}
                onPointerUp={finishDrag}
                onPointerCancel={cancelDrag}
                onLostPointerCapture={finishDrag}
              />
            </div>
            <div className={styles.stops}>
              {stops.map((level, index) => {
                const label = level ? levelLabel(level, t) : t('modelEffortAuto')
                return (
                  <button
                    key={level ?? 'auto'}
                    type="button"
                    role="option"
                    aria-selected={selectedIndex === index}
                    aria-label={label}
                    title={label}
                    className={clsx(
                      styles.stop,
                      selectedIndex === index && styles.stopSelected,
                      index < selectedIndex && styles.stopPassed
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectLevel(level)}
                  >
                    <span className={styles.dot} aria-hidden />
                  </button>
                )
              })}
            </div>
          </div>
        </div>,
        document.body
      )
    : null
}
