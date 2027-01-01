import clsx from 'clsx'
import { useEffect, useRef } from 'react'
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
import { IconCheckOutline16 } from '../base/icons.js'
import { closeComposerPanel, useComposerPanel } from '../chatInput/composerPanelState.js'
import styles from './EffortControl.module.css'

/**
 * v3.10 — لوحة الجهد صُممت من جديد بأمر المالك («لما أفتح effort زيل
 * انميشين ثلج و تصميمها كامل»): الثلج حُذف من الجذور (السلايدر بندفياته،
 * وطبقة الثلج على صندوق الإرسال)، والمتحكم صار صفوف مستويات بنمط لوحة
 * النموذج نفسها: صف لكل مستوى (Auto + المستويات التي يدعمها النموذج
 * فعلاً) بعنوان ووصف سطر واحد وعلامة اختيار تُرسم عند التحديد. الأسهم
 * تحرك التحديد، وEscape يغلق، وRTL محفوظ.
 */

const HINT_KEYS: Record<EffortLevel, TranslationKey> = {
  minimal: 'modelEffortMinimalHint',
  low: 'modelEffortLowHint',
  medium: 'modelEffortMediumHint',
  high: 'modelEffortHighHint',
  xhigh: 'modelEffortXHighHint',
  max: 'modelEffortMaxHint',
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

  /* البوابة المنطقية: بلا تفكير فعّال لا متحكم جهد أصلاً. */
  const gated = !active || !modelId || supported.length === 0 || !effectiveThinking

  const stops: (EffortLevel | null)[] = [null, ...supported]
  const selectedIndex = activeLevel ? supported.indexOf(activeLevel) + 1 : 0

  /* إغلاق بأي نقر خارج الصندوق — نفس قاعدة لوحة النموذج. */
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

  const onPanelKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      closeComposerPanel()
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
      delta = -1
    } else {
      delta = 1
    }
    const nextIndex = Math.max(0, Math.min(stops.length - 1, selectedIndex + delta))
    if (nextIndex !== selectedIndex) {
      selectLevel(stops[nextIndex])
      const buttons = panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      buttons?.[nextIndex]?.focus()
    }
  }

  /* إن أُغلقت البوابة (التفكير أُطفئ من مكان آخر) واللوحة مفتوحة تُغلق فوراً. */
  useEffect(() => {
    if (gated && open) {
      closeComposerPanel()
    }
  }, [gated, open])

  /* تركيز اللوحة عند فتحها كي تعمل الأسهم فوراً. */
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

  return panel === 'effort' && slot
    ? createPortal(
        <div
          ref={panelRef}
          className={styles.menu}
          role="listbox"
          aria-label={t('modelEffortLabel')}
          tabIndex={-1}
          onKeyDown={onPanelKeyDown}
        >
          <div className={styles.head}>
            <span className={styles.headLabel}>{t('modelEffortLabel')}</span>
            <span className={styles.headValue} key={activeLevel ?? 'auto'}>
              {activeLevel
                ? t(EFFORT_LEVEL_KEYS[activeLevel] as TranslationKey)
                : t('modelEffortAuto')}
            </span>
            {activeLevel ? <span className={styles.headHint}>{t('modelEffortAutoHint')}</span> : null}

          </div>
          <div className={styles.rows} style={{ '--rows': stops.length } as React.CSSProperties}>
            {stops.map((level, index) => {
              const selected = selectedIndex === index
              const label = level
                ? t(EFFORT_LEVEL_KEYS[level] as TranslationKey)
                : t('modelEffortAuto')
              const hint = level ? t(HINT_KEYS[level]) : t('modelEffortAutoHint')
              return (
                <button
                  key={level ?? 'auto'}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={clsx(styles.row, selected && styles.rowSelected)}
                  style={{ '--row-index': Math.min(index, 7) } as React.CSSProperties}
                  onClick={() => selectLevel(level)}
                >
                  <span className={styles.rowText}>
                    <span className={styles.rowLabel}>{label}</span>
                    <span className={styles.rowHint}>{hint}</span>
                  </span>
                  <span className={styles.check} aria-hidden>
                    <IconCheckOutline16 />
                  </span>
                </button>
              )
            })}
          </div>
        </div>,
        slot,
      )
    : null
}
