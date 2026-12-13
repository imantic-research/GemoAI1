import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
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
import styles from './EffortControl.module.css'

/**
 * متحكم الجهد (Effort) في صندوق الإرسال — نُقل من قائمة النموذج إلى جوار زر
 * الإرسال (أمر «غير مكانها … حطها جنب زر ارسال»)، صار أيقونة أعمدة فقط،
 * والضغط عليها يفتح نافذة منبثقة احترافية فيها منزلق بستوبات، اسم المستوى
 * يدخل بالتدحرج، ومسارات رقمية (lattice) تضيء مع الحركة.
 *
 * المستويات هنا هي مستويات المشروع الحقيقية من capabilities (minimal/low/
 * medium/high) — لا نُخترع مستوى لا يدعمه النموذج، ولا نُخفي «تلقائي»
 * الذي يلغي الإرسال الصريح.
 */

/** الهامش الداخلي للمسار بالبكسل — يُستخدم في حساب المواضع inline لأن ضرب
 *  طول CSS بنسبة غير مدعوم في المتصفحات (كان يمنع النابة من التحرك). */
const PAD = 18

/** موضع نسبة (0..1) على المسار مع الحفاظ على الهامش الداخلي — بلا ضرب
 *  داخل calc، فقط نسبة + بكسل. */
const offsetFor = (ratio: number) =>
  `calc(${ratio * 100}% + ${(PAD * (1 - 2 * ratio)).toFixed(2)}px)`

const levelLabel = (level: EffortLevel, t: ReturnType<typeof useTranslate>): string =>
  t(EFFORT_LEVEL_KEYS[level] as TranslationKey)

const levelDescKey: Record<EffortLevel, TranslationKey> = {
  minimal: 'effortDescMinimal',
  low: 'effortDescLow',
  medium: 'effortDescMedium',
  high: 'effortDescHigh',
}

/** أيقونة الأعمدة — عدد الأعمدة المضيئة يعبّر عن المستوى، بلا نص داخل الزر. */
const EffortBars = ({ index, count }: { index: number; count: number }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
    {[0, 1, 2, 3].map((bar) => {
      const on = index >= 0 && bar <= Math.round((index / Math.max(count - 1, 1)) * 3)
      const x = 2 + bar * 3.4
      const height = 4 + bar * 2.6
      return (
        <rect
          key={bar}
          x={x}
          y={12 - height}
          width="2.2"
          height={height}
          rx="1.1"
          fill="currentColor"
          opacity={on ? 1 : 0.32}
        />
      )
    })}
  </svg>
)

export const EffortControl = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const [open, setOpen] = useState(false)

  const active = providers.find((item) => item.id === activeId)
  const modelId = getActiveModelId()
  const modelMeta = modelId ? getActiveModelInfo(modelId) : undefined
  const supported = active && modelMeta ? getSupportedEfforts(active.id, modelMeta) : []
  const current = active && modelId ? effortMap[`${active.id}::${modelId}`] : undefined
  const activeLevel =
    current !== undefined && supported.includes(current) ? current : undefined
  const index = activeLevel ? supported.indexOf(activeLevel) : -1

  if (!active || !modelId || supported.length === 0) {
    return null
  }

  const label = activeLevel ? levelLabel(activeLevel, t) : t('modelEffortAuto')

  return (
    <>
      <button
        type="button"
        className={clsx(styles.trigger, open && styles.triggerOpen, activeLevel && styles.triggerActive)}
        aria-label={`${t('modelEffortLabel')}: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${t('modelEffortLabel')}: ${label}`}
        onClick={() => setOpen(true)}
      >
        <EffortBars index={index} count={supported.length} />
      </button>
      {open ? (
        <EffortDialog
          levels={supported}
          index={index}
          label={label}
          onSelect={(level) => setModelEffort(active.id, modelId, level)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  )
}

const EffortDialog = ({
  levels,
  index,
  label,
  onSelect,
  onClose,
}: {
  levels: EffortLevel[]
  index: number
  label: string
  onSelect: (level: EffortLevel | undefined) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const last = Math.max(levels.length - 1, 1)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    const focusTimer = window.setTimeout(() => cardRef.current?.focus({ preventScroll: true }), 30)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.clearTimeout(focusTimer)
    }
  }, [onClose])

  const pick = useCallback(
    (at: number) => {
      const level = levels[Math.max(0, Math.min(last, at))]
      if (level) {
        onSelect(level)
      }
    },
    [last, levels, onSelect]
  )

  const indexFromX = (clientX: number) => {
    const track = trackRef.current
    if (!track) {
      return 0
    }
    const rect = track.getBoundingClientRect()
    const usable = Math.max(rect.width - PAD * 2, 1)
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left - PAD) / usable))
    return Math.round(ratio * last)
  }

  const shown = index >= 0 ? index : Math.max(0, levels.indexOf('medium' as EffortLevel))
  const position = shown / last

  return createPortal(
    <div className={styles.overlay} role="presentation" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('modelEffortLabel')}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.header}>
          <div className={styles.headerText}>
            <span className={styles.title}>{t('modelEffortLabel')}</span>
            <span className={styles.hint}>{t('effortDialogHint')}</span>
          </div>
          <span className={styles.valueChip}>{label}</span>
          <button type="button" className={styles.close} aria-label={t('cancel')} onClick={onClose}>
            <X size={15} strokeWidth={2} aria-hidden />
          </button>
        </div>

        <div className={clsx(styles.stage, index >= 0 && index >= last && styles.stageMax)}>
          <span key={`${label}-${shown}`} className={styles.levelName} aria-hidden>
            {index >= 0 ? levelLabel(levels[shown], t) : t('modelEffortAuto')}
          </span>
          <p className={styles.levelDesc}>
            {index >= 0 ? t(levelDescKey[levels[shown]]) : t('effortDescAuto')}
          </p>
        </div>

        <div
          ref={trackRef}
          className={clsx(styles.track, dragging && styles.trackDragging)}
          role="slider"
          tabIndex={0}
          aria-label={t('modelEffortLabel')}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index >= 0 ? index : 0}
          aria-valuetext={index >= 0 ? levelLabel(levels[shown], t) : t('modelEffortAuto')}
          onPointerDown={(event) => {
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            event.currentTarget.focus({ preventScroll: true })
            setDragging(true)
            pick(indexFromX(event.clientX))
          }}
          onPointerMove={(event) => {
            if (dragging) {
              pick(indexFromX(event.clientX))
            }
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
            setDragging(false)
          }}
          onPointerCancel={() => setDragging(false)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
              event.preventDefault()
              pick((index < 0 ? 0 : index) + 1)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
              event.preventDefault()
              pick((index < 0 ? 0 : index) - 1)
            } else if (event.key === 'Home') {
              event.preventDefault()
              pick(0)
            } else if (event.key === 'End') {
              event.preventDefault()
              pick(last)
            }
          }}
        >
          <span className={styles.fade} aria-hidden />
          <span className={styles.rail} aria-hidden />
          <span
            className={styles.fill}
            style={{
              width: `calc(${position * 100}% - ${(PAD * 2 * position).toFixed(2)}px)`,
              opacity: index >= 0 ? 1 : 0,
            }}
            aria-hidden
          />
          {levels.map((level, at) => (
            <span
              key={level}
              className={clsx(
                styles.stop,
                at <= shown && index >= 0 && styles.stopOn,
                at === shown && index >= 0 && styles.stopCurrent
              )}
              style={{ insetInlineStart: offsetFor(at / last) }}
              aria-hidden
            />
          ))}
          <span
            className={styles.thumb}
            style={{ insetInlineStart: offsetFor(position) }}
            data-hidden={index < 0 ? '' : undefined}
            aria-hidden
          />
        </div>

        <div className={styles.stopLabels}>
          {levels.map((level, at) => (
            <button
              key={level}
              type="button"
              className={clsx(styles.stopLabel, at === shown && index >= 0 && styles.stopLabelActive)}
              aria-pressed={at === index}
              onClick={() => onSelect(level)}
            >
              {levelLabel(level, t)}
            </button>
          ))}
        </div>

        <div className={styles.footer}>
          <button
            type="button"
            className={clsx(styles.autoButton, index < 0 && styles.autoButtonActive)}
            aria-pressed={index < 0}
            onClick={() => onSelect(undefined)}
          >
            {t('modelEffortAuto')}
          </button>
          <span className={styles.footerHint}>{t('effortDialogFooter')}</span>
        </div>
      </div>
    </div>,
    document.body
  )
}
