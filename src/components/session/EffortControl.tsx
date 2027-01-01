import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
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
import { closeComposerPanel, useComposerPanel } from '../chatInput/composerPanelState.js'
import styles from './EffortControl.module.css'

/**
 * EffortControl — clean, tactile inline reasoning-effort selector inside the
 * composer. No snow, frost, shimmer, or particle effects.
 */

const levelLabel = (level: EffortLevel, t: ReturnType<typeof useTranslate>): string =>
  t(EFFORT_LEVEL_KEYS[level] as TranslationKey)

const LEVEL_HINTS: Record<EffortLevel | 'auto', string> = {
  auto: 'Let the model pick the right thinking depth.',
  minimal: 'Fastest replies with light reasoning.',
  low: 'Quick reasoning for straightforward questions.',
  medium: 'Balanced depth for everyday work.',
  high: 'Thorough analysis for harder problems.',
  xhigh: 'Extended multi-step reasoning and checks.',
  max: 'Deepest possible reasoning budget.',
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
  const panel = useComposerPanel((state) => state.panel)
  const panelOpen = useComposerPanel((state) => state.open)
  const slot = useComposerPanel((state) => state.slot)
  const open = panelOpen && panel === 'effort'
  const panelRef = useRef<HTMLDivElement | null>(null)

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

  const gated = !active || !modelId || supported.length === 0 || !effectiveThinking

  const stops: (EffortLevel | null)[] = [null, ...supported]
  const selectedIndex = activeLevel ? supported.indexOf(activeLevel) + 1 : 0
  const fillFraction = stops.length > 1 ? selectedIndex / (stops.length - 1) : 0

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const root = positionAnchor?.current
      if (root && !root.contains(event.target as Node)) {
        closeComposerPanel()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, positionAnchor])

  const selectLevel = (level: EffortLevel | null) => {
    if (!active || !modelId) {
      return
    }
    setModelEffort(active.id, modelId, level ?? undefined)
  }

  const sliderRef = useRef<HTMLDivElement | null>(null)
  const knobRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<{ pointerId: number; fraction: number } | null>(null)
  const detachDragRef = useRef<(() => void) | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragFraction, setDragFraction] = useState<number | null>(null)
  const [trackWidth, setTrackWidth] = useState(0)

  const shownFraction = dragging && dragFraction !== null ? dragFraction : fillFraction

  useLayoutEffect(() => {
    if (!open || gated) {
      return
    }
    const slider = sliderRef.current
    if (!slider) {
      return
    }
    const measure = () => {
      const next = slider.clientWidth
      setTrackWidth((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(slider)
    return () => observer.disconnect()
  }, [open, gated, supported.length])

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
          selectLevel(stops[index] ?? null)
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
    if (target.closest('[data-effort-knob]')) {
      return
    }
    const index = indexFromFraction(fractionFromClientX(event.clientX))
    if (index !== selectedIndex) {
      selectLevel(stops[index] ?? null)
    }
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      closeComposerPanel()
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      selectLevel(stops[0] ?? null)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      selectLevel(stops[stops.length - 1] ?? null)
      return
    }
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowDown'
    ) {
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
      selectLevel(stops[nextIndex] ?? null)
    }
  }

  useEffect(() => {
    if (gated && open) {
      closeComposerPanel()
    }
  }, [gated, open])

  useEffect(() => () => detachDragRef.current?.(), [])

  useEffect(() => {
    if (!open || gated) {
      return
    }
    const frame = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, gated])

  if (gated) {
    return null
  }

  const previewIndex = dragging && dragFraction !== null ? indexFromFraction(dragFraction) : selectedIndex
  const previewLevel = stops[previewIndex] ?? null
  const previewLabel = previewLevel ? levelLabel(previewLevel, t) : t('modelEffortAuto')
  const previewHint = LEVEL_HINTS[previewLevel ?? 'auto']
  const knobOffsetPx = Math.max(0, Math.min(trackWidth, shownFraction * trackWidth))

  return panel === 'effort' && slot
    ? createPortal(
        <div
          ref={panelRef}
          className={styles.menu}
          role="listbox"
          aria-label={t('modelEffortLabel')}
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
        >
          <div className={styles.head}>
            <div className={styles.titleBlock}>
              <div className={styles.titleRow}>
                <span className={styles.label}>{t('modelEffortLabel')}</span>
                <span className={styles.activeValue}>{previewLabel}</span>
              </div>
              <p className={styles.hint}>{previewHint}</p>
            </div>
            {selectedIndex > 0 ? (
              <button
                type="button"
                className={styles.resetButton}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectLevel(null)}
              >
                {t('modelEffortAuto')}
              </button>
            ) : null}
          </div>

          <div
            ref={sliderRef}
            className={clsx(styles.slider, dragging && styles.sliderDragging)}
            style={
              {
                '--fill': `${shownFraction * 100}%`,
                '--knob-x': `${knobOffsetPx}px`,
              } as CSSProperties
            }
            onClick={onTrackClick}
          >
            <div className={styles.rail} aria-hidden>
              <span className={styles.railFill} />
              {stops.map((level, index) => {
                const fraction = stops.length > 1 ? index / (stops.length - 1) : 0
                return (
                  <span
                    key={level ?? 'auto'}
                    className={clsx(
                      styles.tick,
                      index <= previewIndex && styles.tickActive
                    )}
                    style={{ insetInlineStart: `${fraction * 100}%` }}
                  />
                )
              })}
            </div>
            <span
              ref={knobRef}
              className={styles.knob}
              data-effort-knob=""
              onPointerDown={startDrag}
            />
          </div>

          <div className={styles.stopLabels}>
            {stops.map((level, index) => {
              const label = level ? levelLabel(level, t) : t('modelEffortAuto')
              const isSelected = selectedIndex === index
              return (
                <button
                  key={level ?? 'auto'}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={clsx(styles.stopButton, isSelected && styles.stopButtonSelected)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectLevel(level)}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>,
        slot
      )
    : null
}
