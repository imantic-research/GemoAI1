import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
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
  canDisableThinking,
  getSupportedEfforts,
  supportsThinking,
  type EffortLevel,
} from '../../services/reasoning/capabilities.js'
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
 * مواضع النقاط تُحسب من العرض الفعلي للمسار ناقص نصف قطر المقبض من الطرفين
 * (0% و100% داخل المسار بلا بروز)، وتُعاد عند تغيّر الحجم.
 * لون التعبئة يتغيّر حسب المستوى (Low أخضر، Medium أزرق، High أحمر) بانتقال سلس.
 * لا صف Thinking هنا — مفتاحه الوحيد في نافذة النموذج (لا تكرار).
 * البوابة المنطقية باقية: بلا تفكير مفعّل لا جهد أصلاً.
 */

const levelLabel = (level: EffortLevel, t: ReturnType<typeof useTranslate>): string =>
  t(EFFORT_LEVEL_KEYS[level] as TranslationKey)

const LEVEL_COLORS: Record<EffortLevel, string> = {
  minimal: '#14b8a6',
  low: '#22c55e',
  medium: 'var(--dsw-alias-brand-primary)',
  high: '#ef4444',
  xhigh: '#f97316',
  max: '#b91c1c',
}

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
  const capabilityContext = active
    ? { providerKind: active.kind, baseUrl: active.baseUrl }
    : undefined
  const supported =
    active && modelMeta ? getSupportedEfforts(active.id, modelMeta, capabilityContext) : []
  const modelThinks = active ? supportsThinking(active, modelMeta) : false
  const modelCanDisable =
    active && modelMeta
      ? canDisableThinking(active.id, modelMeta, capabilityContext)
      : true
  const effectiveThinking = modelThinks && (thinking || !modelCanDisable)
  const current = active && modelId ? effortMap[`${active.id}::${modelId}`] : undefined
  const activeLevel =
    current !== undefined && supported.includes(current) ? current : undefined

  /* البوابة المنطقية: بلا تفكير فعّال لا متحكم جهد أصلاً. */
  const gated = !active || !modelId || supported.length === 0 || !effectiveThinking

  /* محطات المنزلق: Auto (بلا قيمة) + كل مستوى يدعمه النموذج فعلاً. */
  const stops: (EffortLevel | null)[] = [null, ...supported]
  const selectedIndex = activeLevel ? supported.indexOf(activeLevel) + 1 : 0
  const fillFraction = stops.length > 1 ? selectedIndex / (stops.length - 1) : 0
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
  const knobRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<{ pointerId: number; fraction: number } | null>(null)
  const detachDragRef = useRef<(() => void) | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragFraction, setDragFraction] = useState<number | null>(null)
  const [track, setTrack] = useState({ width: 0, knob: 26 })
  const [pulsing, setPulsing] = useState(false)
  const prevSelectedRef = useRef(selectedIndex)

  const shownFraction = dragging && dragFraction !== null ? dragFraction : fillFraction

  /* مواضع النقاط والمقبض: من العرض الفعلي للمسار (ناقص المقبض من الطرفين). */
  const innerWidth = Math.max(0, track.width - track.knob)
  const xForFraction = (fraction: number) => {
    const clamped = Math.max(0, Math.min(1, fraction))
    return track.width > 0 ? track.knob / 2 + clamped * innerWidth : clamped * track.width
  }
  const posForFraction = (fraction: number) =>
    track.width > 0 ? `${xForFraction(fraction)}px` : `${Math.max(0, Math.min(1, fraction)) * 100}%`

  useLayoutEffect(() => {
    if (!open || gated) {
      return
    }
    const slider = sliderRef.current
    if (!slider) {
      return
    }
    const measure = () => {
      const width = slider.getBoundingClientRect().width
      const knob = knobRef.current?.offsetWidth ?? 26
      setTrack((prev) => (prev.width === width && prev.knob === knob ? prev : { width, knob }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(slider)
    return () => observer.disconnect()
  }, [open, gated, supported.length])

  useEffect(() => {
    const prev = prevSelectedRef.current
    prevSelectedRef.current = selectedIndex
    if (selectedIndex > prev) {
      setPulsing(true)
    }
  }, [selectedIndex])

  const fractionFromClientX = (clientX: number): number => {
    const slider = sliderRef.current
    if (!slider) {
      return 0
    }
    const rect = slider.getBoundingClientRect()
    const knobSize = knobRef.current?.offsetWidth ?? 26
    const inner = rect.width - knobSize
    if (inner <= 0) {
      return 0
    }
    const raw = (clientX - rect.left - knobSize / 2) / inner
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
    detachDragRef.current?.()
    const pointerId = event.pointerId
    const fraction = fractionFromClientX(event.clientX)
    dragRef.current = { pointerId, fraction }
    setDragging(true)
    setDragFraction(fraction)

    const onMove = (moveEvent: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== pointerId) {
        return
      }
      const next = fractionFromClientX(moveEvent.clientX)
      drag.fraction = next
      setDragFraction(next)
    }

    const finish = (commit: boolean) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== pointerId) {
        return
      }
      detach()
      dragRef.current = null
      setDragging(false)
      setDragFraction(null)
      if (commit) {
        const index = indexFromFraction(drag.fraction)
        if (index !== selectedIndex) {
          selectLevel(stops[index])
        }
      }
    }

    const onUp = () => finish(true)
    const onCancel = () => finish(false)

    const detach = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      detachDragRef.current = null
    }

    detachDragRef.current = detach
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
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

  /* تنظيف مستمعي السحب إن أُغلقت اللوحة أثناء السحب. */
  useEffect(() => () => detachDragRef.current?.(), [])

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

  const previewIndex = dragging && dragFraction !== null ? indexFromFraction(dragFraction) : selectedIndex
  const previewLevel = stops[previewIndex] ?? null
  const fillColor = previewLevel ? LEVEL_COLORS[previewLevel] : 'var(--dsw-alias-label-tertiary)'
  const isHigh = previewLevel === 'high' || previewLevel === 'xhigh' || previewLevel === 'max'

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
            className={clsx(
              styles.slider,
              dragging && styles.sliderDragging,
              isHigh && styles.sliderHigh,
              pulsing && styles.sliderPulse
            )}
            style={
              {
                '--fill': `${shownFraction * 100}%`,
                '--fill-color': fillColor,
              } as CSSProperties
            }
            onClick={onTrackClick}
          >
            <div className={styles.rail} aria-hidden>
              <span className={styles.railFill} />
              <span
                ref={knobRef}
                className={styles.knob}
                data-effort-knob=""
                style={{ insetInlineStart: posForFraction(shownFraction) }}
                onPointerDown={startDrag}
                onAnimationEnd={() => setPulsing(false)}
              />
            </div>
            <div className={styles.stops}>
              {stops.map((level, index) => {
                const label = level ? levelLabel(level, t) : t('modelEffortAuto')
                const fraction = stops.length > 1 ? index / (stops.length - 1) : 0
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
                    style={{ insetInlineStart: posForFraction(fraction) }}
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
