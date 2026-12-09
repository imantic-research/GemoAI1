import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckIcon,
  ChevronDownIcon,
  BrainIcon,
  ZapIcon,
} from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  useProviders,
  setProviderDefaultModel,
  setModelEffort,
  useModelEfforts,
  getActiveModelId,
  getActiveModelInfo,
  GEMO_CLOUD_PROVIDER_ID,
} from '../../services/providers/store.js'
import { supportsThinking, getSupportedEfforts, type EffortLevel } from '../../services/providers/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import styles from './ModelSelectorTop.module.css'

const effortLabelKey = (level: EffortLevel) =>
  level === 'minimal'
    ? ('modelEffortMinimal' as const)
    : level === 'low'
      ? ('modelEffortLow' as const)
      : level === 'medium'
        ? ('modelEffortMedium' as const)
        : ('modelEffortHigh' as const)

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'thinking' }

export const ModelSelectorTop = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const active = providers.find((item) => item.id === activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [effortHighlight, setEffortHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  // الجولة 10 — إصلاح «الشريحة المقصوصة»: عند تفعيل DeepThink والقائمة مفتوحة
  // ينمو المحتوى (~85px شرائح قوة التفكير) لكن القياس القديم يبقى → الشريحة
  // تحت طيّ التمرير. الحسابات الصافية رُفعت فوق الخطافات وmeasureKey يجبر
  // إعادة القياس كلما تغيّر المحتوى الفعلي للقائمة.
  const isCloud = active ? active.id === GEMO_CLOUD_PROVIDER_ID : false
  const models = active
    ? isCloud
      ? [
          {
            id: 'super-gemo',
            name: t('modelGemoMaxName'),
            tag: t('modelGemoMaxTag'),
            desc: t('modelGemoMaxDesc'),
          },
          {
            id: 'gemo-free',
            name: t('modelGemoFlashName'),
            tag: t('modelGemoFlashTag'),
            desc: t('modelGemoFlashDesc'),
          },
          {
            id: 'gemo-lite',
            name: t('modelGemoLiteName'),
            tag: t('modelGemoLiteTag'),
            desc: t('modelGemoLiteDesc'),
          },
        ]
      : active.models
          .filter((model) => model.ready !== false)
          .slice(0, 8)
          .map((model) => ({ id: model.id, name: model.name, tag: '', desc: '' }))
    : []
  const currentId = getActiveModelId()
  const currentModelMeta = active ? (getActiveModelInfo(currentId) ?? undefined) : undefined
  const thinkingSupported = active ? supportsThinking(active, currentModelMeta) : false
  const supportedEfforts =
    active && currentModelMeta ? getSupportedEfforts(active.id, currentModelMeta) : []
  const measureKey = `${thinking}:${open}:${thinkingSupported}:${supportedEfforts.length}:${active?.id ?? ''}:${currentId}`
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'bottom' as Side,
    align: 'start' as Align,
    offset: 6,
    maxHeight: 460,
    measureKey,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))
  if (!active) return null

  const displayId =
    currentId === 'gemo-max' ? 'super-gemo' : currentId === 'gemo-flash' ? 'gemo-free' : currentId
  const current = models.find((model) => model.id === displayId)
  const currentEffort = effortMap[`${active.id}::${currentId}`]
  const activeLevel =
    currentEffort !== undefined && supportedEfforts.includes(currentEffort) ? currentEffort : undefined

  /** صفوف اللوحة المسطّحة للتنقل بلوحة المفاتيح (نماذج + DeepThink) — قوة التفكير
      أصبحت شرائح مدمجة تحتها (الجولة 10، المرجع: منزلق Effort داخل القائمة) */
  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    { kind: 'thinking' },
  ]

  const closeMenu = () => {
    setOpen(false)
  }

  const effortChoices: (EffortLevel | undefined)[] = [undefined, ...supportedEfforts]
  const effortActiveIndex = Math.max(0, effortChoices.indexOf(activeLevel))

  const selectEffort = (index: number) => {
    const level = effortChoices[index]
    if (level !== undefined && active && currentId) {
      setModelEffort(active.id, currentId, level)
      setEffortHighlight(index)
    }
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
      anchorRef.current?.focus()
    } else if (thinkingSupported) {
      setThinking(!thinking)
    }
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[highlight]
      if (row) {
        activateRow(row)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
      anchorRef.current?.focus()
    }
  }

  /** لوحة مفاتيح شرائح قوة التفكير: أسهم يمين/يسار تتنقل، Enter/مسافة تختار */
  const onEffortTrackKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      setEffortHighlight((value) => (value + 1) % effortChoices.length)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      setEffortHighlight((value) => (value - 1 + effortChoices.length) % effortChoices.length)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setEffortHighlight(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setEffortHighlight(effortChoices.length - 1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectEffort(effortHighlight)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
      anchorRef.current?.focus()
    }
  }

  useEffect(() => {
    if (open) {
      setHighlight(0)
      setEffortHighlight(effortActiveIndex)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {}
        <span className={styles.triggerLabel}>{current?.name ?? active.name}</span>
        <ChevronDownIcon className={styles.chevron} aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={styles.menu}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modelSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              {
}
              <div className={styles.menuSection} aria-hidden>{t('modelSectionModels')}</div>
              <div className={styles.menuList}>
                {rows.map((row, index) => {
                  if (row.kind === 'model') {
                    const selected = row.id === displayId
                    return (
                      <button
                        key={row.id}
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
                        onClick={() => activateRow(row)}
                      >
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{row.name}</span>
                            {row.tag ? (
                              <span
                                className={clsx(
                                  styles.optionTag,
                                  (row.id === 'super-gemo' || row.id === 'gemo-max') && styles.optionTagMax,
                                  (row.id === 'gemo-free' || row.id === 'gemo-flash') && styles.optionTagFlash,
                                  row.id === 'gemo-lite' && styles.optionTagLite
                                )}
                              >
                                {row.tag}
                              </span>
                            ) : null}
                          </span>
                          {row.desc ? <span className={styles.optionDesc}>{row.desc}</span> : null}
                        </span>
                        <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                          <CheckIcon className={styles.checkDraw} aria-hidden />
                        </span>
                      </button>
                    )
                  }
                  if (row.kind === 'thinking') {
                    return (
                      <span key="thinking-sep">
                        <span className={styles.menuDivider} aria-hidden />
                        <button
                          type="button"
                          role="option"
                          aria-selected={thinking}
                          aria-disabled={!thinkingSupported}
                          className={clsx(
                            styles.option,
                            styles.optionCompact,
                            index === highlight && styles.optionHighlight
                          )}
                          onMouseEnter={() => setHighlight(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => activateRow(row)}
                        >
                          <span className={styles.optionGlyph}>
                            <BrainIcon aria-hidden />
                          </span>
                          <span className={styles.optionText}>
                            <span className={styles.optionHead}>
                              <span className={styles.optionName}>{t('modelThinkingItem')}</span>
                            </span>
                            {!thinkingSupported ? (
                              <span className={styles.optionDesc}>{t('modelThinkingUnsupported')}</span>
                            ) : null}
                          </span>
                          <span
                            className={clsx(
                              styles.optionState,
                              thinking && thinkingSupported && styles.optionStateOn
                            )}
                          >
                            {!thinkingSupported ? '' : thinking ? t('thinkingStateOn') : t('thinkingStateOff')}
                          </span>
                        </button>
                      </span>
                    )
                  }
                  return null
                })}
              </div>
              {}
              {/* الجولة 10 — شرائح قوة التفكير المدمجة (المرجع: «Effort Max» بمنزلق
                  ثلاثي داخل القائمة نفسها) — بلا قائمة فرعية تنكسر على الهاتف */}
              {thinking && thinkingSupported && supportedEfforts.length > 0 ? (
                <div className={styles.effortBlock}>
                  <div className={styles.effortHead}>
                    <span className={styles.effortTitle}>
                      <ZapIcon aria-hidden />
                      {t('modelEffortLabel')}
                    </span>
                    <span className={clsx(styles.effortValue, activeLevel !== undefined && styles.effortValueActive)}>
                      {activeLevel !== undefined ? t(effortLabelKey(activeLevel)) : t('modelEffortAuto')}
                    </span>
                  </div>
                  <div
                    className={styles.effortTrack}
                    role="radiogroup"
                    aria-label={t('modelEffortLabel')}
                    tabIndex={-1}
                    onKeyDown={onEffortTrackKeyDown}
                  >
                    <span
                      className={styles.effortThumb}
                      style={{
                        left: `calc(3px + ${effortActiveIndex} * ((100% - 6px) / ${effortChoices.length}))`,
                        width: `calc((100% - 6px) / ${effortChoices.length})`,
                      }}
                      aria-hidden
                    />
                    {effortChoices.map((level, index) => (
                      <button
                        key={level ?? 'auto'}
                        type="button"
                        role="radio"
                        aria-checked={activeLevel === level}
                        tabIndex={index === effortHighlight ? 0 : -1}
                        className={clsx(styles.effortSeg, activeLevel === level && styles.effortSegActive)}
                        onFocus={() => setEffortHighlight(index)}
                        onMouseEnter={() => setEffortHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectEffort(index)}
                      >
                        {level === undefined ? t('modelEffortAuto') : t(effortLabelKey(level))}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
